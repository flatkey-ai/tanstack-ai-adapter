// Checked by the compiler only: which calls the types allow and which they refuse.
import { chat, generateImage, generateVideo } from '@tanstack/ai'

import { flatkeyImage, flatkeyText, flatkeyVideo } from '../src/index.js'

const threadId = 'thread'

// Chat: only the levels of thinking that a model has.
const messages = [{ role: 'user' as const, content: 'Hi' }]
chat({ adapter: flatkeyText('deepseek-v4-1-flash-1214'), threadId, messages, reasoning: 'max' })
chat({ adapter: flatkeyText('kimi-k3'), threadId, messages, reasoning: 'off' })
// @ts-expect-error Kimi K3 has no "medium".
chat({ adapter: flatkeyText('kimi-k3'), threadId, messages, reasoning: 'medium' })
// @ts-expect-error Qwen4 Max has no levels.
chat({ adapter: flatkeyText('qwen4-max'), threadId, messages, reasoning: 'low' })

// Images: only the sizes that a model has.
const prompt = 'A lighthouse'
generateImage({ adapter: flatkeyImage('seedream-5-0'), threadId, prompt, size: '16:9_3K' })
generateImage({ adapter: flatkeyImage('seedream-5-0'), threadId, prompt, size: '2048x1024' })
generateImage({ adapter: flatkeyImage('gemini-nano-banana-3'), threadId, prompt, size: '4:5' })
// @ts-expect-error Seedream 5.0 has no 1K.
generateImage({ adapter: flatkeyImage('seedream-5-0'), threadId, prompt, size: '16:9_1K' })
// @ts-expect-error Gemini takes no width and height.
generateImage({ adapter: flatkeyImage('gemini-3-pro-image'), threadId, prompt, size: '1024x1024' })

// Videos: the same, and a clip only for a model that follows clips.
const clip = [
  { type: 'text' as const, content: 'The same dance in the rain' },
  { type: 'video' as const, source: { type: 'url' as const, value: 'https://example.com/a.mp4' } },
]
generateVideo({ adapter: flatkeyVideo('seedance-2.0'), threadId, prompt: clip, size: '9:16_4k' })
generateVideo({ adapter: flatkeyVideo('kling-4.0'), threadId, prompt, size: '1080p', duration: 9 })
// @ts-expect-error Kling takes no clip.
generateVideo({ adapter: flatkeyVideo('kling-4.0'), threadId, prompt: clip })
// @ts-expect-error Kling 4.0 Flash makes 720p only.
generateVideo({ adapter: flatkeyVideo('kling-4.0-flash'), threadId, prompt, size: '1080p' })
// @ts-expect-error Kling takes no shape.
generateVideo({ adapter: flatkeyVideo('kling-4.0'), threadId, prompt, size: '16:9_1080p' })

// A name this version doesn't know works without checks.
chat({ adapter: flatkeyText('a-new-model'), threadId, messages })
generateImage({ adapter: flatkeyImage('a-new-model'), threadId, prompt, size: '8K' })
generateVideo({ adapter: flatkeyVideo('a-new-model'), threadId, prompt: clip, size: '8k' })
