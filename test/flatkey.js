import { createServer } from 'node:http'

/**
 * Starts a stand-in for Flatkey's API. `answer` gets every request and returns a Response, or
 * nothing to cut the connection. Pauses are written down instead of waited for.
 */
export async function startFlatkey(t, answer) {
  const requests = []
  const server = createServer(async (incoming, outgoing) => {
    const { url: path, method, headers } = incoming
    const body = new Response(incoming, { headers })
    const type = headers['content-type'] ?? ''
    const request = {
      path,
      method,
      headers,
      ...(type.includes('json') && { body: await body.json() }),
      ...(type.includes('form-data') && { form: await body.formData() }),
    }
    requests.push(request)
    const response = await answer(request, requests.length)
    if (!response) return incoming.socket.destroy()
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    outgoing.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  t.after(() => server.closeAllConnections())

  // This package and TanStack AI pause in functions named sleep. Every other timer, such as those
  // of fetch, keeps its time.
  const pauses = []
  const { setTimeout } = globalThis
  t.mock.method(globalThis, 'setTimeout', (run, ms, ...rest) => {
    if (!/\bsleep\b/.test(new Error().stack)) return setTimeout(run, ms, ...rest)
    pauses.push(ms)
    return setTimeout(run, 0, ...rest)
  })

  return {
    config: { apiKey: 'sk-example', baseURL: `http://127.0.0.1:${server.address().port}` },
    requests,
    pauses,
    /** The requests that order something. */
    get orders() {
      return requests.filter(({ path, method }) => method === 'POST' && !/temp-media/.test(path))
    },
  }
}

export const refusal = (status, message) => Response.json({ error: { message } }, { status })

const file = (start) => Buffer.concat([Buffer.from(start, 'latin1'), Buffer.alloc(8)])
export const png = file('\x89PNG\r\n\x1a\n')
export const jpeg = file('\xff\xd8\xff\xe0\0\x10JFIF')
export const mp4 = file('\0\0\0\x18ftypisom')
export const heic = file('\0\0\0\x18ftypheic')

export const text = (content) => ({ type: 'text', content })
export const fromUrl = (type, value, role) => ({
  type,
  source: { type: 'url', value },
  ...(role && { metadata: { role } }),
})
export const fromData = (type, value, role) => ({
  type,
  source: { type: 'data', value: value.toString('base64'), mimeType: 'image/png' },
  ...(role && { metadata: { role } }),
})
