import { resolveMediaPrompt } from '@tanstack/ai'
import type {
  ImagePart,
  MediaInputMetadata,
  VideoGenerationOptions,
  VideoJobResult,
  VideoPart,
  VideoStatusResult,
  VideoUrlResult,
} from '@tanstack/ai'
import { BaseVideoAdapter } from '@tanstack/ai/adapters'
import type { DurationOptions } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'

import { FlatkeyClient, FlatkeyError, reasonOf } from './client.js'
import type { FlatkeyConfig } from './client.js'
import { toMedia } from './media.js'
import { checkedResolution, FLATKEY_VIDEO_MODELS, limitsOf, splitSize } from './models.js'
import type { FLATKEY_VIDEO_RATIOS, FlatkeyVideoLimits, FlatkeyVideoModel } from './models.js'

type Ratio = (typeof FLATKEY_VIDEO_RATIOS)[number]
type Resolution<TModel extends FlatkeyVideoModel> =
  (typeof FLATKEY_VIDEO_MODELS)[TModel]['resolutions'][number]

/**
 * A resolution, a shape, or both: `"720p"`, `"16:9"`, `"16:9_720p"`. Without a shape the video
 * follows the files of the prompt. Kling takes a resolution only.
 */
export type FlatkeyVideoSize<TModel extends string = string> = TModel extends FlatkeyVideoModel
  ? | Resolution<TModel>
    | (TModel extends `kling${string}` ? never : Ratio | `${Ratio}_${Resolution<TModel>}`)
  : string

type Input<TModel extends string> = TModel extends `kling${string}`
  ? readonly ['image']
  : readonly ['image', 'video']

export interface FlatkeyVideoOptions {
  /** Whether the video has sound. Default: true. Kling has no such switch. */
  generate_audio?: boolean
  /**
   * Every other field goes out as it is. For the fields of a model see
   * https://docs.flatkey.ai/api-reference/seedance-video-generation
   */
  [field: string]: unknown
}

export interface FlatkeyVideoConfig extends FlatkeyConfig {
  /** `modelOptions` for every call. Those of the call win. */
  defaultModelOptions?: FlatkeyVideoOptions
}

type Role = 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video'

const IMAGE_ROLES: Record<string, Role> = {
  start_frame: 'first_frame',
  end_frame: 'last_frame',
  reference: 'reference_image',
  character: 'reference_image',
}

const STATUSES: Record<string, VideoStatusResult['status']> = {
  queued: 'pending',
  in_progress: 'processing',
  completed: 'completed',
  failed: 'failed',
}

export class FlatkeyVideoAdapter<TModel extends string> extends BaseVideoAdapter<
  TModel,
  FlatkeyVideoOptions,
  Record<TModel, FlatkeyVideoOptions>,
  Record<TModel, FlatkeyVideoSize<TModel>>,
  Record<TModel, Input<TModel>>,
  Record<TModel, number>
