import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { HubError, fields, requireThat } from './model.mjs'
import { Hub } from './store.mjs'

const MAX_BODY = 1024 * 1024
const archiveURL = new URL('./hermes-plugin.zip', import.meta.url)
const plugin = existsSync(archiveURL) ? readFileSync(archiveURL) : null
// Opening a link never sends the fragment. Only the explicit download
// submits the Hermes code to this origin. It cannot consume the invitation.
const COPY = `
const element = id => document.getElementById(id)
const url = new URL(location.href)
const params = new URLSearchParams(url.hash.slice(1))
const hermes = params.has('hermes')
const share = params.has('subscription')
const key = hermes ? 'hermes' : share ? 'subscription' : 'invite'
const code = params.get(key) || ''
element('origin').textContent = url.origin
if (/^[a-zA-Z0-9_-]{43}$/.test(code) && params.getAll(key).length === 1 && !url.search) {
  if (hermes) {
    document.body.classList.add('hermes')
    document.querySelector('h1').textContent = 'Connect Hermes'
    element('intro').textContent = 'One profile · 15 minutes · Usage upload only'
    document.querySelector('ol').hidden = true
    element('setup').hidden = false
    element('finish').hidden = false
    element('ticket').value = code
    element('link').textContent = 'Copy private link for terminal'
    element('task').onclick = async () => {
      const prompt = element('prompt').textContent
      try {
        await navigator.clipboard.writeText(prompt)
        element('task').textContent = 'Copied'
      } catch {
        element('preview').open = true
        const selection = window.getSelection()
        selection.selectAllChildren(element('prompt'))
        element('task').textContent = 'Copy selected text'
      }
    }
    element('alternative').hidden = true
    element('private').textContent = 'The Hub stores timestamps, request type, event hashes, model, provider and token counts. No prompts, replies or provider keys.'
  } else if (share) {
    document.querySelector('ol').textContent = 'In BB, open Quota Share → Settings → Add subscription. Paste the link, then choose the matching account under Quotas.'
    element('alternative').hidden = true
  }
  element('instructions').hidden = false
  element('absent').hidden = true
  element('code').value = code
  for (const [id, value] of [['link',url.href], ['copy',code], ['server',url.origin]]) {
    element(id).onclick = async () => {
      try {
        await navigator.clipboard.writeText(value)
        element('result').textContent = id === 'link' ? (hermes ? 'Invite copied. Paste it at the Hermes connect prompt.' : 'Invite copied. Paste it in BB.') : id === 'copy' ? 'Code copied. Enter the Hub address too.' : 'Hub address copied.'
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
const landing = plugin => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quota Share invitation</title>
<style>
:root{color-scheme:light dark;font:16px/1.55 system-ui}body{margin:9vh auto;max-width:31rem;padding:1.4rem}h1{font-size:1.65rem;margin:.3rem 0}small{opacity:.76}button,input{font:inherit;border-radius:.55rem;border:1px solid #8888;padding:.55rem .9rem;margin:.3rem 0}input{width:100%;box-sizing:border-box;font:14px monospace}button,summary{cursor:pointer}#link{background:#245bc0;color:white;font-weight:600;border:none}#origin{overflow-wrap:anywhere}li{margin-bottom:.55rem}details{border-top:1px solid #8886;padding-top:1rem}#result{font-weight:600;min-height:1.6rem}
.hermes{margin:2vh auto;padding:1rem;font-size:.9rem}.hermes h1{font-size:1.4rem}
.hermes h2,.hermes h3{font-size:1rem;margin:1rem 0 .3rem}
.hermes details{border:none;padding:.25rem 0;font-size:.84rem}
.hermes button{font-size:.88rem;padding:.45rem .65rem}
.hermes code{font-size:.8rem;overflow-wrap:anywhere}
.hermes #intro{margin:.2rem 0;color:inherit;opacity:.75}.hermes #result{min-height:0}
#setup code,#prompt{display:block;background:#8881;padding:.65rem;border-radius:.5rem;overflow-wrap:anywhere}
#setup form{margin:0}#setup p{margin:.4rem 0}#setup button{font-size:.9rem}
</style><body>
<small id="origin"></small><h1>Quota Share invitation</h1>
<p id="absent">No complete invite found. Ask the sender for the full link including #invite= and paste it directly into Quota Share → Settings in BB.</p>
<main id="instructions" hidden>
<p id="intro">Opening this page doesn’t connect BB. The invitation works once for 15 minutes.</p>
<section id="setup" hidden>
<h2>1 · Install on the Hermes host</h2>
<form method="post" action="/v1/hermes/package" ${plugin ? '' : 'hidden'}>
<input type="hidden" id="ticket" name="invite"><button type="submit">Download plugin ZIP</button></form>
${plugin ? '' : '<p>Ask the sender for the plugin ZIP.</p>'}
<p>Send the ZIP and this text to your Hermes agent. Keep the private link out of chat.</p>
<details id="preview"><summary>Preview instructions</summary><p id="prompt">Review the attached Quota Share ZIP. Install astra-quota-share in the active Hermes profile’s plugins directory without overwriting existing files. Show me how to run connect.py connect in my own terminal on the Hermes host. Do not request my link or any credentials. Wait for me to pair before enabling the plugin and reloading Hermes.</p></details>
<button id="task">Copy instructions for Hermes</button>
<h2>2 · Pair privately in your terminal</h2>
<p>Use the command from your agent. For the default profile run</p>
<code>python3 "\${HERMES_HOME:-$HOME/.hermes}/plugins/astra-quota-share/connect.py" connect</code>
<p>Paste the full link at the hidden prompt. Confirm the Hub address with <b>y</b>.</p>
</section>
<button id="link">Copy invite link</button>
<section id="finish" hidden><h3>3 · Enable and check</h3>
<p>Ask your agent to enable the plugin, or run for the default profile</p><code>hermes plugins enable astra-quota-share</code>
<p>Reload the gateway when idle or start a new CLI session. Make one model request. The sender can check usage in Settings → Hermes.</p></section>
<ol><li>In BB, open <b>Quota Share → Settings → Join a Hub</b>.</li>
<li>Paste the link into <b>Invite link or code</b>. Check the server and choose what to share.</li>
<li>Select <b>Connect and share</b>. Check for <b>Key accepted</b> and an upload count.</li></ol>
<details id="alternative"><summary>Use the one-time code instead</summary>
<p>Paste both the code and the Hub address in BB. Choose Share under Quotas after connecting.</p>
<input readonly id="code" aria-label="One-time code"><button id="copy">Copy code</button> <button id="server">Copy Hub address</button>
</details>
<p id="result" role="status"></p><input id="fallback" hidden readonly aria-label="Copy manually">
<small id="private">Keep the invitation private. The device key is saved automatically by BB.</small>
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

export function createHubServer(hub, archive = plugin) {
  const page = landing(archive)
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
          'content-security-policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
        })
        return res.end(page)
      }
      if (req.method === 'POST' && req.url === '/v1/hermes/package') {
        requireThat(archive, 'not_found', 404)
        requireThat(/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] ?? ''), 'form_required', 415)
        let body = ''
        for await (const chunk of req) {
          body += chunk
          requireThat(body.length <= 128, 'too_large', 413)
        }
        const code = /^invite=([\w-]{43})$/.exec(body)?.[1]
        if (!code || hub.hermes.invitation(code,hub.now())?.token !== null) {
          res.writeHead(403, {'content-type':'text/plain; charset=utf-8','cache-control':'no-store'})
          return res.end('Invite expired, cancelled or already used. Ask for a new Hermes link.')
        }
        res.writeHead(200, {'content-type':'application/zip', 'cache-control':'no-store',
          'content-disposition':'attachment; filename="astra-quota-share.zip"',
          'x-content-type-options':'nosniff'})
        return res.end(archive)
      }
      requireThat(req.method === 'POST' && ['/v1/join', '/v1/sync', '/v1/invite', '/v1/quota', '/v1/member', '/v1/member/remove','/v1/offer','/v1/accept',
        '/v1/hermes/invite','/v1/hermes/join','/v1/hermes/upload','/v1/hermes/period','/v1/hermes/revoke'].includes(req.url), 'not_found', 404)
      if (req.url === '/v1/join') {
        const payload = await readJSON(req)
        fields(payload, ['invite'])
        return send(200, hub.join(payload.invite))
      }
      if (req.url === '/v1/hermes/join') return send(200, hub.hermes.join(await readJSON(req)))
      const auth = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? '')
      requireThat(auth, 'unauthorized', 401)
      const payload = await readJSON(req)
      if (req.url === '/v1/hermes/invite') return send(200, hub.hermes.invite(auth[1],payload))
      if (req.url === '/v1/hermes/period') return send(200, hub.hermes.period(auth[1],payload))
      if (req.url === '/v1/hermes/revoke') return send(200, hub.hermes.revoke(auth[1],payload))
      if (req.url === '/v1/hermes/upload') return send(200, hub.hermes.upload(auth[1],payload))
      if (req.url === '/v1/offer') return send(200, hub.offer(auth[1],payload))
      if (req.url === '/v1/accept') return send(200, hub.accept(auth[1],payload))
      if (req.url === '/v1/invite') return send(200, hub.issueInvite(auth[1], payload))
      if (req.url === '/v1/quota') return send(200, hub.setQuota(auth[1], payload))
      if (req.url === '/v1/member') return send(200, hub.addMember(auth[1], payload))
      if (req.url === '/v1/member/remove') return send(200, hub.removeMember(auth[1], payload))
      const result = hub.sync(auth[1], payload)
      if (result.admin && archive) result.hermesDownload = true
      return send(200, result)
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
