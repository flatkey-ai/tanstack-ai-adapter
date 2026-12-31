import assert from 'node:assert/strict'
import { test } from 'node:test'

import { generateVideo, getVideoJobStatus } from '@tanstack/ai'

import { flatkeyVideo } from '../dist/index.js'
import { fromData, fromUrl, mp4, refusal, startFlatkey, text } from './flatkey.js'

const ordered = () => Response.json({ id: 'task_1', status: 'queued' })
const image = (name, role) => fromUrl('image', `https://example.com/${name}.png`, role)
const video = (name) => fromUrl('video', `https://example.com/${name}.mp4`)

const generate = (flatkey, model, options) =>
  generateVideo({ adapter: flatkeyVideo(model, flatkey.config), debug: false, ...options })
/** The body of the order that a call sends. */
async function orderOf(flatkey, model, options) {
  await generate(flatkey, model, options)
  return flatkey.orders.at(-1).body
}

test('a video from a prompt', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const job = await generate(flatkey, 'seedance-2.0-mini', { prompt: 'A paper boat' })
  assert.deepEqual(job, { jobId: 'task_1', model: 'seedance-2.0-mini' })

  const [{ path, headers, body }] = flatkey.requests
  assert.equal(path, '/v1/videos')
  assert.equal(headers.authorization, 'Bearer sk-example')
  assert.deepEqual(body, {
    model: 'seedance-2.0-mini',
    content: [{ type: 'text', text: 'A paper boat' }],
    duration: 5,
    resolution: '720p',
    generate_audio: true,
  })
})

test('a video between two images', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const body = await orderOf(flatkey, 'wan3.0-video', {
    prompt: [text('Day turns into night'), image('night', 'end_frame'), image('day')],
    size: '9:16_1080p',
    duration: 8,
  })
  assert.deepEqual(body, {
    model: 'wan3.0-video',
    content: [
      { type: 'text', text: 'Day turns into night' },
      {
        type: 'image_url',
        image_url: { url: 'https://example.com/night.png' },
        role: 'last_frame',
      },
      { type: 'image_url', image_url: { url: 'https://example.com/day.png' }, role: 'first_frame' },
    ],
    duration: 8,
    resolution: '1080p',
    ratio: '9:16',
    generate_audio: true,
  })
})

test('a video that follows references', async (t) => {
  const flatkey = await startFlatkey(t, ({ path }) =>
    path === '/v1/temp-media/videos'
      ? Response.json({ data: { signed_url: 'https://example.com/temp.mp4' } })
      : ordered(),
  )
  const { content } = await orderOf(flatkey, 'seedance-2.0', {
    prompt: [image('shoe', 'reference'), image('host', 'character'), fromData('video', mp4)],
  })
  assert.deepEqual(content, [
    {
      type: 'image_url',
      image_url: { url: 'https://example.com/shoe.png' },
      role: 'reference_image',
    },
    {
      type: 'image_url',
      image_url: { url: 'https://example.com/host.png' },
      role: 'reference_image',
    },
    {
      type: 'video_url',
      video_url: { url: 'https://example.com/temp.mp4' },
      role: 'reference_video',
    },
  ])
})

test('Kling gets fields of its own', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const body = await orderOf(flatkey, 'kling-4.0', {
    prompt: [text('The door opens'), image('closed', 'start_frame'), image('open', 'end_frame')],
    size: '1080p',
  })
  assert.deepEqual(body, {
    model: 'kling-4.0',
    prompt: 'The door opens',
    image: 'https://example.com/closed.png',
    metadata: { image_tail: 'https://example.com/open.png' },
    duration: 5,
    resolution: '1080p',
  })
})

test('models with rules of their own get the shape they need', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const size = '9:16'
  const framed = await orderOf(flatkey, 'seedance-2.5', { prompt: [image('a')], size })
  assert.equal(framed.ratio, 'adaptive')
  const prompted = await orderOf(flatkey, 'seedance-2.5', { prompt: 'A boat', size })
  assert.equal(prompted.ratio, '9:16')

  const minimax = await orderOf(flatkey, 'MiniMax-H3', { prompt: 'A boat', size: '768p' })
  assert.deepEqual([minimax.ratio, minimax.resolution], ['16:9', '768P'])
  const minimaxFramed = await orderOf(flatkey, 'MiniMax-H3', { prompt: [image('a')] })
  assert.equal(minimaxFramed.ratio, undefined)
})

test('modelOptions win and go out as they are', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const body = await orderOf(flatkey, 'seedance-2.5', {
    prompt: [text('Make the ball in @Video1 green'), video('ball')],
    modelOptions: { duration: -1, omni_reference_task_type: 'edit', generate_audio: false },
  })
  assert.equal(body.duration, -1)
  assert.equal(body.omni_reference_task_type, 'edit')
  assert.equal(body.generate_audio, false)
})

test('a model this version does not know gets only what the caller gives', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const body = await orderOf(flatkey, 'new-model', {
    prompt: [text('A boat'), image('a'), image('b', 'reference')],
    size: '8k',
    duration: 90,
  })
  assert.deepEqual(Object.keys(body).sort(), ['content', 'duration', 'model', 'resolution'])
  assert.equal(body.content.length, 3)
})

