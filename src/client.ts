import { getApiKeyFromEnv } from '@tanstack/ai-utils'

export interface FlatkeyConfig {
  /** Your Flatkey API key. Default: the environment variable `FLATKEY_API_KEY`. */
  apiKey?: string
  /** Default: `https://router.flatkey.ai`. */
  baseURL?: string
  /** Extra headers for every request. */
  headers?: Record<string, string>
  /** Default: the global `fetch`. */
  fetch?: typeof globalThis.fetch
}

/** Thrown when Flatkey refuses a request or can't be reached. */
export class FlatkeyError extends Error {
  override readonly name = 'FlatkeyError'
  /** The HTTP status of the answer. Missing when there was no answer. */
  readonly status: number | undefined
  /** The reason in Flatkey's own words. */
  readonly reason: string | undefined

  constructor(
    message: string,
    options: { status?: number; reason?: string; cause?: unknown } = {},
  ) {
    super(message, options)
    this.status = options.status
    this.reason = options.reason
  }
}

/** What a log gets of an error: its text and status, never the request with the key. */
export function forLog(error: unknown): { message: string; code?: string } {
  const { message, status } = (error ?? {}) as Partial<FlatkeyError>
  return {
    message: message || String(error),
    ...(status !== undefined && { code: String(status) }),
  }
}

const CONSOLE_URL = 'https://console.flatkey.ai'

const CHECK_FIRST = `The order may have been accepted all the same. Look for the result at ${CONSOLE_URL}/usage-logs/task before you order again.`

/** Codes of a connection that never came about, so the request can't have arrived. */
const NOT_CONNECTED = [
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
  'ConnectionRefused', // Bun
]

/** Pauses before the same request is sent again. */
const RETRY_AFTER_MS = [2_000, 5_000, 10_000]
/**
 * Flatkey takes ten uploads a minute from one address. Together these pauses last longer than
 * that minute, so a prompt with more files gets through.
 */
const RETRY_AFTER_429_MS = [...RETRY_AFTER_MS, 20_000, 30_000]

const REQUEST_TIMEOUT_MS = 2 * 60_000
/** A large image can take several minutes. */
const ORDER_TIMEOUT_MS = 10 * 60_000

export interface FlatkeyRequest {
  /** Sent as JSON, or as a form. Without a body the request is a GET. */
  body?: object | FormData
  /** The model this request orders something from. Set it for every request that costs money. */
  order?: string
  abortSignal?: AbortSignal | undefined
}

