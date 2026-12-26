import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { request } from 'node:https'
import { Hub } from '../store.mjs'
import { createHubServer } from '../server.mjs'

const day = 86_400_000
const key = () => randomBytes(32).toString('base64url')

test('Hermes invite, offline outbox, HTTPS retry, per-instance usage, revocation and access scope', async t => {
  const dir = mkdtempSync(join(tmpdir(),'quota-hermes-'))
  const cert = join(dir,'cert.pem'), privateKey = join(dir,'key.pem')
  let now = Date.now()
  const env = {HUB_ADMIN:'owner/mac'}
  let hub = new Hub(dir,() => now,env)
  const owner = hub.join(hub.invite('owner','mac')).token
  const friend = hub.join(hub.invite('friend','bb')).token
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',privateKey,'-out',cert],
    {stdio:'ignore'})
  const ca = readFileSync(cert)
  const archive = Buffer.from("test-archive")
  const server = createServer({key:readFileSync(privateKey),cert:ca},
    (req,res) => createHubServer(hub, archive).listeners('request')[0](req,res))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => {
    server.close()
    hub.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const origin = 'https://127.0.0.1:' + server.address().port
  function post(path, payload, token) {
    return new Promise((resolve,reject) => {
      const req = request(origin + path,{ca,method:'POST',headers:{
        'content-type':'application/json',...(token && {authorization:'Bearer ' + token}),
      }}, res => {
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({status:res.statusCode,body:JSON.parse(body)}))
        res.on('error',reject)
      })
      req.on('error',reject)
      req.end(JSON.stringify(payload))
    })
  }
  function download(code) {
    return new Promise((resolve,reject) => {
      const req = request(origin + '/v1/hermes/package',{ca,method:'POST',headers:{
        'content-type':'application/x-www-form-urlencoded',
      }}, res => {
        const chunks = []
        res.on('data',chunk => chunks.push(chunk))
        res.on('end',() => resolve([res.statusCode, Buffer.concat(chunks)]))
        res.on('error',reject)
      })
      req.on('error',reject)
      req.end('invite='+code)
    })
  }
  const invite = name => post('/v1/hermes/invite',{name},owner)
  const sync = token => post('/v1/sync',{records:[]},token)
  assert.equal((await post('/v1/hermes/invite',{name:'Someone'},friend)).status,403)
  assert.equal((await post('/v1/hermes/upload',{events:[]},owner)).status,401)
  const first = await invite('Home Hermes')
  assert.equal(first.status,200)
  const second = await invite('Friend Hermes')
  assert.deepEqual(Object.keys(second.body).sort(), ['code','expiresAt'])
  assert.equal((await sync(owner)).body.hermesDownload,true)
  assert.equal((await sync(friend)).body.hermesDownload,undefined)
  assert.equal((await download(key()))[0],403)
  assert.deepEqual(await download(second.body.code),[200,archive])
  assert.deepEqual(await download(second.body.code),[200,archive])
  const friendCredential = key()
  const paired = await post('/v1/hermes/join',{invite:second.body.code,token:friendCredential})
  assert.equal(paired.status,200)
  assert.equal((await download(second.body.code))[0],403)
  assert.deepEqual(await post('/v1/hermes/join',{invite:second.body.code,token:friendCredential}),paired)
  assert.equal((await post('/v1/hermes/join',{invite:second.body.code,token:key()})).status,403)
  assert.equal((await sync(friendCredential)).status,401)
  const localDir = fileURLToPath(new URL('../../hermes/astra-quota-share/',import.meta.url))
  // The real Python client uses a certificate trusted only inside this test.
  const script = `
from telemetry import Outbox, parse_invite, usage_event, post
import sys
origin, invite = parse_invite(sys.argv[1])
outbox = Outbox(sys.argv[2])
assert outbox.connect(origin, invite) == "Home Hermes"
assert usage_event("main", api_request_id="none", usage=None) is None
for kind, model, counter in [("main", "model-a", 100), ("auxiliary", "model-b", 20)]:
    event = usage_event(kind, api_request_id="same-id", provider="test-provider",
        response_model=model, usage={"input_tokens":counter, "output_tokens":30,
          "cache_read_tokens":10, "cache_write_tokens":5, "reasoning_tokens":2},
        assistant_message="PRIVATE", session_id="PRIVATE")
    assert "PRIVATE" not in str(event)
    outbox.enqueue(event)
    outbox.enqueue(event)
with outbox.open() as db:
    token = db.execute("SELECT token FROM pairing").fetchone()[0]
# Simulate Hub commit followed by interruption before the local receipt.
post(origin, "upload", {"events":[event]}, token)
reopened = Outbox(sys.argv[2])
assert reopened.status()[1] == 2
assert reopened.flush_batch() == 2
assert reopened.status()[1] == 0
`
  await promisify(execFile)('python3',['-B','-c',script,origin + '/#hermes=' + first.body.code,join(dir,'profile')],{
    cwd:localDir,env:{...process.env,SSL_CERT_FILE:cert},timeout:15_000,
  })
  const event = {id:'a'.repeat(64),at:now,provider:'openrouter',model:'anthropic/claude',
    kind:'main',input:7,output:3,cacheRead:2,cacheWrite:1,reasoning:1}
  const received = await post('/v1/hermes/upload',{events:[event]},friendCredential)
  assert.deepEqual(received,{status:200,body:{received:1}})
  assert.equal((await post('/v1/hermes/upload',{events:[{...event,prompt:'private'}]},friendCredential)).status,400)
  const ownerView = (await sync(owner)).body.hermes
  assert.deepEqual(ownerView.map(instance => [instance.name,instance.month.requests,instance.month.input]),
    [['Friend Hermes',1,7],['Home Hermes',2,120]])
  assert.deepEqual(ownerView[1].models.map(m => m.model),['model-a','model-b'])
  assert.equal(ownerView[1].month.cacheRead,20)
  assert.equal((await sync(friend)).body.hermes,undefined)
  assert.equal((await post('/v1/hermes/revoke',{id:paired.body.id},friend)).status,403)
  assert.equal((await post('/v1/hermes/revoke',{id:paired.body.id},owner)).status,200)
  assert.equal((await post('/v1/hermes/upload',{events:[event]},friendCredential)).status,401)
  const third = await invite('Quota')
  const credential = key()
  const {body:{id}} = await post('/v1/hermes/join',{invite:third.body.code,token:credential})
  const events = [0,1,2,3,4].map(n => ({...event, id:String(n).repeat(64),at:now-4+n,
    provider:n===2?'other':'openai-codex'}))
  assert.equal((await post('/v1/hermes/upload',{events},credential)).status,200)
  const period = (token,args={}) => post('/v1/hermes/period',{id,start:now-3,at:now-1,...args},token)
  assert.deepEqual(await period(owner),{status:200,body:[
    {model:event.model,requests:2,input:14,output:6,cacheRead:4,cacheWrite:2,reasoning:2}]})
  assert.equal((await period(friend)).status,403)
  assert.equal((await period(credential)).status,401)
  assert.equal((await period(owner,{at:now-4})).status,400)
  await post('/v1/hermes/revoke',{id},owner)
  // Disconnect stops writes but preserves the historical window.
  assert.equal((await period(owner)).body[0].input,14)
  assert.equal((await period(friend)).status,403)
  assert.equal((await post('/v1/hermes/upload',{events},credential)).status,401)
  const cancelled = await invite('Cancelled')
  const ticket = (await sync(owner)).body.hermes.find(h=>h.name==='Cancelled')
  await post('/v1/hermes/revoke',{id:ticket.id},owner)
  assert.equal((await download(cancelled.body.code))[0],403)
  const unused = await invite('Unused')
  now += 8 * day
  assert.equal((await download(unused.body.code))[0],403)
  hub.close()
  hub = new Hub(dir,() => now,env)
  assert.equal((await post('/v1/hermes/join',{invite:unused.body.code,token:key()})).status,403)
  const history = (await sync(owner)).body.hermes
  assert.equal(history[0].revoked,true)
  assert.equal(history[0].week.requests,0)
  assert.equal(history[0].month.requests,1)
  assert.equal(history[1].month.output,60)
})

