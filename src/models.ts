import { createModel } from '@tanstack/ai'

// The names below complete in the editor and have checked limits. Every other model on
// https://flatkey.ai/models works as well: its name goes out as it is, without checks.

const TEXT = ['text'] as const
const TEXT_AND_IMAGE = ['text', 'image'] as const

export const FLATKEY_TEXT_MODELS = [
  createModel('deepseek-v4-1-flash-1214', {
    input: TEXT_AND_IMAGE,
    reasoning: {
      levels: { off: 'none', low: 'low', medium: 'medium', high: 'high', max: 'max' },
      budget: false,
    },
  }),
  createModel('deepseek-v4-flash', { input: TEXT }),
  createModel('deepseek-v4-pro', { input: TEXT }),
  createModel('gemini-4-hydrogen', {
    input: TEXT_AND_IMAGE,
    reasoning: { levels: { low: 'low', high: 'high' }, budget: false },
  }),
  createModel('gemini-4-neon', { input: TEXT_AND_IMAGE }),
  createModel('glm-5.4', {
    input: TEXT_AND_IMAGE,
    reasoning: { levels: { low: 'low', high: 'high', max: 'max' }, budget: false },
  }),
  createModel('kimi-k3', {
    input: TEXT_AND_IMAGE,
    reasoning: { levels: { off: 'none', low: 'low', high: 'high', max: 'max' }, budget: false },
  }),
  createModel('kimi-k3.1-pro', { input: TEXT_AND_IMAGE }),
  createModel('MiniMax-M4', {
    input: TEXT_AND_IMAGE,
    reasoning: { levels: { low: 'low', high: 'high' }, budget: false },
  }),
  createModel('qwen3.8-flash', { input: TEXT_AND_IMAGE }),
  createModel('qwen4-max', { input: TEXT_AND_IMAGE }),
] as const

export type FlatkeyTextModel = (typeof FLATKEY_TEXT_MODELS)[number]['name']

const GEMINI = { resolutions: ['1K', '2K', '4K'], resolution: '1K', references: 5 } as const

export const FLATKEY_IMAGE_MODELS = {
  'gemini-3-pro-image': GEMINI,
  'gemini-3.1-flash-image': GEMINI,
  'gemini-nano-banana-3': GEMINI,
  'seedream-4-5': { resolutions: ['2K', '4K'], resolution: '2K', references: 14 },
  'seedream-5-0': { resolutions: ['2K', '3K', '4K'], resolution: '2K', references: 14 },
  'seedream-5-0-pro': { resolutions: ['1K', '1.5K', '2K'], resolution: '1.5K', references: 10 },
} as const satisfies Record<string, FlatkeyImageLimits>

export interface FlatkeyImageLimits {
  resolutions: ReadonlyArray<string>
  /** Used when no resolution is given, so that the price doesn't depend on the prompt. */
  resolution: string
  /** The most reference images. */
  references: number
}

export type FlatkeyImageModel = keyof typeof FLATKEY_IMAGE_MODELS

export const FLATKEY_IMAGE_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
] as const

const UP_TO_720P = { resolutions: ['480p', '720p'], resolution: '720p' } as const
const UP_TO_1080P = { resolutions: ['480p', '720p', '1080p'], resolution: '720p' } as const
const SEEDANCE_2 = { seconds: [4, 15], images: 9, videos: 3 } as const
const SEEDANCE_2_5 = { seconds: [4, 30], images: 30, videos: 10 } as const
const HAPPYWAN = { ...UP_TO_1080P, seconds: [2, 45], images: 50, videos: 10 } as const
const WAN = { ...UP_TO_1080P, seconds: [2, 30], images: 10, videos: 5 } as const
const KLING_4 = {
  resolutions: ['720p', '1080p'],
  resolution: '720p',
  seconds: [3, 30],
  images: 0,
  videos: 0,
} as const

/** Limits: https://docs.flatkey.ai/guides/video-generation */
export const FLATKEY_VIDEO_MODELS = {
  happywan: HAPPYWAN,
  'happywan-prime': HAPPYWAN,
  'kling-4.0': KLING_4,
  'kling-4.0-flash': { ...KLING_4, resolutions: ['720p'] },
  'kling-4.5-preview': {
    ...KLING_4,
    resolutions: ['480p', '1080p'],
    resolution: '480p',
    seconds: [3, 45],
  },
  'magi-2': {
    resolutions: ['1080p'],
    resolution: '1080p',
    seconds: [4, 30],
    images: 10,
    videos: 5,
  },
  'MiniMax-H3': { resolutions: ['768P', '2K'], resolution: '768P', ...SEEDANCE_2 },
  'seedance-2.0': {
    resolutions: ['480p', '720p', '1080p', '4k'],
    resolution: '720p',
    ...SEEDANCE_2,
  },
  'seedance-2.0-fast': { ...UP_TO_720P, ...SEEDANCE_2 },
  'seedance-2.0-mini': { ...UP_TO_720P, ...SEEDANCE_2 },
  'seedance-2.5': { ...UP_TO_1080P, ...SEEDANCE_2_5 },
  'seedance-2.5-flash': { ...UP_TO_720P, ...SEEDANCE_2_5 },
  'wan3.0-video': WAN,
  'wan3.0-video-prime': WAN,
} as const satisfies Record<string, FlatkeyVideoLimits>

export interface FlatkeyVideoLimits {
  resolutions: ReadonlyArray<string>
  /** Used when no resolution is given. */
  resolution: string
  /** The shortest and the longest video. */
  seconds: readonly [number, number]
  /** The most reference images and reference videos. Kling takes neither. */
  images: number
  videos: number
}

export type FlatkeyVideoModel = keyof typeof FLATKEY_VIDEO_MODELS

export const FLATKEY_VIDEO_RATIOS = ['1:1', '3:4', '4:3', '9:16', '16:9', '21:9'] as const

/** The limits of a model, or nothing for a name this version doesn't know. */
export function limitsOf<T>(models: Record<string, T>, model: string): T | undefined {
  return Object.hasOwn(models, model) ? models[model] : undefined
}

/** Splits a size such as "16:9_720p" into its shape and its resolution. Each can stand alone. */
export function splitSize(size = ''): {
  ratio: string | undefined
  resolution: string | undefined
} {
  const parts = size.split('_').filter(Boolean)
  return {
    ratio: parts.find((part) => part.includes(':')),
    resolution: parts.find((part) => !part.includes(':')),
  }
}

/** Finds a resolution in the list of a model, whatever its case, and refuses any other. */
export function checkedResolution(
  model: string,
  { resolutions, resolution }: { resolutions: ReadonlyArray<string>; resolution: string },
  wanted: string = resolution,
): string {
  const found = resolutions.find((known) => known.toLowerCase() === wanted.toLowerCase())
  if (!found) throw new Error(`${model} has no resolution ${wanted}. Use ${listOf(resolutions)}.`)
  return found
}

export function listOf(values: ReadonlyArray<string>): string {
  return values.length > 1
    ? `${values.slice(0, -1).join(', ')} or ${values[values.length - 1]}`
    : String(values[0])
}