test('what a model can not do is refused before anything is sent', async (t) => {
  const flatkey = await startFlatkey(t, ordered)
  const start = image('a', 'start_frame')
  const end = image('b', 'end_frame')
  const reference = image('c', 'reference')
  const cases = [
    ['seedance-2.0', { duration: 16 }, /4 to 15 whole seconds, not 16\. .*snapDuration/],
    ['seedance-2.0', { duration: 4.5 }, /whole seconds, not 4.5/],
    ['magi-2', { size: '720p' }, 'magi-2 has no resolution 720p. Use 1080p.'],
    ['kling-4.0-flash', { size: '1080p' }, /has no resolution 1080p\. Use 720p/],
    ['wan3.0-video', { prompt: [start, image('b')] }, /starts from one image/],
    ['wan3.0-video', { prompt: [start, end, end] }, /starts from one image/],
    ['wan3.0-video', { prompt: [end] }, /starts from one image/],
    ['wan3.0-video', { prompt: [start, reference] }, /starts from one image/],
    ['wan3.0-video', { prompt: [image('a'), video('b')] }, /starts from one image/],
    ['wan3.0-video', { prompt: Array(11).fill(reference) }, /at most 10 reference images/],
    ['kling-4.0', { prompt: [reference] }, /but no references/],
    ['wan3.0-video', { prompt: [image('a', 'mask')] }, /no use for a mask image/],
    ['seedance-2.0', { prompt: [fromUrl('audio', 'https://example.com/a.mp3')] }, /only/],
  ]
  for (const [model, options, message] of cases) {
    await assert.rejects(generate(flatkey, model, { prompt: 'A boat', ...options }), { message })
  }
  assert.deepEqual(flatkey.requests, [])
})

test('an order without an ID is a refusal', async (t) => {
  const flatkey = await startFlatkey(t, () => Response.json({ message: 'Not this prompt' }))
  await assert.rejects(generate(flatkey, 'magi-2', { prompt: 'A boat' }), {
    message: 'Not this prompt',
  })
})

test('a stream waits for the video and returns its address', async (t) => {
  const states = [
    { status: 'unknown', progress: 0 },
    { status: 'queued', progress: 0 },
    { status: 'in_progress', progress: 40 },
    { status: 'completed', progress: 100 },
  ]
  const flatkey = await startFlatkey(t, ({ method }) =>
    method === 'POST' ? ordered() : Response.json({ id: 'task_1', ...states.shift() }),
  )
  const events = []
  const stream = generate(flatkey, 'seedance-2.0', {
    prompt: 'A boat',
    stream: true,
    pollingInterval: 15_000,
  })
  for await (const event of stream) events.push(event)

  const valuesOf = (name) => events.filter((e) => e.name === name).map(({ value }) => value)
  assert.deepEqual(
    valuesOf('video:status').map(({ status, progress }) => [status, progress]),
    [
      ['pending', 0],
      ['pending', 0],
      ['processing', 40],
      ['completed', 100],
    ],
  )
  const url = `${flatkey.config.baseURL}/v1/videos/task_1/content`
  assert.equal(valuesOf('generation:result')[0].url, url)
  assert.equal(events.at(-1).type, 'RUN_FINISHED')
  assert.equal(flatkey.requests[1].path, '/v1/videos/task_1')
})

test('a failed video says why', async (t) => {
  const answers = {
    task_1: { status: 'failed', progress: 100, error: { message: 'A face was refused' } },
    task_2: { status: 'failed' },
  }
  const flatkey = await startFlatkey(t, ({ path }) => {
    const answer = answers[path.split('/').at(-1)]
    return answer ? Response.json(answer) : refusal(400, 'task_not_exist')
  })
  const adapter = flatkeyVideo('seedance-2.0', flatkey.config)
  const errorOf = async (jobId) => {
    const { status, error } = await getVideoJobStatus({ adapter, jobId })
    assert.equal(status, 'failed')
    return error
  }
  assert.equal(await errorOf('task_1'), 'A face was refused')
  assert.equal(await errorOf('task_2'), 'The model could not make this video.')
  assert.match(await errorOf('task_3'), /no video with this ID/)
})

test('a status that is not known ends the wait', async (t) => {
  const flatkey = await startFlatkey(t, () => Response.json({ status: 'archived' }))
  const adapter = flatkeyVideo('seedance-2.0', flatkey.config)
  await assert.rejects(adapter.getVideoStatus('task_1'), { message: /no known status/ })
})

test('snapDuration gives the closest length', () => {
  const config = { apiKey: 'sk-example' }
  assert.equal(flatkeyVideo('seedance-2.0', config).snapDuration(60), 15)
  assert.equal(flatkeyVideo('kling-4.5-preview', config).snapDuration(1), 3)
  assert.deepEqual(flatkeyVideo('new-model', config).availableDurations(), { kind: 'none' })
})
