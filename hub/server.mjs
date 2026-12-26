import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { HubError, fields, requireThat } from './model.mjs'
import { Hub } from './store.mjs'

const MAX_BODY = 1024 * 1024
// A fragment is never sent to the server. The only permitted script handles
// copying locally. Opening a link must never consume a single-use invitation.
const COPY = `
const element = id => document.getElementById(id)
const url = new URL(location.href)
const params = new URLSearchParams(url.hash.slice(1))
const share = params.has('subscription')
const code = params.get(share ? 'subscription' : 'invite') || ''
element('origin').textContent = url.origin
if (/^[a-zA-Z0-9_-]{43}$/.test(code) && params.getAll(share ? 'subscription' : 'invite').length === 1 && !url.search) {
  if (share) {
    document.querySelector('ol').textContent = 'In BB, open Quota Share → Settings → Add subscription. Paste the link, then choose the matching account under Quotas.'
    document.querySelector('details').hidden = true
  }
  element('instructions').hidden = false
  element('absent').hidden = true
  element('code').value = code
  for (const [id, value] of [['link',url.href], ['copy',code], ['server',url.origin]]) {
    element(id).onclick = async () => {
      try {
        await navigator.clipboard.writeText(value)
        element('result').textContent = id === 'link' ? 'Invite copied. Paste it in BB.' : id === 'copy' ? 'Code copied. Enter the Hub address too.' : 'Hub address copied.'
      } catch {
        const input = element('fallback')
        input.hidden = false
        input.value = value
        input.select()
        element('result').textContent = 'Copy the selected text manually.'
      }
    }
  }
}
`
const scriptHash = createHash('sha256').update(COPY).digest('base64')
const LANDING = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quota Share invitation</title>
<style>
:root{color-scheme:light dark;font:16px/1.55 system-ui}body{margin:9vh auto;max-width:31rem;padding:1.4rem}h1{font-size:1.65rem;margin:.3rem 0}small{opacity:.76}button,input{font:inherit;border-radius:.55rem;border:1px solid #8888;padding:.55rem .9rem;margin:.3rem 0}input{width:100%;box-sizing:border-box;font:14px monospace}button,summary{cursor:pointer}#link{background:#245bc0;color:white;font-weight:600;border:none}#origin{overflow-wrap:anywhere}li{margin-bottom:.55rem}details{border-top:1px solid #8886;padding-top:1rem}#result{font-weight:600;min-height:1.6rem}
</style><body>
<small id="origin"></small><h1>Quota Share invitation</h1>
<p id="absent">No complete invite found. Ask the sender for the full link including #invite= and paste it directly into Quota Share → Settings in BB.</p>
<main id="instructions" hidden>
<p>Opening this page doesn’t connect BB. The invitation works once for 15 minutes.</p>
<button id="link">Copy invite link</button>
<ol><li>In BB, open <b>Quota Share → Settings → Join a Hub</b>.</li>
<li>Paste the link into <b>Invite link or code</b>. Check the server and choose what to share.</li>
<li>Select <b>Connect and share</b>. Check for <b>Key accepted</b> and an upload count.</li></ol>
<details><summary>Use the one-time code instead</summary>
<p>Paste both the code and the Hub address in BB. Choose Share under Quotas after connecting.</p>
<input readonly id="code" aria-label="One-time code"><button id="copy">Copy code</button> <button id="server">Copy Hub address</button>
</details>
<p id="result" role="status"></p><input id="fallback" hidden readonly aria-label="Copy manually">
<small>Keep the invitation private. The device key is saved automatically by BB.</small>
</main><script>${COPY}</script></body></html>`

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
          'content-security-policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        })
        return res.end(LANDING)
      }
      requireThat(req.method === 'POST' && ['/v1/join', '/v1/sync', '/v1/invite', '/v1/quota', '/v1/member', '/v1/member/remove','/v1/offer','/v1/accept'].includes(req.url), 'not_found', 404)
      if (req.url === '/v1/join') {
        const payload = await readJSON(req)
        fields(payload, ['invite'])
        return send(200, hub.join(payload.invite))
      }
      const auth = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? '')
      requireThat(auth, 'unauthorized', 401)
      const payload = await readJSON(req)
      if (req.url === '/v1/offer') return send(200, hub.offer(auth[1],payload))
      if (req.url === '/v1/accept') return send(200, hub.accept(auth[1],payload))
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