/** Fills in the defaults. */
export function resolveConfig({ apiKey, baseURL, headers, fetch }: FlatkeyConfig = {}) {
  return {
    apiKey: apiKey ?? getApiKeyFromEnv('FLATKEY_API_KEY'),
    baseURL: (baseURL ?? 'https://router.flatkey.ai').replace(/\/+(v1\/*)?$/, ''),
    headers: { 'x-flatkey-client': 'tanstack-ai', ...headers },
    // A plain call, because the fetch of some runtimes refuses to be called as a method.
    fetch:
      fetch ?? ((...request: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...request)),
  }
}

export class FlatkeyClient {
  // Private, so that a logged adapter doesn't show the key.
  readonly #config: ReturnType<typeof resolveConfig>

  constructor(config?: FlatkeyConfig) {
    this.#config = resolveConfig(config)
  }

  get baseURL(): string {
    return this.#config.baseURL
  }

  /**
   * Sends a request and returns the JSON answer.
   *
   * Reading and uploading are free, so those requests are repeated when the connection or the
   * service has a bad moment. An order is repeated only when it is certain that it was not
   * accepted: it never reached Flatkey, or the answer was a 429. In any other case a second order
   * could be charged as well.
   */
  async request<T extends object>(
    path: string,
    { body, order, abortSignal }: FlatkeyRequest = {},
  ): Promise<Partial<T>> {
    const { apiKey, baseURL, headers, fetch } = this.#config
    const isForm = body instanceof FormData
    const init: RequestInit = {
      method: body ? 'POST' : 'GET',
      headers: {
        ...headers,
        Authorization: `Bearer ${apiKey}`,
        // The type of a form holds a separator that only fetch knows.
        ...(body && !isForm && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: isForm ? body : JSON.stringify(body) }),
    }

    for (let attempt = 0; ; attempt++) {
      let status: number
      let text: string
      try {
        const timeout = AbortSignal.timeout(order ? ORDER_TIMEOUT_MS : REQUEST_TIMEOUT_MS)
        const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout
        const response = await fetch(`${baseURL}${path}`, { ...init, signal })
        status = response.status
        text = await response.text()
      } catch (error) {
        // The caller stopped the request, which is not a fault.
        abortSignal?.throwIfAborted()
        const { code, message } = connectionFault(error)
        const maybeAccepted = order !== undefined && !NOT_CONNECTED.includes(code)
        const pause = RETRY_AFTER_MS[attempt]
        if (!maybeAccepted && pause !== undefined) {
          await sleep(pause, abortSignal)
          continue
        }
        throw new FlatkeyError(
          `No answer from Flatkey: ${message}.${maybeAccepted ? ` ${CHECK_FIRST}` : ''}`,
          { cause: error },
        )
      }

      const answer = parseJson(text)
      if (status < 400) return answer as Partial<T>
      const pause = (status === 429 ? RETRY_AFTER_429_MS : RETRY_AFTER_MS)[attempt]
      if (pause !== undefined && (order ? status === 429 : isTemporary(status))) {
        await sleep(pause, abortSignal)
        continue
      }
      const reason = reasonOf(answer)
      throw new FlatkeyError(explain(status, reason, order), {
        status,
        ...(reason !== undefined && { reason }),
      })
    }
  }
}

/** Whether the same request can be answered a moment later. */
function isTemporary(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/** The reason Flatkey gives in an answer. The shape depends on what refused the request. */
export function reasonOf(answer: object): string | undefined {
  const { error, message } = answer as { error?: unknown; message?: unknown }
  const reason = (error as { message?: unknown } | undefined)?.message ?? error ?? message
  return typeof reason === 'string' && reason.trim() ? reason.trim() : undefined
}

function connectionFault(error: unknown): { code: string; message: string } {
  // fetch says "fetch failed" and puts the real reason into the cause.
  const { code, message, name, cause } = error as Error & { code?: unknown }
  const source = (cause ?? {}) as Partial<Error> & { code?: unknown }
  return {
    code: String(source.code ?? code ?? ''),
    message: source.message || String(source.code ?? '') || message || name,
  }
}

function parseJson(text: string): object {
  try {
    return Object(JSON.parse(text))
  } catch {
    return {}
  }
}

function sleep(ms: number, abortSignal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    abortSignal?.throwIfAborted()
    const stop = () => {
      clearTimeout(timer)
      reject(abortSignal?.reason)
    }
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    abortSignal?.addEventListener('abort', stop, { once: true })
  })
}

function explain(status: number, reason: string | undefined, order: string | undefined): string {
  const said = reason ? ` Flatkey says: ${reason}` : ''
  if (status === 401) {
    return `Flatkey does not accept this API key. Your keys are at ${CONSOLE_URL}/keys.${said}`
  }
  if (status === 402 || (status === 403 && /quota|balance/i.test(reason ?? ''))) {
    return `The balance is too low for this request. Add balance at ${CONSOLE_URL}/wallet, or raise the quota of the key at ${CONSOLE_URL}/keys.${said}`
  }
  if (status === 403 && order) {
    return `This API key may not use ${order}. Allow the model in the settings of the key at ${CONSOLE_URL}/keys.${said}`
  }
  if (status === 429) {
    return `Too many requests at once. Try again in a minute.${said}`
  }
  if (status >= 500) {
    // Without a reason the answer comes from a gateway on the way, which knows nothing about the order.
    const next = order && !reason ? CHECK_FIRST : 'Try again in a few minutes.'
    return `Flatkey could not complete the request. ${next}${said}`
  }
  return reason ?? `Flatkey refused the request with status ${status}.`
}
