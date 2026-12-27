import assert from 'node:assert/strict'
import { test } from 'node:test'

import { generateImage } from '@tanstack/ai'

import { flatkeyImage } from '../dist/index.js'
import { fromData, fromUrl, heic, jpeg, mp4, png, refusal, startFlatkey, text } from './flatkey.js'

const seedreamAnswer = () => Response.json({ data: [{ b64_json: jpeg.toString('base64') }] })
const jpegImage = { b64Json: jpeg.toString('base64'), contentType: 'image/jpeg' }

const generate = (flatkey, model, options) =>
  generateImage({ adapter: flatkeyImage(model, flatkey.config), debug: false, ...options })

test('an image from Seedream', async (t) => {
  const flatkey = await startFlatkey(t, seedreamAnswer)
  const result = await generate(flatkey, 'seedream-5-0', { prompt: 'A red sneaker' })

  assert.deepEqual(result.images, [jpegImage])
  assert.equal(result.model, 'seedream-5-0')
  const [{ path, headers, body }] = flatkey.requests
  assert.equal(path, '/v1/images/generations')
  assert.equal(headers.authorization, 'Bearer sk-example')
  assert.equal(headers['x-flatkey-client'], 'tanstack-ai')
  assert.deepEqual(body, {
    model: 'seedream-5-0',
    prompt: 'A red sneaker',
    size: '2K',
    response_format: 'b64_json',
    watermark: false,
  })
})

test('Seedream gets the pixels of a shape', async (t) => {
  const flatkey = await startFlatkey(t, seedreamAnswer)
  const sizes = {
    '4K': '4K',
    '16:9': '2720x1536',
    '9:16_4K': '3072x5456',
    '1:1_3k': '3072x3072',
    '2048x1024': '2048x1024',
  }
  for (const size of Object.keys(sizes)) {
    await generate(flatkey, 'seedream-5-0', { prompt: 'A red sneaker', size })
  }
  assert.deepEqual(
    flatkey.requests.map(({ body }) => body.size),
    Object.values(sizes),
  )
})

test('an image from Gemini, with the text around it', async (t) => {
  const flatkey = await startFlatkey(t, () =>
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              { text: 'Planning the picture', thought: true },
              { text: 'Here it is.' },
              { inlineData: { mimeType: 'image/png', data: png.toString('base64') } },
            ],
          },
        },
      ],
    }),
  )
  const result = await generate(flatkey, 'gemini-3.1-flash-image', {
    prompt: [text('Put the shoe on a table'), fromUrl('image', 'https://example.com/shoe.webp')],
    size: '4:5_2K',
  })

  assert.deepEqual(result.images, [{ b64Json: png.toString('base64'), contentType: 'image/png' }])
  assert.equal(result.text, 'Here it is.')
  const [{ path, body }] = flatkey.requests
  assert.equal(path, '/v1beta/models/gemini-3.1-flash-image:generateContent')
  assert.deepEqual(body, {
    contents: [
      {
        role: 'user',
        parts: [
          { text: 'Put the shoe on a table' },
          { fileData: { mimeType: 'image/webp', fileUri: 'https://example.com/shoe.webp' } },
        ],
      },
    ],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { imageSize: '2K', aspectRatio: '4:5' },
    },
  })
})

test('a reference that comes as data is uploaded first', async (t) => {
  const flatkey = await startFlatkey(t, ({ path }) =>
    path === '/v1/temp-media/images'
      ? Response.json({ success: true, data: { signed_url: 'https://example.com/temp.jpg' } })
      : seedreamAnswer(),
  )
  await generate(flatkey, 'seedream-4-5', {
    prompt: [
      text('The bag from image 1 in the room from image 2'),
      fromData('image', jpeg, 'reference'),
      fromUrl('image', 'https://example.com/room.png'),
    ],
  })

  const [upload, order] = flatkey.requests
  assert.equal(upload.headers.authorization, 'Bearer sk-example')
  // The type comes from the file, because the one a caller gives can be wrong.
  const file = upload.form.get('file')
  assert.equal(file.type, 'image/jpeg')
  assert.equal(file.name, 'input.jpg')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), jpeg)
  assert.deepEqual(order.body.image, [
    'https://example.com/temp.jpg',
    'https://example.com/room.png',
  ])
})

