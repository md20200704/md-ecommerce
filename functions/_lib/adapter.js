import { runWithCfRequestPool } from '../../api/_lib/db.js'

export async function dispatchNodeHandler(handler, context, extraQuery = {}) {
  const { request, env } = context

  // 同步 Cloudflare 環境變數與 Hyperdrive 至 process.env
  if (env) {
    for (const [key, val] of Object.entries(env)) {
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        process.env[key] = String(val)
      }
    }
    if (env.HYPERDRIVE?.connectionString) {
      process.env.DATABASE_URL = env.HYPERDRIVE.connectionString
      process.env.CF_HYPERDRIVE = '1'
    }
  }

  const url = new URL(request.url)
  const query = {}
  for (const [k, v] of url.searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(query, k)) {
      query[k] = Array.isArray(query[k]) ? [...query[k], v] : [query[k], v]
    } else {
      query[k] = v
    }
  }
  Object.assign(query, extraQuery)

  const headers = {}
  for (const [k, v] of request.headers.entries()) {
    headers[k.toLowerCase()] = v
  }
  if (!headers['x-forwarded-proto']) {
    headers['x-forwarded-proto'] = url.protocol.replace(':', '')
  }

  let body = undefined
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const contentType = headers['content-type'] || ''
    const rawText = await request.text()
    if (rawText) {
      if (contentType.includes('application/json')) {
        try {
          body = JSON.parse(rawText)
        } catch {
          body = rawText
        }
      } else if (contentType.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(rawText)
        body = Object.fromEntries(params.entries())
      } else {
        try {
          body = JSON.parse(rawText)
        } catch {
          body = rawText
        }
      }
    }
  }

  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    query,
    body,
    socket: { encrypted: url.protocol === 'https:' },
    __cfAssets: env?.ASSETS || null,
    __cfOrigin: url.origin
  }

  let statusCode = 200
  const resHeaders = new Headers()
  let responseBuilt = null

  const res = {
    status(code) {
      statusCode = Number(code) || 200
      return res
    },
    setHeader(name, value) {
      if (Array.isArray(value)) {
        resHeaders.delete(name)
        value.forEach((v) => resHeaders.append(name, String(v)))
      } else if (value !== undefined && value !== null) {
        resHeaders.set(name, String(value))
      }
      return res
    },
    writeHead(code, hdrs = {}) {
      statusCode = Number(code) || 200
      for (const [k, v] of Object.entries(hdrs)) {
        res.setHeader(k, v)
      }
      return res
    },
    json(payload) {
      if (!resHeaders.has('Content-Type')) {
        resHeaders.set('Content-Type', 'application/json; charset=utf-8')
      }
      responseBuilt = new Response(JSON.stringify(payload), {
        status: statusCode,
        headers: resHeaders
      })
      return res
    },
    send(payload) {
      if (payload !== null && typeof payload === 'object' && !(payload instanceof Uint8Array) && !(payload instanceof ArrayBuffer)) {
        return res.json(payload)
      }
      if (!resHeaders.has('Content-Type')) {
        resHeaders.set('Content-Type', 'text/plain; charset=utf-8')
      }
      responseBuilt = new Response(payload ?? '', {
        status: statusCode,
        headers: resHeaders
      })
      return res
    },
    end(payload = '') {
      if (!responseBuilt) {
        responseBuilt = new Response(payload ?? '', {
          status: statusCode,
          headers: resHeaders
        })
      }
      return res
    },
    redirect(codeOrUrl, maybeUrl) {
      const code = typeof codeOrUrl === 'number' ? codeOrUrl : 302
      const target = typeof codeOrUrl === 'string' ? codeOrUrl : maybeUrl
      resHeaders.set('Location', String(target))
      responseBuilt = new Response(null, {
        status: code,
        headers: resHeaders
      })
      return res
    }
  }

  return await runWithCfRequestPool(async () => {
    await handler(req, res)
    return responseBuilt || new Response('', { status: statusCode, headers: resHeaders })
  }, context)
}