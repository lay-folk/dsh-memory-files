// dsh-memory-files — host RPC 通道（client ⇄ host，loopback-only）
// 优先挂到 webServer 的 /dsh-memory-files 前缀路由（与 dsh-client-connection 同 wire 语义），
// 回退 ctx.connection.rpc.handle；信任栅栏复用 ctx.connection.requestRejection，缺失时仅放行 loopback 同源。

export const RPC_CHANNEL = '/dsh-memory-files'
const RPC_BODY_MAX = 8 * 1024 * 1024
const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/
const INVALID_REQUEST_RPC_ID = 'invalid-request'
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1'])

function hostnameOf(hostHeader) {
  const value = String(hostHeader ?? '').trim().toLowerCase()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end === -1 ? '' : value.slice(1, end)
  }
  const colon = value.lastIndexOf(':')
  return colon === -1 ? value : value.slice(0, colon)
}

function endpointFromPath(pathname) {
  if (!pathname.startsWith(`${RPC_CHANNEL}/`)) return undefined
  const endpoint = pathname.slice(RPC_CHANNEL.length + 1)
  if (endpoint.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || !ENDPOINT_SEGMENT_PATTERN.test(seg))) return undefined
  return endpoint
}

function serverResponseJson(rpcId, result) {
  return JSON.stringify({ type: 'server-response', rpcId, result })
}

function isTrustedLoopbackRequest(req) {
  const host = req.headers?.host
  if (!host) return false
  const hostName = hostnameOf(host)
  if (!LOOPBACK_HOSTNAMES.has(hostName)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try { return new URL(origin).host.toLowerCase() === String(host).trim().toLowerCase() } catch { return false }
}

function fetchHandler(handler, log) {
  return {
    async fetch(request) {
      const endpoint = endpointFromPath(new URL(request.url).pathname)
      if (request.method !== 'POST' || endpoint === undefined) {
        return new Response('not found', { status: 404 })
      }
      const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (mediaType !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 })
      }
      let body
      try { body = await request.json() } catch {
        return new Response('body is not JSON', { status: 400 })
      }
      const rpcId = body && typeof body.rpcId === 'string' ? body.rpcId : INVALID_REQUEST_RPC_ID
      const method = body && typeof body.method === 'string' ? body.method : null
      if (rpcId === INVALID_REQUEST_RPC_ID || method === null) {
        return new Response(serverResponseJson(INVALID_REQUEST_RPC_ID, {
          ok: false,
          error: { code: 'bad-request', message: 'invalid client-request message', details: { issues: [] } },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (method !== endpoint) {
        return new Response(serverResponseJson(rpcId, {
          ok: false,
          error: {
            code: 'bad-request',
            message: `method ${JSON.stringify(method)} does not match endpoint ${JSON.stringify(endpoint)}`,
            details: { issues: [] },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      try {
        const result = await handler(endpoint, body.payload, request.signal)
        return new Response(serverResponseJson(rpcId, result), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      } catch (err) {
        log?.error?.('dsh-memory-files: rpc %s failed: %s', endpoint, err?.message ?? err)
        return new Response(`handler failure: ${String(err)}`, { status: 500 })
      }
    },
  }
}

async function httpBridge(req, res, fetchFn, maxBodyBytes) {
  const abort = new AbortController()
  res.on('close', () => { if (!res.writableEnded) abort.abort() })

  const declaredLen = req.headers['content-length']
  if (declaredLen !== undefined && Number(declaredLen) > maxBodyBytes) {
    res.writeHead(413, { connection: 'close' })
    res.end()
    req.destroy()
    return
  }
  const chunks = []
  let received = 0
  let tooLarge = false
  for await (const chunk of req) {
    received += chunk.length
    if (received > maxBodyBytes) { tooLarge = true; break }
    chunks.push(chunk)
  }
  if (tooLarge) {
    res.writeHead(413, { connection: 'close' })
    res.end()
    req.destroy()
    return
  }

  const url = `http://${req.headers.host ?? '127.0.0.1'}${req.url}`
  const init = {
    method: req.method ?? 'GET',
    headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string')),
    signal: abort.signal,
  }
  if (chunks.length > 0) init.body = Buffer.concat(chunks)
  const request = new Request(url, init)
  const response = await fetchFn.fetch(request)
  const headers = Object.fromEntries(response.headers.entries())
  res.writeHead(response.status, headers)
  if (response.body === null) { res.end(); return }
  for await (const chunk of response.body) {
    if (!res.write(chunk)) {
      await new Promise((resolve) => {
        const done = () => { res.off('drain', done); res.off('close', done); resolve() }
        res.once('drain', done)
        res.once('close', done)
      })
    }
    if (res.writableEnded) break
  }
  res.end()
}

function mountWebRoute(ctx, { handler, log }) {
  const webServer = ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function') return null
  const connection = ctx?.connection
  const fetchFn = fetchHandler(handler, log)
  const route = {
    kind: 'prefix',
    path: RPC_CHANNEL,
    handler: async (req, res) => {
      let rejection
      if (typeof connection?.requestRejection === 'function') {
        try { rejection = connection.requestRejection(req) } catch { rejection = 403 }
      } else if (!isTrustedLoopbackRequest(req)) {
        rejection = 403
      }
      if (rejection !== undefined) {
        res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }
      try {
        await httpBridge(req, res, fetchFn, RPC_BODY_MAX)
      } catch (err) {
        log?.error?.('dsh-memory-files: http bridge failed: %s', err?.message ?? err)
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: { code: 'internal', message: 'bridge failed' } }))
        } else if (!res.writableEnded) {
          res.end()
        }
      }
    },
  }
  const registered = webServer.register(route)
  const cleanup = typeof registered === 'function'
    ? () => { try { registered() } catch { /* 已清理 */ } }
    : (registered && typeof registered.then === 'function')
      ? (() => { let done = false; return async () => { if (done) return; done = true; try { const d = await registered; if (typeof d === 'function') d() } catch { /* 已清理 */ } } })()
      : () => {}
  return cleanup
}

/** 注册 RPC 通道，返回 disposer。 */
export function installMemoryRpc(ctx, { handler, log = console }) {
  const directMount = mountWebRoute(ctx, { handler, log })
  if (directMount) return directMount
  if (typeof ctx?.connection?.rpc?.handle !== 'function') {
    log?.warn?.('dsh-memory-files: 无可用 RPC 通道（缺少 webServer 与 connection.rpc），界面不可用')
    return () => {}
  }
  const handle = ctx.connection.rpc.handle(RPC_CHANNEL, handler, { authority: 'loopback' })
  return typeof handle === 'function' ? handle : () => {}
}
