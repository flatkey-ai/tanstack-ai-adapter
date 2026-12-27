import { resolveMediaPrompt } from '@tanstack/ai'
import type { GeneratedImage, ImageGenerationOptions, ImageGenerationResult } from '@tanstack/ai'
import { BaseImageAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { base64ToUint8Array } from '@tanstack/ai-utils'

import { FlatkeyClient, FlatkeyError } from './client.js'
import type { FlatkeyConfig } from './client.js'
import { mimeTypeOfFile, toMedia } from './media.js'
import type { Media } from './media.js'
import { checkedResolution, FLATKEY_IMAGE_MODELS, limitsOf, splitSize } from './models.js'
import type { FLATKEY_IMAGE_RATIOS, FlatkeyImageLimits, FlatkeyImageModel } from './models.js'

type Ratio = (typeof FLATKEY_IMAGE_RATIOS)[number]
type Resolution<TModel extends FlatkeyImageModel> =
  (typeof FLATKEY_IMAGE_MODELS)[TModel]['resolutions'][number]

/**
 * A resolution, a shape, or both: `"2K"`, `"16:9"`, `"16:9_2K"`. Seedream also takes a width and a
 * height: `"2048x2048"`.
 */
export type FlatkeyImageSize<TModel extends string = string> = TModel extends FlatkeyImageModel
  ? | Resolution<TModel>
    | Ratio
    | `${Ratio}_${Resolution<TModel>}`
    | (TModel extends `seedream${string}` ? `${number}x${number}` : never)
  : string

export interface FlatkeyImageOptions {
  /** The type of the file. For Seedream 5.0 and Seedream 5.0 Pro. */
  output_format?: 'jpeg' | 'png'
  /** Every other field goes out as it is. For a Gemini model it is part of `generationConfig`. */
  [field: string]: unknown
}

export interface FlatkeyImageConfig extends FlatkeyConfig {
  /** `modelOptions` for every call. Those of the call win. */
  defaultModelOptions?: FlatkeyImageOptions
}

/** The side of a square Seedream image in pixels. */
const SEEDREAM_SIDES: Record<string, number> = {
  '1K': 1024,
  '1.5K': 1536,
  '2K': 2048,
  '3K': 3072,
  '4K': 4096,
}

interface Order {
  prompt: string
  size: string | undefined
  references: Media[]
  modelOptions: FlatkeyImageOptions | undefined
  abortSignal: AbortSignal | undefined
}

interface Answer {
  images: GeneratedImage[]
  text?: string
}

export class FlatkeyImageAdapter<TModel extends string> extends BaseImageAdapter<
  TModel,
  FlatkeyImageOptions,
  Record<TModel, FlatkeyImageOptions>,
  Record<TModel, FlatkeyImageSize<TModel>>,
  Record<TModel, readonly ['image']>
> {
  readonly name = 'flatkey' as const
  readonly #client: FlatkeyClient
  readonly #limits: FlatkeyImageLimits | undefined

  constructor(model: TModel, { defaultModelOptions, ...config }: FlatkeyImageConfig = {}) {
    super(model, { defaultModelOptions })
    this.#client = new FlatkeyClient(config)
    this.#limits = limitsOf<FlatkeyImageLimits>(FLATKEY_IMAGE_MODELS, model)
  }

  async generateImages({
    prompt,
    size,
    numberOfImages = 1,
    modelOptions,
    logger,
    abortSignal,
  }: ImageGenerationOptions<
    FlatkeyImageOptions,
    FlatkeyImageSize<TModel>
  >): Promise<ImageGenerationResult> {
    const { model, name } = this
    const failed = (error: unknown) =>
      logger.errors(`${name}.generateImages failed`, {
        error: toRunErrorPayload(error, `${name}.generateImages failed`),
        source: `${name}.generateImages`,
      })
    try {
      const { text, parts, images } = resolveMediaPrompt(prompt)
      if (parts.some(({ type }) => type !== 'text' && type !== 'image')) {
        throw new Error(`${model} takes text and images only.`)
      }
      const role = images.find(({ metadata }) => /mask|control/.test(metadata?.role ?? ''))
      if (role) throw new Error(`${model} has no use for a ${role.metadata?.role} image.`)
      if (this.#limits && images.length > this.#limits.references) {
        throw new Error(`${model} takes at most ${this.#limits.references} reference images.`)
      }
      const order: Order = {
        prompt: text,
        size,
        references: await Promise.all(
          images.map((image) => toMedia(this.#client, image, abortSignal)),
        ),
        modelOptions,
        abortSignal,
      }

      logger.request(
        `activity=image provider=${name} model=${model} size=${size ?? 'default'} n=${numberOfImages}`,
        { provider: name, model },
      )
      const answers = await Promise.allSettled(
        Array.from({ length: numberOfImages }, () =>
          model.startsWith('gemini') ? this.#orderGemini(order) : this.#orderImage(order),
        ),
      )
      const errors = answers.flatMap((answer) =>
        answer.status === 'rejected' ? [answer.reason] : [],
      )
      const made = answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []))
      // Every image is charged, so the finished ones are returned even when another one failed.
      if (made.length === 0 && errors.length > 0) throw errors[0]
      errors.forEach(failed)
      const said = made.flatMap((answer) => answer.text ?? []).join('\n\n')
      return {
        id: this.generateId(),
        model,
        images: made.flatMap((answer) => answer.images),
        ...(said && { text: said }),
      }
    } catch (error) {
      failed(error)
      throw error
    }
  }

  /** Seedream, and every model this version doesn't know. */
  async #orderImage({
    prompt,
    size,
    references,
    modelOptions,
    abortSignal,
  }: Order): Promise<Answer> {
    const { model } = this
    const isSeedream = model.startsWith('seedream')
    const { data } = await this.#client.request<{
      data: Array<{ b64_json?: string; url?: string }>
    }>('/v1/images/generations', {
      order: model,
      abortSignal,
      body: {
        ...(isSeedream && {
          response_format: 'b64_json',
          // Seedream prints "AI-generated" into the image unless it is told not to.
          watermark: false,
        }),
        ...(references.length > 0 && { image: references.map(({ url }) => url) }),
        ...(isSeedream ? { size: this.#seedreamSize(size) } : size && { size }),
        ...modelOptions,
        model,
        prompt,
      },
    })
    const images = (data ?? []).flatMap(({ b64_json, url }): GeneratedImage[] => {
      if (b64_json) return [imageOf(b64_json)]
      return url ? [{ url }] : []
    })
    if (images.length === 0) throw noImage()
    return { images }
  }

  /** Seedream takes a resolution, or a width and a height for a certain shape. */
  #seedreamSize(size: string | undefined): string {
    if (size && /^\d+x\d+$/.test(size)) return size
    const { ratio, resolution } = this.#splitSize(size)
    const square = SEEDREAM_SIDES[resolution ?? '2K']
    if (!ratio || !square) return resolution ?? '2K'
    const [width = 1, height = 1] = ratio.split(':').map(Number)
    const side = (stretch: number) => Math.floor((square * Math.sqrt(stretch)) / 16) * 16
    return `${side(width / height)}x${side(height / width)}`
  }

  #splitSize(size: string | undefined): { ratio?: string; resolution?: string } {
    const { ratio, resolution } = splitSize(size)
    if (!this.#limits) return { ratio, resolution }
    return { ratio, resolution: checkedResolution(this.model, this.#limits, resolution) }
  }

  async #orderGemini({
    prompt,
    size,
    references,
    modelOptions,
    abortSignal,
  }: Order): Promise<Answer> {
    const { model } = this
    const { ratio, resolution } = this.#splitSize(size)
    const { candidates } = await this.#client.request<{
      candidates: Array<{ content?: { parts?: GeminiPart[] } }>
    }>(`/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      order: model,
      abortSignal,
      body: {
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              ...references.map(({ url, mimeType }) => ({ fileData: { mimeType, fileUri: url } })),
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: {
            ...(resolution && { imageSize: resolution }),
            ...(ratio && { aspectRatio: ratio }),
          },
          ...modelOptions,
        },
      },
    })
    const parts = candidates?.[0]?.content?.parts?.filter(({ thought }) => !thought) ?? []
    const images = parts.flatMap(({ inlineData }) =>
      inlineData?.data ? [imageOf(inlineData.data)] : [],
    )
    const text = parts.map((part) => part.text ?? '').join('')
    if (images.length === 0) throw noImage(text)
    return { images, ...(text && { text }) }
  }
}

interface GeminiPart {
  text?: string
  thought?: boolean
  inlineData?: { data?: string }
}

function imageOf(b64Json: string): GeneratedImage {
  // 16 characters hold the 12 bytes that tell the type.
  const contentType = mimeTypeOfFile(base64ToUint8Array(b64Json.slice(0, 16)))
  return { b64Json, ...(contentType && { contentType }) }
}

function noImage(said?: string): FlatkeyError {
  return new FlatkeyError(
    said ? `The model returned no image. It says: ${said}` : 'The model returned no image.',
    { reason: said },
  )
}

/**
 * An image model on Flatkey for `generateImage()`.
 *
 * @example
 * ```ts
 * const { images } = await generateImage({
 *   adapter: flatkeyImage('seedream-5-0'),
 *   prompt: 'A red sneaker on wet asphalt at night, product photo',
 *   size: '16:9_2K',
 *   threadId,
 * })
 * ```
 */
export function flatkeyImage<TModel extends FlatkeyImageModel | (string & {})>(
  model: TModel,
  config?: FlatkeyImageConfig,
): FlatkeyImageAdapter<TModel> {
  return new FlatkeyImageAdapter(model, config)
}
