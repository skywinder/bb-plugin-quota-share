import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { HubError, fields, requireThat } from './model.mjs'
import { Hub } from './store.mjs'

const MAX_BODY = 1024 * 1024
// Someone may click an invitation instead of copying it. The code stays in the
// fragment, so this page never receives it. No scripts, no external resources.
const LANDING = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Quota Share</title><body style="font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem">
<h1 style="font-size:1.4rem">Quota Share invitation</h1>
<p>Copy the full link from the address bar. In BB open <b>Quota Share → Settings</b> and paste it.</p>
<p>The link works once and expires in 15 minutes.</p></body></html>`

async function readJSON(req) {
  requireThat(/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''), 'json_required', 415)
  requireThat(Number(req.headers['content-length'] ?? 0) <= MAX_BODY, 'too_large', 413)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    requireThat(size <= MAX_BODY, 'too_large', 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new HubError('invalid_json') }
}

export function createHubServer(hub) {
  return createServer({requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 8192}, async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(JSON.stringify(body))
    }
    try {
      if (req.method === 'GET' && req.url === '/health') {
        hub.db.prepare('SELECT 1 FROM plans LIMIT 1').get()
        return send(200, {ok: true})
      }
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        })
        return res.end(LANDING)
      }
      requireThat(req.method === 'POST' && ['/v1/join', '/v1/sync', '/v1/invite', '/v1/quota', '/v1/member', '/v1/member/remove'].includes(req.url), 'not_found', 404)
      if (req.url === '/v1/join') {
        const payload = await readJSON(req)
        fields(payload, ['invite'])
        return send(200, hub.join(payload.invite))
      }
      const auth = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? '')
      requireThat(auth, 'unauthorized', 401)
      const payload = await readJSON(req)
      if (req.url === '/v1/invite') return send(200, hub.issueInvite(auth[1], payload))
      if (req.url === '/v1/quota') return send(200, hub.setQuota(auth[1], payload))
      if (req.url === '/v1/member') return send(200, hub.addMember(auth[1], payload))
      if (req.url === '/v1/member/remove') return send(200, hub.removeMember(auth[1], payload))
      return send(200, hub.sync(auth[1], payload))
    } catch (error) {
      // Never include request bodies, headers, secrets or SQLite internals.
      if (error instanceof HubError) return send(error.status, {error: error.message})
      send(500, {error: 'server_error'})
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077)
  const hub = new Hub()
  const server = createHubServer(hub)
  server.listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? '127.0.0.1', () => {
    console.log('Quota Share Hub ready')
  })
  const shutdown = () => server.close(() => hub.close())
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
