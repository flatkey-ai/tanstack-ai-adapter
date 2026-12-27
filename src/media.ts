import type { ImagePart, VideoPart } from '@tanstack/ai'
import { base64ToUint8Array } from '@tanstack/ai-utils'

import { FlatkeyError, reasonOf } from './client.js'
import type { FlatkeyClient } from './client.js'

/** A file of the prompt, at an address Flatkey can read. */
export interface Media {
  url: string
  mimeType: string
}

const MEGABYTE = 1024 * 1024

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
}

/** Uploads a file that comes as data. An address stays as it is. */
export async function toMedia(
  client: FlatkeyClient,
  { type, source }: ImagePart | VideoPart,
  abortSignal: AbortSignal | undefined,
): Promise<Media> {
  const { value } = source
  if (source.type === 'data' || value.startsWith('data:')) {
    const file = base64ToUint8Array(value.slice(value.indexOf(',') + 1))
    return await upload(client, type, file, abortSignal)
  }
  if (!/^https:\/\//i.test(value)) {
    throw new Error(
      `Flatkey reads files from addresses that start with https://. Pass the ${type} at ${value} as data instead.`,
    )
  }
  return { url: value, mimeType: source.mimeType ?? mimeTypeOfAddress(value) }
}

/** Puts a file into Flatkey's temporary storage. The link to it works for 12 hours. */
async function upload(
  client: FlatkeyClient,
  type: 'image' | 'video',
  file: Uint8Array,
  abortSignal: AbortSignal | undefined,
): Promise<Media> {
  const mimeType = mimeTypeOfFile(file)
  if (!mimeType?.startsWith(`${type}/`) || !(mimeType in EXTENSIONS)) {
    const types = type === 'image' ? 'JPEG, PNG and WebP images' : 'MP4 and MOV videos'
    throw new Error(`Flatkey takes ${types}. The ${type} in the prompt has another type.`)
  }
  const limit = type === 'image' ? 20 : 200
  if (file.length > limit * MEGABYTE) {
    throw new Error(`Flatkey takes ${type}s of up to ${limit} MB. The one in the prompt is larger.`)
  }

  const form = new FormData()
  form.append(
    'file',
    new Blob([file as BlobPart], { type: mimeType }),
    `input.${EXTENSIONS[mimeType]}`,
  )
  const answer = await client.request<{ data: { signed_url?: string } }>(
    `/v1/temp-media/${type}s`,
    { body: form, abortSignal },
  )
  // A file that is refused is answered with status 200 and a message.
  const url = answer.data?.signed_url
  if (!url) {
    const reason = reasonOf(answer)
    throw new FlatkeyError(reason ?? `Flatkey did not take the ${type} in the prompt.`, { reason })
  }
  return { url, mimeType }
}

/** The type of a file by its first bytes. The type a caller gives can be wrong. */
export function mimeTypeOfFile(file: Uint8Array): string | undefined {
  const start = String.fromCharCode(...file.subarray(0, 12))
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (start.startsWith('\x89PNG')) return 'image/png'
  if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'image/webp'
  if (start.slice(4, 8) !== 'ftyp') return undefined
  const brand = start.slice(8)
  // HEIC and AVIF photos use the same container as MP4.
  if (/^(hei|hev|mif|msf|avi)/.test(brand)) return 'image/heif'
  return brand.startsWith('qt') ? 'video/quicktime' : 'video/mp4'
}

function mimeTypeOfAddress(address: string): string {
  const extension = /\.(\w+)(?:[?#]|$)/.exec(address)?.[1]?.toLowerCase().replace('jpeg', 'jpg')
  const known = Object.keys(EXTENSIONS).find((mimeType) => EXTENSIONS[mimeType] === extension)
  return known ?? 'image/png'
}