test('the finished images are returned even when another one fails', async (t) => {
  const flatkey = await startFlatkey(t, (request, count) =>
    count === 2 ? refusal(400, 'Not this prompt') : seedreamAnswer(),
  )
  const options = { prompt: 'A red sneaker', numberOfImages: 3 }
  const { images } = await generate(flatkey, 'seedream-5-0', options)
  assert.deepEqual(images, [jpegImage, jpegImage])
  assert.equal(flatkey.requests.length, 3)
})

test('the call fails when no image is made', async (t) => {
  const flatkey = await startFlatkey(t, ({ path }) =>
    path.includes('gemini')
      ? Response.json({ candidates: [{ content: { parts: [{ text: 'I can not draw this.' }] } }] })
      : refusal(400, 'Not this prompt'),
  )
  const options = { prompt: 'A red sneaker', numberOfImages: 2 }
  await assert.rejects(generate(flatkey, 'seedream-5-0', options), {
    name: 'FlatkeyError',
    status: 400,
    message: 'Not this prompt',
  })
  await assert.rejects(generate(flatkey, 'gemini-3-pro-image', options), {
    message: 'The model returned no image. It says: I can not draw this.',
  })
})

test('a model this version does not know gets only what the caller gives', async (t) => {
  const flatkey = await startFlatkey(t, () =>
    Response.json({ data: [{ url: 'https://example.com/image.png' }] }),
  )
  const { images } = await generate(flatkey, 'new-model', {
    prompt: 'A red sneaker',
    size: '1024x1024',
    modelOptions: { quality: 'high' },
  })
  assert.deepEqual(images, [{ url: 'https://example.com/image.png' }])
  assert.deepEqual(flatkey.requests[0].body, {
    model: 'new-model',
    prompt: 'A red sneaker',
    size: '1024x1024',
    quality: 'high',
  })
})

test('modelOptions win over the defaults of the adapter', async (t) => {
  const flatkey = await startFlatkey(t, seedreamAnswer)
  const adapter = flatkeyImage('seedream-5-0', {
    ...flatkey.config,
    defaultModelOptions: { output_format: 'png', watermark: true },
  })
  await generateImage({
    adapter,
    prompt: 'A red sneaker',
    modelOptions: { output_format: 'jpeg' },
  })
  const { output_format, watermark } = flatkey.requests[0].body
  assert.deepEqual({ output_format, watermark }, { output_format: 'jpeg', watermark: true })
})

test('what a model can not do is refused before anything is sent', async (t) => {
  const flatkey = await startFlatkey(t, seedreamAnswer)
  const reference = fromUrl('image', 'https://example.com/a.png')
  const cases = [
    [{ size: '8K' }, 'seedream-5-0 has no resolution 8K. Use 2K, 3K or 4K.'],
    [
      { prompt: [reference, fromUrl('video', 'https://example.com/a.mp4')] },
      /text and images only/,
    ],
    [{ prompt: [{ ...reference, metadata: { role: 'mask' } }] }, /no use for a mask image/],
    [{ prompt: Array(15).fill(reference) }, /at most 14 reference images/],
    [{ prompt: [fromUrl('image', 'http://localhost/a.png')] }, /https:\/\//],
    [{ prompt: [fromData('image', heic)] }, /JPEG, PNG and WebP/],
    [{ prompt: [fromData('image', mp4)] }, /JPEG, PNG and WebP/],
  ]
  for (const [options, message] of cases) {
    const call = generate(flatkey, 'seedream-5-0', { prompt: 'A red sneaker', ...options })
    await assert.rejects(call, { message })
  }
  assert.deepEqual(flatkey.requests, [])
})