test('lost pairing receipt can be recovered after expiry only for the same active credential', t => {
  const dir = mkdtempSync(join(tmpdir(),'quota-join-'))
  let now = Date.now()
  const hub = new Hub(dir,()=>now,{HUB_ADMIN:'owner/mac'})
  t.after(()=>{ hub.close(); rmSync(dir,{recursive:true,force:true}) })
  const owner = hub.join(hub.invite('owner','mac')).token
  const ticket = hub.hermes.invite(owner,{name:'Home'})
  const joinArgs = {invite:ticket.code,token:key()}
  const receipt = hub.hermes.join(joinArgs)
  now = ticket.expiresAt + 1
  assert.equal(hub.hermes.invitation(ticket.code, now), undefined)
  assert.throws(()=>hub.hermes.join({...joinArgs,token:key()}),/invalid_invite/)
  assert.throws(()=>hub.hermes.join({...joinArgs,invite:key()}),/invalid_invite/)
  assert.deepEqual(hub.hermes.join(joinArgs),receipt)
  hub.hermes.revoke(owner,{id:receipt.id})
  assert.throws(()=>hub.hermes.join(joinArgs),/invalid_invite/)
})

test('Hermes keeps legacy batches but scrubs addresses and URLs from labels', t => {
  const dir = mkdtempSync(join(tmpdir(),'quota-label-'))
  const hub = new Hub(dir,Date.now,{HUB_ADMIN:'owner/mac'})
  t.after(()=>{ hub.close(); rmSync(dir,{recursive:true,force:true}) })
  const owner = hub.join(hub.invite('owner','mac')).token
  const token=key()
  hub.hermes.join({invite:hub.hermes.invite(owner,{name:'Testing'}).code,token})
  const event = {id:'d'.repeat(64),at:Date.now(),provider:'openai-codex',model:'vendor/model:v1',
    kind:'main',input:1,output:0,cacheRead:0,cacheWrite:0,reasoning:0}
  const legacy = [
    {...event,id:'a'.repeat(64),model:'me@example.invalid'},
    {...event,id:'b'.repeat(64),provider:'https://example.invalid/private'},
    {...event,id:'c'.repeat(64),model:'model@20250514'},
    event,
  ]
  assert.equal(hub.hermes.overview(Date.now())[0].lastSeen,null)
  assert.equal(hub.hermes.upload(token,{events:legacy}).received,4)
  const agent = hub.hermes.overview(Date.now())[0]
  assert.ok(agent.lastSeen)
  assert.equal(agent.week.requests,4)
  assert.doesNotMatch(JSON.stringify(agent),/example.invalid/)
  assert.ok(agent.models.some(m=>m.model==='model@20250514'))
  assert.ok(agent.models.some(m=>m.provider==='unknown'))
  assert.ok(agent.models.some(m=>m.model==='unknown'))
})