> {
  readonly name = 'flatkey' as const
  readonly #client: FlatkeyClient
  readonly #limits: FlatkeyVideoLimits | undefined

  constructor(model: TModel, { defaultModelOptions, ...config }: FlatkeyVideoConfig = {}) {
    super({ defaultModelOptions }, model)
    this.#client = new FlatkeyClient(config)
    this.#limits = limitsOf<FlatkeyVideoLimits>(FLATKEY_VIDEO_MODELS, model)
  }

  async createVideoJob({
    prompt,
    size,
    duration = 5,
    modelOptions,
    logger,
    abortSignal,
  }: VideoGenerationOptions<
    FlatkeyVideoOptions,
    FlatkeyVideoSize<TModel>,
    number
  >): Promise<VideoJobResult> {
    const { model, name } = this
    try {
      const { text, parts, audios, models3d } = resolveMediaPrompt(prompt)
      if (audios.length > 0 || models3d.length > 0) {
        throw new Error(`${model} takes text, images and videos only.`)
      }
      const files = parts
        .filter((part) => part.type === 'image' || part.type === 'video')
        .map((part) => ({ part, role: roleOf(part) }))
      const order = this.#order(
        size,
        duration,
        files.map(({ role }) => role),
      )
      const media = await Promise.all(
        files.map(async ({ part, role }) => {
          const { url } = await toMedia(this.#client, part, abortSignal)
          return { url, role }
        }),
      )

      logger.request(
        `activity=video.create provider=${name} model=${model} size=${size ?? 'default'} duration=${duration}`,
        { provider: name, model },
      )
      const answer = await this.#client.request<{ id: string }>('/v1/videos', {
        order: model,
        abortSignal,
        body: {
          ...order,
          ...modelOptions,
          model,
          ...(model.startsWith('kling') ? klingFields(text, media) : contentFields(text, media)),
        },
      })
      if (!answer.id) {
        const reason = reasonOf(answer)
        throw new FlatkeyError(reason ?? 'Flatkey did not take the order.', { reason })
      }
      return { jobId: answer.id, model }
    } catch (error) {
      logger.errors(`${name}.createVideoJob failed`, {
        error: toRunErrorPayload(error, `${name}.createVideoJob failed`),
        source: `${name}.createVideoJob`,
      })
      throw error
    }
  }

  /** Checks an order against the limits of the model and fills in what is not given. */
  #order(size: string | undefined, duration: number, roles: Role[]): object {
    const { model } = this
    const limits = this.#limits
    const { ratio, resolution } = splitSize(size)
    if (!limits) return { duration, ratio, resolution }

    const [shortest, longest] = limits.seconds
    if (!Number.isInteger(duration) || duration < shortest || duration > longest) {
      throw new Error(
        `${model} makes videos of ${shortest} to ${longest} whole seconds, not ${duration}. adapter.snapDuration() gives the closest length.`,
      )
    }
    const count = (role: Role) => roles.filter((other) => other === role).length
    const images = count('reference_image')
    const videos = count('reference_video')
    const frames = roles.length - images - videos
    if (frames > 0 && (frames < roles.length || frames > 2 || count('first_frame') !== 1)) {
      throw new Error(
        'A video starts from one image, with or without an end_frame image, or it follows references. Set metadata.role of each image to start_frame, end_frame or reference. Without a role an image is the start_frame.',
      )
    }
    if (images > limits.images || videos > limits.videos) {
      throw new Error(
        limits.images > 0
          ? `${model} takes at most ${limits.images} reference images and ${limits.videos} reference videos.`
          : `${model} takes a start_frame and an end_frame image, but no references.`,
      )
    }

    return {
      duration,
      resolution: checkedResolution(model, limits, resolution),
      ratio: this.#ratio(ratio, roles),
      ...(!model.startsWith('kling') && { generate_audio: true }),
    }
  }

  #ratio(ratio: string | undefined, roles: Role[]): string | undefined {
    // Seedance 2.5 gives a video that starts from an image the shape of that image and refuses any other.
    if (this.model.startsWith('seedance-2.5') && roles.includes('first_frame')) return 'adaptive'
    // MiniMax H3 needs a shape when there is no file to take one from.
    if (this.model === 'MiniMax-H3' && roles.length === 0) return ratio ?? '16:9'
    return ratio
  }

  async getVideoStatus(
    jobId: string,
    { abortSignal }: { abortSignal?: AbortSignal } = {},
  ): Promise<VideoStatusResult> {
    const answer = await this.#client
      .request<{ status: string; progress: number }>(`/v1/videos/${encodeURIComponent(jobId)}`, {
        abortSignal,
      })
      .catch((error: FlatkeyError) => {
        if (error.reason !== 'task_not_exist') throw error
        const message = 'Flatkey has no video with this ID in the account of this API key.'
        return { status: 'failed', error: { message }, progress: undefined }
      })
    const status = STATUSES[answer.status ?? '']
    // Anything else would be asked for again until the time is up.
    if (!status) throw new FlatkeyError(`Flatkey gave no known status for the video ${jobId}.`)
    return {
      jobId,
      status,
      ...(answer.progress !== undefined && { progress: answer.progress }),
      ...(status === 'failed' && {
        error: reasonOf(answer) ?? 'The model could not make this video.',
      }),
    }
  }

  /**
   * The address of a finished video. It opens without an API key, so treat it as private. Flatkey
   * keeps the video for 30 days.
   */
  async getVideo(jobId: string): Promise<VideoUrlResult> {
    return {
      jobId,
      url: `${this.#client.baseURL}/v1/videos/${encodeURIComponent(jobId)}/content`,
    }
  }

  override availableDurations(): DurationOptions<number> {
    if (!this.#limits) return { kind: 'none' }
    const [min, max] = this.#limits.seconds
    return { kind: 'range', min, max, step: 1, unit: 'seconds' }
  }
}

function roleOf(part: ImagePart<MediaInputMetadata> | VideoPart<MediaInputMetadata>): Role {
  if (part.type === 'video') return 'reference_video'
  const role = part.metadata?.role ?? 'start_frame'
  const known = IMAGE_ROLES[role]
  if (!known) throw new Error(`Flatkey's video models have no use for a ${role} image.`)
  return known
}

interface VideoMedia {
  url: string
  role: Role
}

/** Every model but Kling takes a list with the prompt and every file. */
function contentFields(text: string, media: VideoMedia[]): object {
  return {
    content: [
      ...(text ? [{ type: 'text', text }] : []),
      ...media.map(({ url, role }) =>
        role === 'reference_video'
          ? { type: 'video_url', video_url: { url }, role }
          : { type: 'image_url', image_url: { url }, role },
      ),
    ],
  }
}

function klingFields(prompt: string, media: VideoMedia[]): object {
  const first = media.find(({ role }) => role === 'first_frame')
  const last = media.find(({ role }) => role === 'last_frame')
  return {
    prompt,
    ...(first && { image: first.url }),
    ...(last && { metadata: { image_tail: last.url } }),
  }
}

/**
 * A video model on Flatkey for `generateVideo()`.
 *
 * @example
 * ```ts
 * const { jobId } = await generateVideo({
 *   adapter: flatkeyVideo('seedance-2.0-mini'),
 *   prompt: 'A paper boat drifts down a rainy street, soft piano',
 *   size: '16:9_720p',
 *   duration: 5,
 *   threadId,
 * })
 * ```
 */
export function flatkeyVideo<TModel extends FlatkeyVideoModel | (string & {})>(
  model: TModel,
  config?: FlatkeyVideoConfig,
): FlatkeyVideoAdapter<TModel> {
  return new FlatkeyVideoAdapter(model, config)
}
