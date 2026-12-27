import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chat, toolDefinition } from '@tanstack/ai'

import { flatkeyText } from '../dist/index.js'
import { startFlatkey } from './flatkey.js'

/** A streamed answer in the format of Chat Completions. */
function streamed(...deltas) {
  const last = deltas.at(-1).tool_calls ? 'tool_calls' : 'stop'
  const chunks = [
    ...deltas.map((delta) => ({ choices: [{ index: 0, delta, finish_reason: null }] })),
    { choices: [{ index: 0, delta: {}, finish_reason: last }] },
    { choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 } },
  ]
  const lines = chunks.map((chunk) => `data: ${JSON.stringify({ id: 'chat_1', ...chunk })}\n\n`)
  return new Response(`${lines.join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const messages = [{ role: 'user', content: 'What is the weather in Rio?' }]
const ask = (flatkey, model, options) =>
  chat({
    adapter: flatkeyText(model, flatkey.config),
    messages,
    threadId: 'thread_1',
    stream: false,
    debug: false,
    ...options,
  })

test('an answer from a text model', async (t) => {
  const flatkey = await startFlatkey(t, () => streamed({ content: 'Sunny' }, { content: ' today' }))
  const { text } = await ask(flatkey, 'deepseek-v4-1-flash-1214')
  assert.equal(text, 'Sunny today')

  const [{ path, headers, body }] = flatkey.requests
  assert.equal(path, '/v1/chat/completions')
  assert.equal(headers.authorization, 'Bearer sk-example')
  assert.equal(headers['x-flatkey-client'], 'tanstack-ai')
  assert.equal(body.model, 'deepseek-v4-1-flash-1214')
  assert.deepEqual(body.messages, messages)
  assert.equal('reasoning_effort' in body, false)
})

test('the level of thinking and the options go out', async (t) => {
  const flatkey = await startFlatkey(t, () => streamed({ content: 'Sunny' }))
  const config = { ...flatkey.config, defaultModelOptions: { temperature: 0.2 } }
  await ask({ config }, 'deepseek-v4-1-flash-1214', { reasoning: 'off' })
  await ask({ config }, 'kimi-k3', { reasoning: 'max', modelOptions: { max_tokens: 100 } })
  await ask({ config }, 'new-model', { modelOptions: { temperature: 1 } })
  assert.deepEqual(
    flatkey.requests.map(({ body }) => [body.reasoning_effort, body.temperature, body.max_tokens]),
    [
      ['none', 0.2, undefined],
      ['max', 0.2, 100],
      [undefined, 1, undefined],
    ],
  )
})

test('a tool result goes back together with the thinking', async (t) => {
  const call = {
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: 'weather', arguments: '{"city":"Rio"}' },
  }
  const flatkey = await startFlatkey(t, (request, count) =>
    count === 1
      ? streamed({ reasoning_content: 'I need the weather.' }, { tool_calls: [call] })
      : streamed({ content: 'It is 31 degrees.' }),
  )
  const weather = toolDefinition({
    name: 'weather',
    description: 'The weather of a city',
    inputSchema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  }).server(({ city }) => ({ city, degrees: 31 }))

  const { text } = await ask(flatkey, 'kimi-k3', { tools: [weather] })
  assert.equal(text, 'It is 31 degrees.')
  const [, assistant, tool] = flatkey.requests[1].body.messages
  assert.equal(assistant.reasoning_content, 'I need the weather.')
  assert.equal(assistant.tool_calls[0].id, 'call_1')
  assert.deepEqual(JSON.parse(tool.content), { city: 'Rio', degrees: 31 })
})

test('a wrapper around fetch sees the request', async (t) => {
  const flatkey = await startFlatkey(t, () => streamed({ content: 'Sunny' }))
  const seen = []
  const { text } = await ask(flatkey, 'glm-5.4', {
    wrapFetch: (next) => (input, init) => {
      seen.push(new URL(input.url ?? input).pathname)
      return next(input, init)
    },
  })
  assert.equal(text, 'Sunny')
  assert.deepEqual(seen, ['/v1/chat/completions'])
})
