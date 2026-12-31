# @flatkey-ai/tanstack-ai-adapter

[Flatkey](https://flatkey.ai/?utm_source=tanstack&utm_medium=plugin&utm_campaign=own_tanstack) adapter for [TanStack AI](https://tanstack.com/ai). Flatkey is an AI infrastructure platform with one API key for image, video and chat models:

- **Images:** Nano Banana 3, Gemini, Seedream
- **Videos:** Seedance, Kling, Wan, HappyWan, MiniMax H3, Magi
- **Chat:** Gemini, DeepSeek, Qwen, Kimi, GLM, MiniMax

Flatkey makes this package and sells the API it connects to.

[Install](#install) · [Chat](#chat) · [Images](#images) · [Videos](#videos) · [Files in a prompt](#files-in-a-prompt) · [Settings](#settings) · [Errors](#errors) · [Costs](#costs)

## Install

```sh
npm install @flatkey-ai/tanstack-ai-adapter @tanstack/ai
```

The package comes to npm soon. Until then, install it from GitHub:

```sh
npm install github:flatkey-ai/tanstack-ai-adapter @tanstack/ai
```

[Create an API key](https://console.flatkey.ai/sign-up?redirect=/keys&utm_source=tanstack&utm_medium=plugin&utm_campaign=own_tanstack), add balance, and put the key into the environment of your server:

```sh
FLATKEY_API_KEY=sk-...
```

> [!WARNING]
> Keep the key on the server. In browser code everyone can read it and spend your balance.

## Chat

Add a route to your server, for example at `/api/chat`:

```ts
import { chat, chatParamsFromRequest, toServerSentEventsResponse } from '@tanstack/ai'
import { flatkeyText } from '@flatkey-ai/tanstack-ai-adapter'

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: flatkeyText('deepseek-v4-1-flash-1214'),
    messages,
    threadId,
    runId,
  })
  return toServerSentEventsResponse(stream)
}
```

In the browser, `useChat()` shows the answer while it is written. TanStack's [quick start](https://tanstack.com/ai/latest/docs/getting-started/quick-start) has the code for each framework.

`reasoning` sets how long a model thinks before it answers. `modelOptions` takes every other field of [Chat Completions](https://docs.flatkey.ai/api-reference/chat-completions):

```ts
import { chat } from '@tanstack/ai'
import { flatkeyText } from '@flatkey-ai/tanstack-ai-adapter'

const { text } = await chat({
  adapter: flatkeyText('kimi-k3'),
  messages: [{ role: 'user', content: 'Name three risks of this plan: …' }],
  threadId: 'thread-1',
  reasoning: 'high',
  modelOptions: { max_tokens: 2000 },
  stream: false,
})
```

| Model                                  | Reads images | `reasoning`                             |
| -------------------------------------- | ------------ | --------------------------------------- |
| `deepseek-v4-1-flash-1214`             | yes          | `off`, `low`, `medium`, `high` or `max` |
| `deepseek-v4-flash`, `deepseek-v4-pro` | no           |                                         |
| `gemini-4-hydrogen`                    | yes          | `low` or `high`                         |
| `gemini-4-neon`                        | yes          |                                         |
| `glm-5.4`                              | yes          | `low`, `high` or `max`                  |
| `kimi-k3`                              | yes          | `off`, `low`, `high` or `max`           |
| `kimi-k3.1-pro`                        | yes          |                                         |
| `MiniMax-M4`                           | yes          | `low` or `high`                         |
| `qwen4-max`, `qwen3.8-flash`           | yes          |                                         |

Your editor suggests these names. Every other text model on [flatkey.ai/models](https://flatkey.ai/models?utm_source=tanstack&utm_medium=plugin&utm_campaign=own_tanstack) works by its name as well.

## Images

```ts
import { writeFile } from 'node:fs/promises'
import { generateImage } from '@tanstack/ai'
import { flatkeyImage } from '@flatkey-ai/tanstack-ai-adapter'

const { images } = await generateImage({
  adapter: flatkeyImage('seedream-5-0'),
  prompt: 'A red sneaker on wet asphalt at night, product photo',
  size: '16:9_2K',
  threadId: 'thread-1',
})
await writeFile('sneaker.jpg', images[0]!.b64Json!, 'base64')
```

`size` is a resolution, a shape or both: `'2K'`, `'16:9'` or `'16:9_2K'`. Seedream also takes a width and a height, such as `'2048x2048'`. To change an image you have, put it into the prompt: see [Files in a prompt](#files-in-a-prompt).

| Model                                                                  | Resolutions, the first is the default | Reference images |
| ---------------------------------------------------------------------- | ------------------------------------- | ---------------: |
| `seedream-4-5`                                                         | `2K`, `4K`                            |               14 |
| `seedream-5-0`                                                         | `2K`, `3K`, `4K`                      |               14 |
| `seedream-5-0-pro`                                                     | `1.5K`, `1K`, `2K`                    |               10 |
| `gemini-3-pro-image`, `gemini-3.1-flash-image`, `gemini-nano-banana-3` | `1K`, `2K`, `4K`                      |                5 |

Shapes: `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9` and `21:9`.

## Videos

A video takes minutes, so let the server wait for it and send the progress to the browser:

```ts
import {
  generateVideo,
  generationParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { flatkeyVideo } from '@flatkey-ai/tanstack-ai-adapter'

export async function POST(request: Request) {
  const { input, threadId, runId } = await generationParamsFromRequest('video', request)
  if (typeof input.prompt !== 'string') {
    return new Response('Send a text prompt.', { status: 400 })
  }

  const stream = generateVideo({
    adapter: flatkeyVideo('seedance-2.0-mini'),
    prompt: input.prompt,
    size: '16:9_720p',
    duration: 5,
    threadId,
    runId,
    stream: true,
    pollingInterval: 15_000,
    maxDuration: 30 * 60_000,
  })
  return toServerSentEventsResponse(stream)
}
```

In the browser, `useGenerateVideo()` shows the progress and gives you the address of the finished video. TanStack's [guide to videos](https://tanstack.com/ai/latest/docs/media/video-generation) has the component.

Set `maxDuration` as shown. Without it TanStack AI stops waiting after 10 minutes, and a long video can take more than 20. The video is finished all the same, and you can still get it by its ID:

```ts
import { getVideoJobStatus } from '@tanstack/ai'
import { flatkeyVideo } from '@flatkey-ai/tanstack-ai-adapter'

const { status, url } = await getVideoJobStatus({
  adapter: flatkeyVideo('seedance-2.0-mini'),
  jobId: 'task_…',
})
```

`size` is a resolution, a shape or both: `'720p'`, `'9:16'` or `'9:16_720p'`. Without a shape, the video takes the one of your image. Kling takes a resolution only. `duration` is a number of whole seconds, 5 if you leave it out.

| Model                                    | Resolutions, the first is the default | Seconds | Reference images | Reference videos |
| ---------------------------------------- | ------------------------------------- | ------: | ---------------: | ---------------: |
| `seedance-2.0`                           | `720p`, `480p`, `1080p`, `4k`         | 4 to 15 |                9 |                3 |
| `seedance-2.0-fast`, `seedance-2.0-mini` | `720p`, `480p`                        | 4 to 15 |                9 |                3 |
| `seedance-2.5`                           | `720p`, `480p`, `1080p`               | 4 to 30 |               30 |               10 |
| `seedance-2.5-flash`                     | `720p`, `480p`                        | 4 to 30 |               30 |               10 |
| `MiniMax-H3`                             | `768P`, `2K`                          | 4 to 15 |                9 |                3 |
| `wan3.0-video`, `wan3.0-video-prime`     | `720p`, `480p`, `1080p`               | 2 to 30 |               10 |                5 |
| `happywan`, `happywan-prime`             | `720p`, `480p`, `1080p`               | 2 to 45 |               50 |               10 |
| `kling-4.0`                              | `720p`, `1080p`                       | 3 to 30 |                0 |                0 |
| `kling-4.0-flash`                        | `720p`                                | 3 to 30 |                0 |                0 |
| `kling-4.5-preview`                      | `480p`, `1080p`                       | 3 to 45 |                0 |                0 |
| `magi-2`                                 | `1080p`                               | 4 to 30 |               10 |                5 |

Shapes: `1:1`, `3:4`, `4:3`, `9:16`, `16:9` and `21:9`.

Videos have sound. For one without, set `modelOptions: { generate_audio: false }`. Kling has no such switch. `modelOptions` takes every other field of [our video API](https://docs.flatkey.ai/api-reference/seedance-video-generation) too, and what you set there goes out as it is.

## Files in a prompt

Add images and videos to a prompt as parts. `metadata.role` says what an image is for:

```ts
import { generateVideo } from '@tanstack/ai'
import { flatkeyVideo } from '@flatkey-ai/tanstack-ai-adapter'

const { jobId } = await generateVideo({
  adapter: flatkeyVideo('seedance-2.0'),
  prompt: [
    {
      type: 'image',
      source: { type: 'url', value: 'https://example.com/sneaker.jpg' },
      metadata: { role: 'start_frame' },
    },
    { type: 'text', content: 'The sneaker turns slowly, rain falls, street sounds' },
  ],
  duration: 6,
  threadId: 'thread-1',
})
```

| In a video prompt | What it does                                                               |
| ----------------- | -------------------------------------------------------------------------- |
| `start_frame`     | The video starts with this image. An image without a role is a start frame |
| `end_frame`       | The video ends with this image. It needs a start frame                     |
| `reference`       | The video shows this person, product or style                              |
| a video           | The video follows its movement or style                                    |

A video has either frames or references. In an image prompt every image is a reference.

A `url` has to start with `https://` and open without a login. A file you pass as `data` is uploaded for you, and its link works for 12 hours. Images can be JPEG, PNG or WebP with up to 20 MB, videos MP4 or MOV with up to 200 MB. Flatkey takes ten uploads a minute from one address, and an order with more of them waits.

## Settings

```ts
import { flatkeyText } from '@flatkey-ai/tanstack-ai-adapter'

const adapter = flatkeyText('glm-5.4', {
  apiKey: process.env.FLATKEY_KEY_FOR_CHAT, // default: FLATKEY_API_KEY
  defaultModelOptions: { temperature: 0.3 },
})
```

`flatkeyImage` and `flatkeyVideo` take the same settings. `headers` adds headers to every request, `fetch` replaces the global one, and `baseURL` sends the requests to a proxy of yours.

If every user of your app brings a Flatkey key, use `flatkeyByok` from `@flatkey-ai/tanstack-ai-adapter/byok` with TanStack's [Bring Your Own Key](https://tanstack.com/ai/latest/docs/advanced/byok).

## Errors

When Flatkey refuses an image or a video, the call throws a `FlatkeyError`. Its message says what to do, `status` holds the HTTP status, and `reason` what Flatkey answered:

```ts
import { generateImage } from '@tanstack/ai'
import { flatkeyImage, FlatkeyError } from '@flatkey-ai/tanstack-ai-adapter'

try {
  await generateImage({
    adapter: flatkeyImage('seedream-5-0-pro'),
    prompt: 'A lighthouse',
    threadId: 'thread-1',
  })
} catch (error) {
  if (error instanceof FlatkeyError && error.status === 429) {
    // Too many requests at once. Ask the user to try again in a minute.
  }
  throw error
}
```

With `stream: true`, and in a chat, an error arrives as the event `RUN_ERROR`. The hooks give it to you as `error`.

## Costs

Flatkey charges for every token, image and second of video. The prices are at [flatkey.ai/models](https://flatkey.ai/models?utm_source=tanstack&utm_medium=plugin&utm_campaign=own_tanstack), and what you paid is in your [usage logs](https://console.flatkey.ai/usage-logs/common).

- **Decide who may use your routes.** Everyone who can call them spends your balance. You can also [limit](https://docs.flatkey.ai/dashboard/api-keys) how much a key spends and which models it uses.
- **No image or video is ordered twice.** When the connection breaks after an order, this package does not send it again. The error tells you where to look for the result first.
- **A video that was ordered is made and charged even when you stop the stream.** A video that fails is refunded automatically.
- **Save what you want to keep.** Flatkey keeps a finished video for 30 days. Its address opens without your key, so treat it as private.

## Compatibility

Needs `@tanstack/ai` 1.16 or later. Runs on Node.js 20.3 or later and on Bun.

## Help

[Open an issue](https://github.com/flatkey-ai/tanstack-ai-adapter/issues) or write to support@flatkey.ai. The API itself is described at [docs.flatkey.ai](https://docs.flatkey.ai/?utm_source=tanstack&utm_medium=plugin&utm_campaign=own_tanstack).

## Development

```sh
npm ci
npm run build
npm run check:types
npm test
```

The tests run against a stand-in for Flatkey's API. They need no key and cost nothing.

## License

[MIT](LICENSE)
