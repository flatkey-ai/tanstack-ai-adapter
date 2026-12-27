import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspect } from 'node:util'

import { generateImage, generateVideo } from '@tanstack/ai'

import { flatkeyImage, flatkeyVideo } from '../dist/index.js'
import { flatkeyByok } from '../dist/byok.js'
import { fromData, png, refusal, startFlatkey } from './flatkey.js'

const ordered = () => Response.json({ id: 'task_1', status: 'queued' })
const order = (config, options) =>
  generateVideo({
    adapter: flatkeyVideo('seedance-2.0', config),
    prompt: 'A boat',
    debug: false,
    ...options,
  })

test('the key comes from the environment unless it is given', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const { baseURL } = flatkey.config
  assert.throws(() => flatkeyVideo('seedance-2.0'), { message: /FLATKEY_API_KEY/ })

  t.after(() => delete process.env.FLATKEY_API_KEY)
  process.env.FLATKEY_API_KEY = 'sk-environment'
  await order({ baseURL })
  await order({ baseURL, apiKey: 'sk-given' })
  assert.deepEqual(
    flatkey.requests.map(({ headers }) => headers.authorization),
    ['Bearer sk-environment', 'Bearer sk-given'],
  )
  assert.equal(flatkeyByok.id, 'flatkey')
})

test('an address with /v1 at the end works as well', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  for (const end of ['/', '/v1', '/v1/']) {
    await order({ ...flatkey.config, baseURL: flatkey.config.baseURL + end })
  }
  assert.deepEqual([...new Set(flatkey.requests.map(({ path }) => path))], ['/v1/videos'])
})

test('headers and fetch can be replaced', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const called = []
  await order({
    ...flatkey.config,
    headers: { 'x-team': 'video' },
    fetch: (url, init) => {
      called.push(url)
      return fetch(url, init)
    },
  })
  assert.equal(called.length, 1)
  assert.equal(flatkey.requests[0].headers['x-team'], 'video')
})

test('a printed adapter does not show the key', () => {
  const config = { apiKey: 'sk-secret' }
  for (const adapter of [flatkeyImage('seedream-5-0', config), flatkeyVideo('magi-2', config)]) {
    assert.doesNotMatch(inspect(adapter, { depth: 9 }) + JSON.stringify(adapter), /sk-secret/)
  }
})

test('an order is not sent again when the connection breaks', async (t) => {
  const flatkey = await startFlatkey(t, () => undefined)
  await assert.rejects(order(flatkey.config), {
    name: 'FlatkeyError',
    status: undefined,
    message: /^No answer from Flatkey: .*https:\/\/console\.flatkey\.ai\/usage-logs\/task/,
  })
  assert.equal(flatkey.requests.length, 1)
})

test('an order that never reached Flatkey is sent again', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  let attempts = 0
  const unreachable = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  const failing = (times) => (url, init) => {
    if (attempts++ < times) throw new TypeError('fetch failed', { cause: unreachable })
    return fetch(url, init)
  }
  assert.equal((await order({ ...flatkey.config, fetch: failing(2) })).jobId, 'task_1')
  assert.deepEqual(flatkey.pauses, [2_000, 5_000])

  attempts = 0
  await assert.rejects(order({ ...flatkey.config, fetch: failing(9) }), {
    message: 'No answer from Flatkey: connect ECONNREFUSED.',
  })
  assert.equal(attempts, 4)
})

test('an order waits when Flatkey is asked too often', async (t) => {
  const flatkey = await startFlatkey(t, (request, count) =>
    count < 6 ? refusal(429, 'Slow down') : ordered(),
  )
  assert.equal((await order(flatkey.config)).jobId, 'task_1')
  assert.deepEqual(flatkey.pauses, [2_000, 5_000, 10_000, 20_000, 30_000])
})

test('an order is not sent again after a fault of the service', async (t) => {
  const answers = [
    () => refusal(503, 'The model is busy'),
    () => new Response('<html>Bad gateway</html>', { status: 502 }),
  ]
  const flatkey = await startFlatkey(t, () => answers.shift()())
  await assert.rejects(order(flatkey.config), {
    status: 503,
    reason: 'The model is busy',
    message:
      'Flatkey could not complete the request. Try again in a few minutes. Flatkey says: The model is busy',
  })
  // A gateway on the way knows nothing about the order.
  await assert.rejects(order(flatkey.config), { status: 502, message: /usage-logs\/task/ })
  assert.equal(flatkey.requests.length, 2)
})

test('free requests are repeated', async (t) => {
  const answers = [
    () => undefined,
    () => refusal(500, 'Not now'),
    () => refusal(429, 'Slow down'),
    () => Response.json({ status: 'completed' }),
  ]
  const flatkey = await startFlatkey(t, () => answers.shift()())
  const adapter = flatkeyVideo('seedance-2.0', flatkey.config)
  assert.equal((await adapter.getVideoStatus('task_1')).status, 'completed')
  assert.deepEqual(flatkey.pauses, [2_000, 5_000, 10_000])
})

test('a refusal says what to do', async (t) => {
  const cases = [
    [401, 'Invalid token', /does not accept this API key.*\/keys.*Invalid token/],
    [402, 'Pay first', /balance is too low.*\/wallet/],
    [403, 'Insufficient quota', /balance is too low.*\/wallet/],
    [403, 'No access', /may not use seedance-2\.0.*\/keys/],
    [400, 'prompt is required', /^prompt is required$/],
    [404, undefined, /status 404/],
  ]
  const flatkey = await startFlatkey(t, () => refusal(...cases[flatkey.requests.length - 1]))
  for (const [status, reason, message] of cases) {
    await assert.rejects(order(flatkey.config), { status, reason, message })
  }
  assert.deepEqual(flatkey.pauses, [])
})

test('a file that is refused stops the order', async (t) => {
  const flatkey = await startFlatkey(t, () =>
    Response.json({ success: false, message: 'This file is damaged' }),
  )
  const prompt = [fromData('image', png)]
  await assert.rejects(order(flatkey.config, { prompt }), { message: 'This file is damaged' })
  assert.deepEqual(flatkey.orders, [])
})

test('the log holds the reason of an error, but no key', async (t) => {
  const flatkey = await startFlatkey(t, () => refusal(403, 'This model is not allowed'))
  const lines = []
  const note = (...line) => lines.push(line)
  const logger = { debug: note, info: note, warn: note, error: note }
  await assert.rejects(order(flatkey.config, { debug: { logger } }))
  const log = inspect(lines, { depth: null })
  assert.match(log, /createVideoJob failed.*This model is not allowed.*code: '403'/s)
  assert.doesNotMatch(log, /sk-example/)
})

test('an aborted call ends at once with the reason of the caller', async (t) => {
  const stop = new AbortController()
  const reason = new Error('The visitor left')
  const flatkey = await startFlatkey(t, () => {
    stop.abort(reason)
    return refusal(429, 'Slow down')
  })
  const image = generateImage({
    adapter: flatkeyImage('seedream-5-0', flatkey.config),
    prompt: 'A red sneaker',
    abortSignal: stop.signal,
    debug: false,
  })
  await assert.rejects(image, reason)
  assert.equal(flatkey.requests.length, 1)
})