test('Hermes Python queue isolates storage faults, scrubs old events and stops after revocation', async t => {
  const dir = mkdtempSync(join(tmpdir(),'quota-python-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd = fileURLToPath(new URL('../../hermes/astra-quota-share/',import.meta.url))
  const script = `
import contextlib, io, sqlite3, sys
from unittest.mock import patch
from urllib.error import HTTPError
import telemetry as t

box=t.Outbox(sys.argv[1])
with patch.object(t,'post',return_value={'id':'a'*36,'name':'Agent'}):
    box.connect("https://example.invalid","x"*43)
reporter=t.Reporter(box)
call=dict(api_request_id="one", model="user@example.invalid", provider="https://example.invalid/private", usage={"input_tokens":3})
event=t.usage_event("main", **call)
assert event["model"] == event["provider"] == "unknown"
assert t.metric("vendor/model:v1") == "vendor/model:v1"
for label in ("model@20250514", "model@001", "model@default"):
    assert t.metric(label) == label
errors=io.StringIO()
with contextlib.redirect_stderr(errors), patch.object(box,'enqueue',side_effect=sqlite3.OperationalError('private-path')):
    reporter.capture("main",**call)
assert 'OperationalError' in errors.getvalue() and 'private-path' not in errors.getvalue()
box.enqueue(dict(event, model=call["model"], provider=call["provider"]))
with patch.object(t,'post',side_effect=HTTPError('https://example.invalid',401,'',{},io.BytesIO(b"proxy"))):
    try:
        box.flush_batch()
        assert False
    except HTTPError:
        assert not box.status()[0]["revoked"]
reply=io.BytesIO(b'{"error":"unauthorized"}')
with patch.object(t,'post',side_effect=HTTPError('https://example.invalid',401,'',{},reply)) as post:
    assert box.flush_batch()==0
    assert post.call_args.args[2]["events"] == [event]
    reopened=t.Outbox(sys.argv[1])
    t.Reporter(reopened).capture("main",**dict(call,api_request_id="two"))
    seat,queued=reopened.status()
    assert seat["revoked"] and queued==1
    assert reopened.flush_batch()==0 and post.call_count==1
    try:
        reopened.disconnect(False)
        assert False
    except ValueError as error:
        assert "Access revoked" in str(error)
with patch.object(t,'post',return_value={'id':'b'*36,'name':'Next'}):
    reopened.disconnect(True)
    reopened.connect("https://example.invalid","y"*43)
assert not reopened.status()[0]["revoked"]
reporter.capture("main",**call)
with patch.object(t,'post',return_value={'received':1}):
    assert box.flush_batch()==1

# Register in a simulated Hermes host and retry storage after a startup lock.
import importlib, sqlite3, types
from pathlib import Path
sys.path.insert(0,str(Path.cwd().parent))
module=importlib.import_module("astra-quota-share")
host=types.SimpleNamespace()
hooks={}
host.register_hook=hooks.__setitem__
stubs={"hermes_cli.plugins": types.SimpleNamespace(VALID_HOOKS={"post_api_request"}),
       "hermes_constants": types.SimpleNamespace(get_hermes_home=lambda:sys.argv[1])}
with patch.dict(sys.modules,stubs), patch.object(module,"Thread"), patch.object(module.telemetry,"Outbox",side_effect=[sqlite3.OperationalError("busy"),box]):
    module.register(host)
    hooks["post_api_request"](**call)
    hooks["post_api_request"](**call)
    assert box.status()[1]==1

# Wait out a brief writer lock instead of losing an event under contention.
from threading import Timer
writer=sqlite3.connect(box.path, check_same_thread=False)
try:
    writer.execute("BEGIN IMMEDIATE")
    release=Timer(0.25,writer.rollback)
    release.start()
    reporter.capture("main",**dict(call,api_request_id="contended"))
    release.join()
    assert box.status()[1]==2
finally:
    writer.close()
`
  await promisify(execFile)('python3',['-B','-c',script,dir],{cwd,timeout:30000})
})
