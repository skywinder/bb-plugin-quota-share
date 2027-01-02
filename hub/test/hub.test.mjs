import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer as httpsServer, request } from 'node:https'
import { once } from 'node:events'
import { Hub } from '../store.mjs'
import { createHubServer } from '../server.mjs'
import { split } from '../model.mjs'

const config = {
  me: {cap: 50, devices: {desktop: 80, laptop: 20}},
  friend: {cap: 50, devices: {mac: 100}},
}
const start = Date.UTC(2030, 1, 1)
const week = {pool:'codex', window:'7d', end:start + 7 * 86_400_000}
const short = {pool:'codex', window:'5h', end:start + 5 * 3_600_000}
const other = {...week, pool:'gemini'}
const record = (used, tokens = 100, seq = 1, key = week, model = 'm1') => ({...key, used, tokens, seq, model})
const receipt = v => [{...week, version:v}]
const find = (result, key = week) => result.windows.find(w => w.pool === key.pool && w.window === key.window && w.end === key.end)
const setup = (t, env = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'test-quota-share-'))
  let time = start
  const clock = () => time
  const state = {dir, hub:new Hub(dir, clock, env), advance: ms => { time += ms }, restart: (updated = env) => {
    state.hub.close()
    state.hub = new Hub(dir, clock, updated)
  }}
  state.hub.plan('codex', config)
  state.hub.plan('gemini', {me:{cap:100,devices:{desktop:100}}})
  t.after(() => {
    state.hub.close()
    rmSync(dir, {recursive:true, force:true})
  })
  const pair = (m,d) => state.hub.join(state.hub.invite(m,d)).token
  return Object.assign(state, {desktop:pair('me','desktop'), laptop:pair('me','laptop'), mac:pair('friend','mac')})
}

test('manual shares, independent budgets, stale and duplicate snapshots, restart', t => {
  const state = setup(t)
  const {hub, desktop, laptop, mac} = state
  const records = [record(40,400), record(10,100,1,short),record(null,200,1,other),record(25,100,1,{...week,pool:'unconfigured'})]
  const first = hub.sync(desktop,{records})
  assert.equal(first.windows.length,3)
  assert.equal(find(first).allowance,40)
  assert.equal(find(first,other).allowance,100)
  assert.equal(find(first,other).members[0].used,null)
  assert.equal(find(first,short).members.find(m=>m.member==='me').used,10)
  assert.deepEqual(hub.sync(desktop,{records}),first)
  assert.equal(find(hub.sync(laptop,{records:[record(0,0)]})).allowance,10)
  const peer = hub.sync(mac,{records:[record(20,200)]})
  assert.equal(peer.windows.length,2)
  assert.equal(find(peer).allowance,50)
  assert.equal(find(peer).members.find(m=>m.member==='me').used,40)
  state.restart()
  const second = state.hub.sync(desktop,{records:[record(41,410,2),record(1,10,1,week,'m2')]})
  const stale = state.hub.sync(desktop,{records})
  assert.deepEqual(second.windows,stale.windows)
  assert.equal(stale.receipt.outdated,1)
  assert.equal(stale.receipt.excluded,1)
  const self = find(stale).members.find(m=>m.member==='me')
  assert.equal(self.used,42)
  assert.equal(self.tokens,420)
  assert.deepEqual(self.models,[{model:'m1',tokens:410},{model:'m2',tokens:10}])
  assert.equal(JSON.stringify(stale).includes(desktop),false)
  assert.equal(JSON.stringify(stale).includes('laptop'),false)
  assert.equal(JSON.stringify(state.hub.status()).includes(desktop),false)
})

test('operator diagnostics track accepted counters separately from missing or discarded estimates', t => {
  const state = setup(t)
  const {hub, desktop, mac, advance} = state
  const report = { ...week, tokens: 100, scale: '0123456789abcdef', meter: 15, at: start, partial: false }
  const missing = {records: [record(null)], reports: [{...report, points: null}]}
  const first = hub.sync(mac, missing)
  hub.sync(mac, missing)
  hub.sync(desktop, {records: [record(4)], reports: [{...report, points: 4}]})
  assert.equal(first.receipt.accepted, 1)
  assert.equal(Object.hasOwn(first, 'history'), false)
  assert.throws(() => hub.sync(mac, {records: [], reports: [report]}), /invalid_reports/)
  state.restart()
  const {history, windows} = state.hub.diagnostics(1)
  assert.deepEqual(history.map(({member, packets, accepted, reports, missing_points, discarded_points}) =>
    ({member, packets, accepted, reports, missing_points, discarded_points})), [
    {member:'friend', packets:2, accepted:2, reports:2, missing_points:2, discarded_points:0},
    {member:'me', packets:1, accepted:1, reports:1, missing_points:0, discarded_points:1},
  ])
  const friend = windows.find(w => w.member === 'friend')
  assert.equal(friend.tokens, 100)
  assert.equal(friend.points, null)
  assert.equal(friend.meter, 15)
  advance(7 * 86_400_000)
  state.hub.sync(mac, {records: []})
  assert.equal(state.hub.db.prepare('SELECT count(*) AS count FROM sync_history').get().count, 1)
})

test('reset jitter shares counters and acknowledgements across retries and restarts', t => {
  const state = setup(t)
  const {hub, desktop, laptop, mac} = state
  const early = {...week, end:week.end-1000}
  const late = {...week, end:week.end+4999}
  const base = [record(40,400)]
  const idle = [record(0,0,1,early)]
  hub.sync(desktop,{records:base})
  hub.sync(laptop,{records:idle})
  const records = [record(20,200,1,late)]
  const first = hub.sync(mac,{records})
  assert.equal(first.windows.length,1)
  assert.equal(find(first,late).members.find(m=>m.member==='me').tokens,400)
  assert.deepEqual(hub.sync(mac,{records}),first)
  assert.deepEqual(hub.status().windows.map(w=>w.end),[week.end,week.end])
  const phase = hub.rebalance(week,'me')
  hub.sync(desktop,{records:base,ack:receipt(phase.version)})
  state.restart()
  const result = state.hub.sync(laptop,{records:idle,ack:[{...early,version:phase.version}]})
  assert.equal(find(result,early).allowance,2)
  assert.equal(find(result,early).version,phase.version+1)
  const peer = state.hub.sync(mac,{records:[record(19,190,2,early)]})
  assert.equal(find(peer,early).members.find(m=>m.member==='friend').tokens,200)
  const current = state.hub.sync(desktop,{records:base})
  assert.equal(current.windows.length,1)
  assert.equal(find(current).members.find(m=>m.member==='friend').used,20)
  assert.equal(find(current).allowance,48)
})

test('jitter does not cross pools, budget labels, ambiguous matches or the 5 second boundary', t => {
  const {hub, desktop} = setup(t)
  const next = {...week,end:week.end+5000}
  const between = {...week,end:week.end+2000}
  const budget = {...between,window:'7d · T1000'}
  const gemini = {...other,end:between.end}
  const keys = [week,next,between,budget,gemini,short]
  const records = keys.map((key,i)=>record(i+1,10+i,1,key))
  const result = hub.sync(desktop,{records})
  assert.equal(result.windows.length,keys.length)
  for (const [i,key] of keys.entries()) {
    assert.equal(find(result,key).members.find(m=>m.member==='me').tokens,10+i)
  }
  // An exact reset wins even when other windows are also within tolerance.
  const second = hub.sync(desktop,{records:[record(4,30,2,between)]})
  assert.equal(find(second,between).members.find(m=>m.member==='me').tokens,30)
  assert.equal(find(second).members.find(m=>m.member==='me').tokens,10)
  assert.equal(find(second,next).members.find(m=>m.member==='me').tokens,11)
})

test('late records never update a closed reset or leak into a nearby open one', t => {
  const {hub, desktop, advance} = setup(t)
  hub.sync(desktop,{records:[record(20,200,1,short)]})
  advance(short.end-start)
  const live = {...short,end:short.end+1000}
  const current = hub.sync(desktop,{records:[record(1,10,1,live),record(25,250,2,short)]})
  assert.equal(current.windows.length,1)
  assert.equal(find(current,live).members.find(m=>m.member==='me').tokens,10)
  assert.equal(hub.rows([short.pool,short.window,short.end],'me')[0].tokens,200)
})

test('80/20 from 10 remaining, two-phase acknowledgement, delayed delivery and rollover', t => {
  const state = setup(t)
  const {hub, desktop, laptop, mac} = state
  const base = [record(40,400)]
  const idle = [record(0,0)]
  hub.sync(desktop,{records:base})
  assert.throws(()=>hub.rebalance(week,'me'), /sync_all_devices/)
  hub.sync(laptop,{records:idle})
  const phase = hub.rebalance(week,'me')
  assert.deepEqual(phase.grants,{desktop:40,laptop:0})
  assert.equal(phase.version,2)
  // A lost response or an acknowledgement for an old version cannot release funds.
  assert.equal(find(hub.sync(desktop,{records:base,ack:receipt(2)})).allowance,40)
  assert.equal(find(hub.sync(laptop,{records:idle,ack:receipt(1)})).allowance,0)
  assert.equal(find(hub.sync(mac,{records:[record(3)],ack:receipt(2)})).allowance,50)
  state.restart()
  assert.equal(find(state.hub.sync(laptop,{records:idle,ack:receipt(2)})).allowance,2)
  const confirmed = find(state.hub.sync(desktop,{records:base,ack:receipt(2)}))
  assert.equal(confirmed.allowance,48)
  assert.equal(confirmed.version,3)
  state.advance(180_000)
  const partial = find(state.hub.sync(laptop,{records:[record(1,10,2)]}))
  assert.equal(partial.allowance,2)
  assert.throws(()=>state.hub.rebalance(week,'me'),/sync_all_devices/)
  const after = find(state.hub.sync(desktop,{records:[record(46,460,2)]}))
  assert.equal(after.allowance,48)
  assert.equal(after.members.find(m=>m.member==='me').used,47)
  assert.equal(after.members.find(m=>m.member==='friend').used,3)
  state.hub.plan('codex',{...config, me:{cap:50,devices:{desktop:60,laptop:40}}})
  assert.equal(find(state.hub.sync(desktop,{records:[]})).allowance,48)
  state.advance(7*86_400_000)
  const newWeek = {...week,end:week.end+7*86_400_000}
  const current = state.hub.sync(laptop,{records:[record(2,20,3),record(1,5,1,newWeek)]})
  assert.equal(current.windows.length,1)
  assert.equal(find(current,newWeek).allowance,20)
  assert.equal(find(current,newWeek).members.find(m=>m.member==='me').tokens,5)
})

test('invalid splits, precision and manual overrun', () => {
  assert.deepEqual(split(50,{d:80,l:20},{d:56,l:1}),{d:56,l:1})
  const out = split(60,{a:33.33,b:33.33,c:33.34})
  assert.ok(Math.abs(Object.values(out).reduce((a,b)=>a+b,0)-60) < 1e-8)
})

test('zero snapshots, interrupted redistribution, stale acknowledgement and explicit cancel', t => {
  const {hub, advance, desktop, laptop} = setup(t)
  const idle = [record(0,0,1,week,'unknown')]
  hub.sync(desktop,{records:idle})
  advance(150_000)
  const usage = [record(40,400,10)]
  const active = find(hub.sync(desktop,{records:usage}))
  assert.deepEqual(active.members.find(m=>m.member==='me').models,[{model:'m1',tokens:400}])
  hub.sync(laptop,{records:idle})
  const phase = hub.rebalance(week,'me')
  hub.sync(desktop,{records:[record(20,200,2)],ack:receipt(phase.version)})
  const before = find(hub.sync(laptop,{records:idle,ack:receipt(phase.version)}))
  assert.equal(before.version,phase.version)
  assert.equal(before.allowance,0)
  const cancel = hub.rebalance(week,'me',true)
  assert.equal(cancel.waiting,null)
  assert.deepEqual(cancel.grants,{desktop:40,laptop:10})
  const after = find(hub.sync(desktop,{records:usage,ack:receipt(phase.version)}))
  assert.equal(after.version,cancel.version)
  assert.equal(after.allowance,40)
})

test('refuse accidental disclosures, over-allocated plans and token takeover', t => {
  const {hub, advance, desktop} = setup(t)
  assert.throws(()=>hub.plan('bad',{...config, me:{cap:60,devices:{d:100}}}),/member_caps/)
  assert.throws(()=>hub.plan('bad',{me:{cap:50,devices:{d:60,l:10}}}),/device_shares/)
  for (const privateField of ['threadId','threadTitle','prompt','account','key','path','providerKey','member']) {
    assert.throws(()=>hub.sync(desktop,{records:[record(1),{...record(2),[privateField]:'x'}]}),/unexpected_fields/)
  }
  assert.equal(hub.sync(desktop,{records:[]}).windows.length,0)
  const secret = hub.invite('temp','tablet')
  advance(16*60_000)
  assert.throws(()=>hub.join(secret),/invalid_invite/)
  const fresh = hub.invite('temp','tablet')
  const oldToken = hub.join(fresh).token
  assert.throws(()=>hub.join(fresh),/invalid_invite/)
  const renewed = hub.rotate('temp','tablet')
  assert.throws(()=>hub.sync(oldToken,{records:[]}),/unauthorized/)
  assert.equal(hub.join(renewed).device,'tablet')
  assert.throws(()=>hub.invite('me','desktop'),/already_paired/)
  hub.revoke('me','desktop')
  assert.throws(()=>hub.sync(desktop,{records:[]}),/unauthorized/)
  assert.throws(()=>hub.invite('me','desktop'),/revoked/)
  assert.throws(()=>hub.rotate('me','desktop'),/revoked/)
})

const editor = {HUB_QUOTA_FROM:'me/desktop'}
const admin = {HUB_ADMIN:'me/desktop'}
const grant = {HUB_INVITE_FROM:'me/desktop', HUB_INVITE_TO:'friend/mac,guest/bb'}
const paired = {member:'friend', device:'mac', paired:true, pendingUntil:null}
const guest = {member:'guest', device:'bb', paired:false, pendingUntil:null}
const guestPlan = {me:{cap:85, devices:{desktop:100}},guest:{cap:15,devices:{bb:100}}}
const empty = {records:[]}

test('only the explicitly granted device may invite eligible targets', t => {
  const state = setup(t)
  const {desktop, laptop, mac} = state
  for (const env of [{}, {HUB_INVITE_FROM:'me/desktop'}, {...grant,HUB_INVITE_TO:'friend/mac,invalid'}, {...grant,HUB_INVITE_TO:'me/laptop'}]) {
    state.restart(env)
    assert.equal('inviteTargets' in state.hub.sync(desktop,empty),false)
    assert.throws(()=>state.hub.issueInvite(desktop,paired), /forbidden/)
  }
  state.restart(grant)
  const {hub} = state
  for (const other of [laptop, mac]) {
    assert.equal('inviteTargets' in hub.sync(other,empty),false)
    assert.throws(()=>hub.issueInvite(other,paired), /forbidden/)
  }
  assert.deepEqual(hub.sync(desktop,empty).inviteTargets,[paired])
  assert.throws(()=>hub.issueInvite(desktop,guest), /invite_changed/)
  assert.throws(()=>hub.issueInvite(desktop,{...guest, member:'me'}), /forbidden/)
  hub.plan('guest',{...guestPlan,me:{cap:85,devices:{laptop:100}}})
  assert.throws(()=>hub.issueInvite(desktop,guest), /invite_changed/)
  hub.plan('guest',guestPlan)
  assert.deepEqual(hub.sync(desktop,empty).inviteTargets,[paired,guest])
  const initial = hub.issueInvite(desktop,guest)
  assert.equal(initial.expiresAt,start+15*60_000)
  assert.deepEqual(Object.keys(initial).sort(),['code','expiresAt'])
  assert.throws(()=>hub.issueInvite(desktop,guest), /invite_changed/)
  const latest = hub.sync(desktop,empty)
  assert.equal(JSON.stringify(latest).includes(initial.code),false)
  assert.equal(JSON.stringify(hub.status()).includes(initial.code),false)
  const pending = {...guest,pendingUntil:initial.expiresAt}
  assert.deepEqual(latest.inviteTargets,[paired,pending])
  const replacement = hub.issueInvite(desktop,pending)
  assert.throws(()=>hub.issueInvite(desktop,pending), /invite_changed/)
  assert.throws(()=>hub.join(initial.code), /invalid_invite/)
  assert.equal(hub.join(replacement.code).device,'bb')
  assert.throws(()=>hub.join(replacement.code), /invalid_invite/)
  assert.throws(()=>hub.issueInvite(desktop,guest), /invite_changed/)
  hub.revoke('guest','bb')
  assert.deepEqual(hub.sync(desktop,empty).inviteTargets,[paired])
  assert.throws(()=>hub.issueInvite(desktop,{...guest,paired:true}), /invite_changed/)
})

test('re-invitation swaps keys once, only at redemption, preserving active counters', t => {
  const state = setup(t,grant)
  const {desktop,mac} = state
  const counters = state.hub.sync(mac,{records:[record(30,300)]})
  assert.throws(()=>state.hub.issueInvite(desktop,{...paired,paired:false}), /invite_changed/)
  const first = state.hub.issueInvite(desktop,paired)
  assert.deepEqual(state.hub.sync(mac,empty).windows,counters.windows)
  state.advance(15*60_000)
  assert.throws(()=>state.hub.join(first.code), /invalid_invite/)
  assert.deepEqual(state.hub.sync(mac,empty).windows,counters.windows)
  const replacement = state.hub.issueInvite(desktop,paired)
  state.restart()
  const {hub} = state
  assert.deepEqual(hub.sync(mac,empty).windows,counters.windows)
  const joined = hub.join(replacement.code)
  assert.equal(joined.member,'friend')
  assert.throws(()=>hub.sync(mac,empty), /unauthorized/)
  assert.throws(()=>hub.join(replacement.code), /invalid_invite/)
  assert.deepEqual(hub.sync(joined.token,empty).windows,counters.windows)
  assert.deepEqual(hub.sync(desktop,empty).inviteTargets,[paired])
})

test('rotation, revocation, and changes in operator policy block pending re-invites', t => {
  const state = setup(t,grant)
  const {desktop,mac} = state
  const {code} = state.hub.issueInvite(desktop,paired)
  state.restart({})
  assert.throws(()=>state.hub.join(code), /invalid_invite/)
  state.restart({...grant, HUB_INVITE_TO:'guest/bb'})
  assert.throws(()=>state.hub.join(code), /invalid_invite/)
  state.restart()
  const {hub} = state
  hub.plan('codex',guestPlan)
  assert.throws(()=>hub.join(code), /invalid_invite/)
  assert.equal(hub.sync(mac,empty).member,'friend')
  hub.plan('codex',config)
  const rekey = hub.rotate('me','desktop')
  const owner = hub.join(rekey).token
  assert.throws(()=>hub.join(code), /invalid_invite/)
  assert.throws(()=>hub.issueInvite(desktop,paired), /unauthorized/)
  const delayed = hub.issueInvite(owner,hub.sync(owner,empty).inviteTargets[0])
  const cli = hub.rotate('friend','mac')
  assert.throws(()=>hub.join(delayed.code), /invalid_invite/)
  assert.deepEqual(hub.sync(owner,empty).inviteTargets,[])
  assert.throws(()=>hub.issueInvite(owner,{...paired,paired:false}), /invite_changed/)
  assert.equal(hub.join(cli).device,'mac')
  const cancelled = hub.issueInvite(owner,paired)
  hub.revoke('friend','mac')
  assert.throws(()=>hub.join(cancelled.code), /invalid_invite/)
  assert.deepEqual(hub.sync(owner,empty).inviteTargets,[])
})

test('only the quota device edits member quotas; invitations never imply it', t => {
  const inviter = setup(t,grant)
  assert.equal('quotas' in inviter.hub.sync(inviter.desktop,empty),false)
  assert.throws(() => inviter.hub.setQuota(inviter.desktop,{pool:'codex',caps:{me:60,friend:40}}),/forbidden/)
  for (const value of ['me','me/desktop/x','me/','bad name/x']) {
    const invalid = setup(t,{HUB_QUOTA_FROM:value,HUB_ADMIN:value})
    assert.equal('quotas' in invalid.hub.sync(invalid.desktop,empty),false)
  }
  const state = setup(t,editor)
  const {desktop, laptop, mac} = state
  const caps = (me,friend) => ({pool:'codex', caps:{me,friend}})
  assert.deepEqual(state.hub.sync(desktop,empty).quotas,[caps(50,50),{pool:'gemini',caps:{me:100}}])
  for (const token of [laptop,mac]) {
    assert.equal('quotas' in state.hub.sync(token,empty),false)
    assert.throws(() => state.hub.setQuota(token,caps(60,40)),/forbidden/)
  }
  assert.throws(() => state.hub.setQuota('x'.repeat(43),caps(60,40)),/unauthorized/)
  for (const bad of [caps(90,20),caps(-1,20),caps('60',40),{pool:'codex',caps:{me:60}},
    {pool:'codex',caps:{me:60,friend:20,guest:20}},{...caps(60,40),devices:{}},{pool:'missing',caps:{me:1}}]) {
    assert.throws(() => state.hub.setQuota(desktop,bad))
  }
  assert.deepEqual(state.hub.sync(desktop,empty).quotas[0],caps(50,50))
  assert.deepEqual(state.hub.setQuota(desktop,caps(60,40)),caps(60,40))
  assert.deepEqual(state.hub.sync(desktop,empty).quotas[0],caps(60,40))
  const next = state.hub.sync(desktop,{records:[record(1)]})
  assert.equal(find(next).members.find(m=>m.member==='me').cap,60)
  assert.equal(find(next).allowance,48) // 80% of my 60
  state.restart({})
  assert.throws(() => state.hub.setQuota(desktop,caps(50,50)),/forbidden/)
})

test('a quota edit reaches an open window only when it is safe', t => {
  const state = setup(t,editor)
  const {hub, desktop, mac} = state
  const pool = name => ({...week,pool:name})
  const cap = (token,name,member,used) =>
    find(hub.sync(token,{records:used === undefined ? [] : [record(used,100,1,pool(name))]}),pool(name)).members.find(m=>m.member===member).cap
  const open = (name,mine,theirs) => {
    hub.plan(name,{me:{cap:50,devices:{desktop:100}},friend:{cap:50,devices:{mac:100}}})
    hub.sync(desktop,{records:[record(mine,100,1,pool(name))]})
    if (theirs !== undefined) hub.sync(mac,{records:[record(theirs,100,1,pool(name))]})
  }
  const edit = name => hub.setQuota(desktop,{pool:name,caps:{me:85,friend:15}})
  // Two devices share my quota here, so the current reset keeps its grants.
  hub.sync(desktop,{records:[record(10)]})
  hub.sync(mac,{records:[record(5)]})
  hub.setQuota(desktop,{pool:'codex',caps:{me:70,friend:30}})
  assert.equal(cap(desktop,'codex','me',10),50)

  open('safe',10,5)
  edit('safe')
  const mine = hub.sync(desktop,{records:[record(10,100,1,pool('safe'))]})
  assert.equal(find(mine,pool('safe')).allowance,85)
  const theirs = hub.sync(mac,{records:[record(5,100,1,pool('safe'))]})
  assert.equal(find(theirs,pool('safe')).allowance,15)
  assert.equal(find(theirs,pool('safe')).members.find(m=>m.member==='me').used,10)

  open('spent',10,40) // 85 + 40 already spent would exceed the plan
  edit('spent')
  assert.equal(cap(desktop,'spent','me',10),50)
  open('unknown',10,null)
  edit('unknown')
  assert.equal(cap(desktop,'unknown','me',10),50)
  open('silent',10) // connected, but no report in this period
  edit('silent')
  assert.equal(cap(desktop,'silent','me',10),50)
  open('offline',10,5)
  state.advance(120_001)
  hub.sync(desktop,{records:[record(11,110,2,pool('offline'))]})
  edit('offline')
  assert.equal(cap(desktop,'offline','me',11),50)
  // A seat nobody has ever connected holds no allowance.
  hub.plan('empty',{me:{cap:50,devices:{desktop:100}},later:{cap:50,devices:{pc:100}}})
  hub.sync(desktop,{records:[record(10,100,1,pool('empty'))]})
  hub.setQuota(desktop,{pool:'empty',caps:{me:85,later:15}})
  assert.equal(cap(desktop,'empty','me',10),85)
})

test('the administrator adds named people, invites and removes them', t => {
  const state = setup(t,admin)
  const {desktop, laptop, mac} = state
  const add = (name,cap,pools = ['codex']) => state.hub.addMember(desktop,{name,cap,pools})
  const caps = () => state.hub.sync(desktop,empty).quotas.find(q=>q.pool==='codex').caps
  for (const token of [laptop,mac]) {
    assert.throws(()=>state.hub.addMember(token,{name:'Eve',cap:5,pools:['codex']}),/forbidden/)
    assert.throws(()=>state.hub.removeMember(token,{member:'me'}),/forbidden/)
  }
  for (const bad of [['',5],[' x',5],['a\nb',5],['a\u202eb',5],['x'.repeat(41),5],['Eve',0.001],['Eve','5'],['Eve',NaN],['Eve',50],['Eve',-5],
    ['Eve',5,[]],['Eve',5,['codex','codex']],['Eve',5,['missing']],['friend',5]]) assert.throws(()=>add(...bad),JSON.stringify(bad))
  assert.throws(()=>state.hub.addMember(desktop,{name:'Eve',cap:5,pools:['codex'],member:'me'}))
  // Editing quotas alone never lets a device manage people.
  state.restart(editor)
  assert.equal('admin' in state.hub.sync(desktop,empty),false)
  assert.equal('inviteTargets' in state.hub.sync(desktop,empty),false)
  assert.throws(()=>add('Eve',5),/forbidden/)
  assert.throws(()=>state.hub.removeMember(desktop,{member:'friend'}),/forbidden/)
  state.restart(admin)
  assert.equal(state.hub.sync(desktop,empty).admin,true)
  assert.equal('admin' in state.hub.sync(laptop,empty),false)
  assert.deepEqual(caps(),{me:50,friend:50})
  // The free share goes first, then only my own quota.
  state.hub.setQuota(desktop,{pool:'codex',caps:{me:50,friend:40}})
  assert.deepEqual(add('Аня',15),{member:'person',device:'bb'})
  assert.deepEqual(caps(),{me:45,friend:40,person:15})
  assert.throws(()=>add('аня',5),/name_taken/)
  assert.equal(add('Zoë K.',5).member,'zoe-k')
  assert.equal(add('Боря',5).member,'person-2')
  assert.deepEqual(caps(),{me:35,friend:40,person:15,'zoe-k':5,'person-2':5})
  const mine = state.hub.sync(desktop,empty)
  assert.deepEqual(mine.names,{person:'Аня','zoe-k':'Zoë K.','person-2':'Боря'})
  assert.deepEqual(mine.inviteTargets.map(x=>x.member+'/'+x.device).sort(),['friend/mac','person-2/bb','person/bb','zoe-k/bb'])
  // Names reach only people who already see the member.
  assert.deepEqual(state.hub.sync(mac,empty).names,mine.names)
  const target = mine.inviteTargets.find(x=>x.member==='person')
  const {code} = state.hub.issueInvite(desktop,target)
  assert.throws(()=>state.hub.issueInvite(laptop,target),/forbidden/)
  state.restart(admin)
  const joined = state.hub.join(code)
  assert.deepEqual([joined.member,joined.device],['person','bb'])
  const late = state.hub.issueInvite(desktop,state.hub.sync(desktop,empty).inviteTargets.find(x=>x.member==='zoe-k'))
  state.restart({})
  assert.throws(()=>state.hub.join(late.code),/invalid_invite/)
  state.restart(admin)
  // Removing cuts access at once and never recycles the ID.
  assert.throws(()=>state.hub.removeMember(desktop,{member:'me'}),/forbidden/)
  assert.throws(()=>state.hub.removeMember(desktop,{member:'nobody'}),/forbidden/)
  assert.deepEqual(state.hub.removeMember(desktop,{member:'person'}),{member:'person'})
  assert.throws(()=>state.hub.sync(joined.token,empty),/unauthorized/)
  state.hub.removeMember(desktop,{member:'zoe-k'})
  assert.throws(()=>state.hub.join(late.code),/invalid_invite/)
  assert.deepEqual(caps(),{me:35,friend:40,'person-2':5})
  assert.equal(add('Аня',5).member,'person-3')
  assert.deepEqual(caps(),{me:35,friend:40,'person-2':5,'person-3':5})
})

test('a new person enters an open window only out of what I have not spent', t => {
  const state = setup(t,admin)
  const {hub, desktop, mac} = state
  const pool = name => ({...week,pool:name})
  const open = (name,mine,theirs) => {
    hub.plan(name,{me:{cap:80,devices:{desktop:100}},friend:{cap:20,devices:{mac:100}}})
    hub.sync(desktop,{records:[record(mine,100,1,pool(name))]})
    if (theirs !== undefined) hub.sync(mac,{records:[record(theirs,100,1,pool(name))]})
  }
  const roster = (name,used,seq = 2) => Object.fromEntries(
    find(hub.sync(desktop,{records:[record(used,100+seq,seq,pool(name))]}),pool(name)).members.map(m=>[m.member,m.cap]))
  // Someone else being away does not hold it up, because their quota stays.
  open('away',10)
  const first = hub.addMember(desktop,{name:'New',cap:30,pools:['away']})
  assert.deepEqual(roster('away',11),{me:50,friend:20,[first.member]:30})
  const token = hub.join(hub.issueInvite(desktop,hub.sync(desktop,empty).inviteTargets.find(x=>x.member===first.member)).code).token
  const theirs = find(hub.sync(token,{records:[record(7,70,1,pool('away'))]}),pool('away'))
  assert.equal(theirs.allowance,30)
  assert.equal(theirs.members.find(m=>m.member===first.member).used,7)
  assert.deepEqual(hub.sync(token,empty).names,{[first.member]:'New'})
  // A third person joins the same open window.
  hub.addMember(desktop,{name:'Third',cap:10,pools:['away']})
  assert.deepEqual(roster('away',12,3),{me:40,friend:20,[first.member]:30,third:10})

  open('spent',60,5)
  hub.addMember(desktop,{name:'Late',cap:30,pools:['spent']})
  assert.deepEqual(roster('spent',61),{me:80,friend:20})
  open('unknown',null,5)
  hub.addMember(desktop,{name:'Later',cap:30,pools:['unknown']})
  assert.deepEqual(roster('unknown',null),{me:80,friend:20})
  open('old',10,5)
  state.advance(120_001)
  hub.addMember(desktop,{name:'Latest',cap:30,pools:['old']})
  assert.deepEqual(roster('old',11),{me:80,friend:20})
})

test('admission can only lower the cap for windows accepted in the latest admin sync', t => {
  const {hub, desktop, advance} = setup(t, admin)
  const moved = {...other, end: other.end + 60_000}
  const upload = (period, seq, meter, at) => hub.sync(desktop, {
    records: [record(0, 0, seq, period)],
    reports: [{...period, tokens: 0, points: 0, scale: '0123456789abcdef', meter, at, partial: false}],
  })
  advance(150_000)
  upload(other, 1, 0, start)
  advance(40_000)
  const reply = upload(moved, 2, 0, start + 190_000)
  assert.equal(find(reply, other), undefined)
  assert.equal(find(reply, moved).members[0].used, 0)
  const usage = period => hub.usage([period.pool, period.window, period.end], hub.now()).members
  assert.equal(hub.spent([other.pool, other.window, other.end], 'me'), 0)
  hub.addMember(desktop, {name:'New', cap:98, pools:[other.pool]})
  assert.deepEqual(usage(other).map(m => m.cap), [100])
  assert.deepEqual(usage(moved).map(m => m.cap), [2,98])
})

test('a rejected upload or restart cannot reuse an earlier admission receipt', t => {
  const state = setup(t, admin)
  const {desktop} = state
  const old = {...other, pool:'older'}
  const fresh = {...other, pool:'fresh'}
  for (const window of [old, fresh]) state.hub.plan(window.pool, {me:{cap:100,devices:{desktop:100}}})
  const members = period => state.hub.usage([period.pool, period.window, period.end], state.hub.now()).members
  const send = (period, seq) => record(0, 0, seq, period)
  state.hub.sync(desktop, {records:[send(old, 3), send(fresh, 1)]})
  // Same clock tick. A receipt for fresh does not cover the rejected row.
  const result = state.hub.sync(desktop, {records:[send(old, 2), send(fresh, 2)]})
  assert.equal(result.receipt.outdated, 1)
  state.hub.addMember(desktop, {name:'First', cap:10, pools:[old.pool]})
  assert.deepEqual(members(old).map(m => m.cap), [100])
  state.restart()
  state.hub.addMember(desktop, {name:'Second', cap:10, pools:[fresh.pool]})
  assert.deepEqual(members(fresh).map(m => m.cap), [100])
  state.hub.sync(desktop, {records:[send(other, 1)]})
  state.hub.addMember(desktop, {name:'Third', cap:10, pools:[other.pool]})
  assert.deepEqual(members(other).map(m => m.cap), [90,10])
})

test('an unknown reading without tokens stays unknown next to known ones', t => {
  const {hub, desktop, laptop} = setup(t)
  hub.sync(desktop,{records:[record(10)]})
  const result = hub.sync(laptop,{records:[record(null,0)]})
  assert.equal(find(result).members.find(m=>m.member==='me').used,null)
})

test('HTTPS: join, sync, revocation and scoped owner invites only', async t => {
  const {hub, dir, desktop, laptop} = setup(t,{...grant,...admin})
  const cert = join(dir,'test.crt')
  const key = join(dir,'test.key')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'})
  const ca = readFileSync(cert)
  const listener = createHubServer(hub).listeners('request')[0]
  const server = httpsServer({key:readFileSync(key),cert:ca},listener)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  function post(path, body, token = '') {
    return new Promise((resolve,reject)=>{
      const req = request({host:'127.0.0.1',port:server.address().port,path,method:'POST',ca,agent:false,
        headers:{'content-type':'application/json',authorization:'Bearer '+token}},res=>{
          let data = ''
          res.on('data',chunk=>{data+=chunk})
          res.on('end',()=>resolve([res.statusCode,JSON.parse(data)]))
        })
      req.on('error',reject)
      req.end(JSON.stringify(body))
    })
  }
  assert.equal((await post('/v1/invite',paired))[0],401)
  assert.equal((await post('/v1/invite',paired,'0'.repeat(43)))[0],401)
  assert.equal((await post('/v1/invite',paired,laptop))[0],403)
  assert.equal((await post('/v1/invite',{...paired,member:'me'},desktop))[0],403)
  for (const invalid of [null,{}, {...paired,from:'me'}, {...paired,paired:1}, {...paired,pendingUntil:'1'}]) {
    assert.equal((await post('/v1/invite',invalid,desktop))[0],400)
  }
  const [ok,issued] = await post('/v1/invite',paired,desktop)
  assert.equal(ok,200)
  assert.deepEqual(Object.keys(issued).sort(),['code','expiresAt'])
  assert.equal(issued.code.length,43)
  assert.deepEqual(await post('/v1/invite',paired,desktop),[409,{error:'invite_changed'}])
  assert.equal((await post('/v1/join',{invite:issued.code}))[0],200)
  assert.equal((await post('/v1/join',{invite:issued.code}))[0],401)
  const quota = {pool:'codex',caps:{me:60,friend:40}}
  assert.equal((await post('/v1/quota',quota))[0],401)
  assert.equal((await post('/v1/quota',quota,laptop))[0],403)
  assert.equal((await post('/v1/quota',{...quota,caps:{me:60,friend:41}},desktop))[0],400)
  assert.deepEqual(await post('/v1/quota',quota,desktop),[200,quota])
  const person = {name:'Ann',cap:10,pools:['codex']}
  assert.equal((await post('/v1/member',person))[0],401)
  assert.equal((await post('/v1/member',person,laptop))[0],403)
  assert.deepEqual(await post('/v1/member',person,desktop),[200,{member:'ann',device:'bb'}])
  assert.deepEqual(await post('/v1/member',person,desktop),[409,{error:'name_taken'}])
  assert.equal((await post('/v1/member/remove',{member:'ann'},laptop))[0],403)
  assert.deepEqual(await post('/v1/member/remove',{member:'ann'},desktop),[200,{member:'ann'}])
  // A clicked invitation opens a static page that never sees the code.
  const page = await new Promise((resolve,reject)=>{
    request({host:'127.0.0.1',port:server.address().port,path:'/',ca,agent:false},res=>{
      let html = ''
      res.on('data',chunk=>{html+=chunk})
      res.on('end',()=>resolve({status:res.statusCode,html,headers:res.headers}))
    }).on('error',reject).end()
  })
  assert.equal(page.status,200)
  assert.match(page.headers['content-security-policy'],/default-src 'none'/)
  assert.equal(page.headers['referrer-policy'],'no-referrer')
  assert.match(page.html,/Copy invite link/)
  assert.match(page.headers['content-security-policy'],/script-src 'sha256-/)
  assert.doesNotMatch(page.html,/fetch[(]|<script src|XMLHttpRequest|sendBeacon/)
  const invite = hub.invite('test','new')
  const [status, joined] = await post('/v1/join',{invite})
  assert.equal(status,200)
  assert.deepEqual(Object.keys(joined).sort(),['device','invited','member','token','weightedV1'])
  assert.equal((await post('/v1/join',{invite}))[0],401)
  assert.equal((await post('/v1/plan',config,joined.token))[0],404)
  assert.equal((await post('/v1/sync',{records:[]}))[0],401)
  assert.equal((await post('/v1/sync',{records:[],member:'friend'},joined.token))[0],400)
  assert.deepEqual(await post('/v1/sync',{records:[]},joined.token),[200,{member:'test',device:'new',windows:[],catalogV1:true,matchV1:true,activityV1:true,contacts:[],weightedV1:true,roster:[],receipt:{accepted:0,expired:0,excluded:0,outdated:0}}])
  hub.revoke('test','new')
  assert.equal((await post('/v1/sync',{records:[]},joined.token))[0],401)
})

test('an empty heartbeat is visible only within the shared plan and is distinct from a report', t => {
  const state = setup(t)
  const {hub, desktop, mac} = state
  hub.plan('private', {hidden:{cap:50,devices:{hidden:100}},me:{cap:50,devices:{desktop:100}}})
  hub.sync(desktop, {records:[record(7)]})
  state.advance(12345)
  const result = hub.sync(mac,empty)
  assert.deepEqual(result.roster,[{pool:'codex',members:[
    {member:'me',cap:50,lastSeen:start},{member:'friend',cap:50,lastSeen:start+12345,issue:'unspecified'}
  ]}])
  assert.equal(JSON.stringify(result).includes('hidden'), false)
  assert.equal(JSON.stringify(result).includes('desktop'), false)
  assert.equal(find(result).members.find(m=>m.member==='friend').lastSeen,null)
  assert.equal(hub.status().sync.find(x=>x.member==='friend').submitted,0)
  const reply = hub.sync(mac,{records:[record(5),record(2,1,1,other),record(3,1,1,{...week,end:start})]})
  assert.deepEqual(reply.rejected,[1])
  assert.deepEqual(reply.receipt,{accepted:1,expired:1,excluded:1,outdated:0})
  hub.revoke('friend','mac')
  assert.equal(hub.sync(desktop,empty).roster[0].members.find(x=>x.member==='friend').lastSeen,null)
})

test('report validation, incompatible scales, partial coverage and legacy replacement', t => {
  const {hub, desktop, mac} = setup(t)
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const body = (seq, options={}) => ({
    records:[record(15,100,seq)],
    reports:[{...week, tokens:100, points:7.5, meter:15, at:start, scale:'a'.repeat(16), partial:false,...options}]
  })
  const sync = (token, payload) => find(hub.sync(token,payload))
  assert.throws(()=>hub.sync(mac,{records:[],empty:'private string'}),/invalid_reason/)
  assert.throws(()=>sync(mac,body(1,{points:-1})),/invalid_report/)
  assert.throws(()=>sync(mac,body(1,{window:'another'})),/invalid_report/)
  assert.equal(sync(mac,body(1)).split,'waiting')
  assert.equal(sync(desktop,body(1,{scale:'b'.repeat(16)})).split,'incompatible')
  assert.equal(sync(desktop,body(2,{tokens:101})).split,'waiting')
  const result = sync(desktop,body(3,{partial:true}))
  assert.equal(result.split,'partial')
  assert.deepEqual(result.members.map(m=>m.used),[7.5,7.5])
  assert.equal(sync(mac,{records:[record(14,100,2)]}).split,'waiting')
  assert.equal(sync(mac,body(3)).split,'partial')
  assert.equal(sync(mac,{records:[],empty:'share-off'}).split,'waiting')
  assert.equal(hub.status().sync.find(s=>s.member==='friend').reason,'share-off')
})

test('unpaired seats and revoked historical usage are distinct from missing active reports', t => {
  const state = setup(t)
  const {hub,desktop,mac}=state
  hub.plan('codex',{me:{cap:70,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}},extra:{cap:15,devices:{unpaired:100}}})
  const send = (token,seq,at,points) => find(hub.sync(token,{records:[record(15,100,seq)],
    reports:[{...week,tokens:100,points,meter:15,at,scale:'a'.repeat(16),partial:false}]}))
  assert.equal(send(desktop,1,start,9).split,'waiting')
  assert.equal(send(mac,1,start,6).split,'weighted')
  hub.revoke('friend','mac')
  state.advance(190000)
  const result=send(desktop,2,start+190000,9)
  assert.equal(result.split,'partial')
  assert.deepEqual(result.members.map(m=>m.used),[null,null,9])
})

test('grant checks use the confirmed split and avoid increases on uncertain readings', t => {
  const {hub,desktop,mac}=setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const send = (token,seq,meter,points)=>find(hub.sync(token,{records:[record(15,100,seq)],
    reports:[{...week,tokens:100,points,meter,at:start,scale:'a'.repeat(16),partial:false}]}))
  send(desktop,1,15,9)
  const partial=send(mac,1,16,6)
  assert.equal(partial.split,'partial')
  assert.deepEqual(partial.members.map(m=>m.used),[6,9])
  const key=[week.pool,week.window,week.end]
  assert.equal(hub.spent(key,'me'),null)
  assert.throws(()=>hub.rebalance(week,'me'),/sync_all_devices/)
  send(mac,2,15,6)
  assert.equal(hub.spent(key,'me'),9)
  assert.equal(hub.spent(key,'friend'),6)
  assert.equal(hub.balances(key,'friend',hub.state(key,'friend')).mac,6)
  hub.setQuota(desktop,{pool:'codex',caps:{me:90,friend:10}})
  assert.equal(hub.state(key,'friend').cap,10)
  const mixed = find(hub.sync(mac,{records:[record(10,100,3)]}))
  assert.equal(mixed.split,'waiting')
  assert.equal(mixed.members[0].independent,10)
  assert.equal(hub.spent(key,'me'),null)
})

test('owner publishes only selected subscriptions and withdrawal hides even live allocations', t => {
  const {hub,desktop,mac} = setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('private',config)
  hub.sync(desktop,{records:[record(13),record(9,20,1,{...week,pool:'private'})]})
  const selected = {pool:'codex',provider:'codex'}
  hub.sync(desktop,{records:[],catalog:[selected]})
  const guest = hub.sync(mac,empty)
  assert.deepEqual(guest.roster.map(r=>r.pool),['codex'])
  assert.equal(guest.roster[0].email,undefined)
  assert.equal(guest.windows.length,1)
  assert.ok(!JSON.stringify(guest).includes('private'))
  hub.sync(desktop,{records:[],catalog:[{...selected,email:'owner@example.org'}]})
  assert.equal(hub.sync(mac,{records:[],catalog:[]}).roster[0].email,'owner@example.org')
  hub.sync(desktop,{records:[],catalog:[]})
  const hidden = hub.sync(mac,{records:[record(10)],catalog:[selected]})
  assert.deepEqual(hidden.roster,[])
  assert.deepEqual(hidden.windows,[])
  assert.equal(hidden.receipt.excluded,1)
  assert.ok(!JSON.stringify(hidden).includes('owner@example.org'))
})

test('reverse link is one-time, private, recipient-bound and independent of the device invite', t => {
  const {hub,desktop,mac,advance} = setup(t,{HUB_ADMIN:'me/desktop'})
  const publish = pool=>hub.sync(mac,{records:[],catalog:[{pool,provider:'codex',email:'friend@example.org'}]})
  assert.throws(()=>hub.offer(mac,{pool:null,member:'stranger'}))
  const link = hub.offer(mac,{pool:null,member:'me'})
  const {pool,code} = link
  assert.throws(()=>hub.accept(desktop,{code}))
  publish(pool)
  assert.equal(hub.sync(mac,{records:[record(5,200,1,{...week,pool})]}).receipt.excluded,1)
  assert.ok(!JSON.stringify(hub.sync(desktop,empty)).includes(pool))
  assert.throws(()=>hub.accept(mac,{code}))
  assert.deepEqual(hub.accept(desktop,{code}),{pool})
  assert.throws(()=>hub.accept(desktop,{code}))
  assert.throws(()=>hub.offer(mac,{pool,member:'me'}))
  const member=hub.sync(desktop,{records:[record(5,200,1,{...week,pool})]})
  assert.equal(member.roster.find(r=>r.pool===pool).email,'friend@example.org')
  assert.equal(member.quotas.some(q=>q.pool===pool),false)
  assert.equal(member.windows.find(w=>w.pool===pool).members.length,2)
  hub.sync(mac,{records:[],catalog:[]})
  assert.ok(!JSON.stringify(hub.sync(desktop,empty)).includes(pool))
  const next=hub.offer(mac,{pool:null,member:'me'})
  publish(next.pool)
  advance(900001)
  assert.throws(()=>hub.accept(desktop,{code:next.code}))
})

test('a view-only guest sees the reported plan, with no false full share for a clipped estimate', t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  for(const [seq,points] of [[1,4],[2,20]]) {
    hub.sync(desktop,{records:[record(Math.min(7,points),100,seq)],reports:[
      {...week,tokens:100,points,scale:'0000000000000000',meter:7,at:start,partial:false}
    ]})
    const w=find(hub.sync(mac,empty))
    assert.equal(w.meter,7)
    assert.deepEqual(w.preview,seq===1?{member:'me',used:4}:undefined)
    assert.equal(w.members.find(m=>m.member==='friend').used,null)
  }
  advance(130000)
  assert.equal(find(hub.sync(mac,empty)).meter,undefined)
})

test('published Codex reconciles two legacy resets 8 seconds apart without adding counters twice', t=>{
  const {hub,desktop,mac}=setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const late={...week,end:week.end+8000}
  const packet=(key,points)=>({records:[record(Math.min(9,points),points*100,1,key)],
    reports:[{...key,tokens:points*100,points,scale:'0000000000000000',meter:9,at:start,partial:false}]})
  hub.sync(desktop,packet(week,7.5))
  assert.equal(hub.sync(mac,packet(late,1.5)).windows.length,2)
  const owner={...packet(week,7.5),catalog:[{pool:'codex',provider:'codex'}]}
  hub.sync(desktop,owner)
  for(let i=0;i<2;i++){
    const peer=hub.sync(mac,packet(late,1.5))
    const mine=hub.sync(desktop,owner)
    assert.equal(peer.windows.length,1)
    assert.equal(mine.windows.length,1)
    assert.deepEqual(find(peer,late).members,find(mine).members)
    assert.deepEqual(find(mine).members.map(m=>[m.tokens,m.used]),[[150,1.5],[750,7.5]])
  }
  assert.equal(hub.publishedReset('codex','7d',week.end+10000,start),undefined)
})


test('independent estimates leave unmeasured usage unattributed and never normalize conflicts', t => {
  const {hub,desktop,mac}=setup(t)
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const send = (token,seq,points,partial=false) => find(hub.sync(token,{
    records:[record(Math.min(9,points),100,seq)],
    reports:[{...week,tokens:100,points,meter:9,at:start,scale:'a'.repeat(16),partial}]
  }))
  send(desktop,1,9.9428961875)
  const conflict = send(mac,1,1.282178375)
  assert.equal(conflict.split,'waiting')
  assert.deepEqual(conflict.members.map(m=>m.used),[null,null])
  assert.equal(conflict.members[0].independent,1.282178375)
  assert.equal(hub.spent([week.pool,week.window,week.end],'me'),null)
  const result = send(desktop,2,3.6815520625,true)
  assert.equal(result.split,'partial')
  assert.deepEqual(result.members.map(m=>m.used),[1.282178375,3.6815520625])
  assert.ok(Math.abs(9-result.members.reduce((s,m)=>s+m.used,0)-4.0362695625)<1e-9)
  assert.deepEqual(send(mac,2,2).members.map(m=>m.used),[2,3.6815520625])
  assert.equal(send(mac,3,6).split,'waiting')
})

test('legacy weight reports of 30 and 20 cannot allocate a 15 percent meter', t => {
  const {hub,desktop,mac}=setup(t)
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const send = (token,points) => find(hub.sync(token,{records:[record(15)],
    reports:[{...week,tokens:100,points,meter:15,at:start,scale:'a'.repeat(16),partial:false}]}))
  send(desktop,30)
  const result = send(mac,20)
  assert.equal(result.split,'waiting')
  assert.deepEqual(result.members.map(m=>m.used),[null,null])
})

test('conflicting estimates require compatible times to appear with partial coverage', t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:80,devices:{desktop:100}},friend:{cap:20,devices:{mac:100}}})
  const send = (token,points,at,partial,seq=1) => find(hub.sync(token,{records:[record(points,100,seq)],
    reports:[{...week,tokens:100,points,meter:42,at,scale:'a'.repeat(16),partial}]}))
  advance(150_000)
  send(desktop,30,start,true)
  const skewed = send(mac,20,start+150_000,false)
  assert.equal(skewed.split,'waiting')
  assert.deepEqual(skewed.members.map(m=>[m.used,m.independent]),[[null,undefined],[null,undefined]])
  const aligned = send(desktop,30,start+150_000,true,2)
  assert.equal(aligned.split,'waiting')
  assert.deepEqual(aligned.members.map(m=>[m.used,m.independent,m.partialEstimate]),
    [[null,20,undefined],[null,30,true]])
  assert.equal(hub.spent([week.pool,week.window,week.end],'me'),null)
})

test('snapshot estimates gaps using only fresh matching publisher models, never for grants', t => {
  const {hub, desktop, mac, advance} = setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const body = (rows, points, meter=37) => ({
    records:rows, reports:[{...week, tokens:rows.reduce((n,r)=>n+r.tokens,0), points,
      meter, at:start, scale:'a'.repeat(16), partial:true}]
  })
  const owner = {...body([record(26,800), record(1,50,1,week,'m2')],27),
    catalog:[{pool:'codex',provider:'codex'}]}
  hub.sync(desktop,owner)
  const guest = body([record(null,200),record(null,10,1,week,'m2')],null)
  const read = payload => find(hub.sync(mac,payload))
  const row = read(guest)
  assert.equal(row.split,'waiting')
  assert.equal(row.allowance,15)
  assert.equal(row.members[0].independent,6.7)
  assert.equal(row.members[0].projected,true)
  assert.equal(row.members[1].independent,27)
  assert.deepEqual(row.members.map(m=>m.used),[null,null])
  assert.equal(hub.usage(['codex','7d',week.end],start).members[0].independent,undefined)
  assert.throws(()=>hub.rebalance(week,'friend'),/known_usage/)
  assert.equal(read(body(guest.records,null,34)).members[0].projected,undefined)
  assert.equal(read(guest).members[0].independent,6.7)
  assert.equal(read({records:[],empty:'share-off'}).members[0].projected,undefined)
  assert.equal(read(guest).members[0].projected,true)
  advance(120001)
  assert.equal(read(guest).members[0].projected,undefined)
  hub.sync(desktop,owner)
  const subset = read(body([...guest.records,record(null,1,1,week,'other')],null)).members[0]
  assert.equal(subset.projected,true)
  assert.equal(subset.partialEstimate,true)
  assert.equal(subset.independent,6.7)
  assert.equal(subset.used,null)
})

test('a missing child model keeps the matched subtotal partial on both devices without assigning the gap', t => {
  const {hub, desktop, mac, advance} = setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('codex',{me:{cap:70,devices:{desktop:100}},friend:{cap:30,devices:{mac:100}}})
  const report = { ...week, points:null, meter:25, at:start, scale:'a'.repeat(16), partial:true }
  const owner = {records:[record(null,800)],catalog:[{pool:'codex',provider:'codex'}],
    reports:[{...report,tokens:800,reference:[{model:'m1',tokens:400,points:8}]}]}
  const guest = {records:[record(null,200),record(null,900,1,week,'unknown')],
    reports:[{...report,tokens:1100}]}
  hub.sync(desktop,owner)
  const read = () => find(hub.sync(mac,guest))
  const view = read()
  assert.equal(view.split,'waiting')
  assert.deepEqual(view.members.map(m=>[m.used,m.independent,m.partialEstimate]),[[null,4,true],[null,8,true]])
  assert.equal(view.members[0].assumedAstra,undefined)
  assert.deepEqual(find(hub.sync(desktop,owner)).members,view.members)
  assert.equal(hub.spent([week.pool,week.window,week.end],'friend'),null)
  assert.throws(()=>hub.rebalance(week,'friend'),/known_usage/)
  guest.records[0] = record(null,1600,2)
  guest.reports[0].tokens = 2500
  const high = read()
  assert.deepEqual(high.members.map(m=>[m.used,m.independent,m.overMeter]),
    [[null,undefined,true],[null,8,undefined]])
  assert.equal(find(hub.sync(desktop,owner)).members[0].overMeter,true)
  advance(121000)
  assert.equal(read().members[0].independent,undefined)
  assert.equal(read().members[0].overMeter,undefined)
})

test('publisher can report verified model subtotals while both complete estimates are missing', t => {
  const {hub, desktop, mac} = setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('codex',{me:{cap:85,devices:{desktop:100}},friend:{cap:15,devices:{mac:100}}})
  const packet = tokens => ({
    records:[record(null,tokens)],
    reports:[{...week,tokens,points:null,meter:37,at:start,scale:'a'.repeat(16),partial:true}]
  })
  const owner = {...packet(800),catalog:[{pool:'codex',provider:'codex'}]}
  const report = owner.reports[0]
  report.reference = [{model:'m1',tokens:400,points:13}]
  hub.sync(desktop,owner)
  const read = () => find(hub.sync(mac,packet(200)))
  const row = read()
  assert.equal(row.members[0].independent,6.5)
  assert.equal(row.members[0].projected,true)
  assert.deepEqual(row.members.map(m=>m.used),[null,null])
  assert.throws(()=>hub.rebalance(week,'friend'),/known_usage/)
  report.reference.push({model:'m1',tokens:20,points:1})
  assert.throws(()=>hub.sync(desktop,owner),/invalid_reference/)
  hub.sync(desktop,{records:[],empty:'share-off'})
  assert.equal(read().members[0].projected,undefined)
  hub.sync(desktop,packet(800))
  assert.equal(read().members[0].projected,undefined)
})

test('mixed-version reports keep separate current estimates when the publisher cannot calibrate', t => {
  const {hub, desktop, mac, advance} = setup(t,{HUB_ADMIN:'me/desktop'})
  hub.plan('codex',{me:{cap:80,devices:{desktop:100}},friend:{cap:20,devices:{mac:100}}})
  const report = {...week, tokens:200, scale:'a'.repeat(16), meter:42, at:start, partial:false}
  // The old client sends a complete estimate with no model reference.
  const guest = {records:[record(1.25,200)], reports:[{...report, points:1.25}]}
  const owner = {
    records:[record(null,800)],
    reports:[{...report, points:null, tokens:800, partial:true,
      reference:[{model:'m1',tokens:400,points:20}]}],
    catalog:[{pool:'codex',provider:'codex'}],
  }
  hub.sync(desktop,owner)
  const read = () => find(hub.sync(mac,guest))
  const row = read()
  assert.equal(row.meter,42)
  assert.equal(row.split,'waiting')
  assert.deepEqual(row.members.map(({used,independent,partialEstimate}) =>
    [used,independent,partialEstimate]),[[null,1.25,undefined],[null,20,true]])
  assert.deepEqual(find(hub.sync(desktop,owner)).members, row.members)
  assert.deepEqual(hub.usage(['codex','7d',week.end],start).members.map(m=>m.used),[null,null])
  assert.throws(()=>hub.rebalance(week,'friend'),/known_usage/)

  // A different scale on a counters-only report cannot invalidate a
  // direct price, but its model reference must not be mixed with it.
  guest.reports[0].scale = 'b'.repeat(16)
  assert.deepEqual(read().members.map(m=>m.independent),[1.25,undefined])
  assert.deepEqual(find(hub.sync(desktop,owner)).members.map(m=>m.independent),[1.25,undefined])
  guest.reports[0].scale = report.scale
  assert.equal(read().members[0].independent,1.25)

  const complete = {...owner, records:[record(20,800,2)],
    reports:[{...report,points:20,tokens:800}]}
  const confirmed = find(hub.sync(desktop,complete))
  assert.equal(confirmed.split,'weighted')
  assert.deepEqual(confirmed.members.map(m=>[m.used,m.partialEstimate]),[[1.25,undefined],[20,undefined]])

  const missing = {...owner, records:[record(null,800,3)],
    reports:[{...report,points:null,tokens:800,partial:true}]}
  const next = find(hub.sync(desktop,missing))
  assert.deepEqual(next.members.map(m=>m.independent),[1.25,undefined])
  missing.reports[0].meter = 45
  assert.deepEqual(find(hub.sync(desktop,missing)).members.map(m=>m.independent),[undefined,undefined])
  missing.reports[0].meter = 42
  advance(120001)
  missing.reports[0].at += 120001
  assert.deepEqual(find(hub.sync(desktop,missing)).members.map(m=>m.independent),[undefined,undefined])
})

for (const label of ['unknown','auto','default','inherit','gpt-6.3-astra']) test('reverse-link preview needs a matching named model: '+label, t => {
  const {hub,desktop,mac} = setup(t,{HUB_ADMIN:'me/desktop'})
  const {pool,code} = hub.offer(mac,{pool:null,member:'me'})
  const catalog = [{pool,provider:'codex'}]
  const listing = hub.sync(mac,{records:[],catalog})
  assert.equal(listing.roster.find(r=>r.pool===pool).publishing,true)
  hub.accept(desktop,{code})
  const key = {...week,pool}
  const astra = 'gpt-6.3-astra'
  const packet = (tokens,model,reference) => ({
    records:[record(null,tokens,1,key,model)],
    reports:[{...key,tokens,points:null,meter:37,at:start,scale:'a'.repeat(16),partial:true,
      ...(reference && {reference})}]
  })
  hub.sync(mac,{...packet(800,astra,[{model:astra,tokens:400,points:12}]),catalog})
  const read = () => find(hub.sync(desktop,packet(200,label,[{model:astra,tokens:100,points:1}])),key)
  const view = read()
  const guest = view.members.find(m=>m.member==='me')
  const publisher = view.members.find(m=>m.member!=='me')
  assert.equal(publisher.independent,12)
  assert.equal(publisher.partialEstimate,true)
  assert.equal(guest.independent,label === astra ? 6 : undefined)
  assert.equal(guest.projected,label === astra ? true : undefined)
  assert.equal(guest.used,null)
  assert.equal(guest.assumedAstra,undefined)
  assert.deepEqual(guest.models,[{model:label,tokens:200}])
  assert.equal(read().members.find(m=>m.member==='me').independent,guest.independent)
  hub.sync(mac,packet(800,astra))
  assert.equal(read().members.find(m=>m.member==='me').projected,undefined)
})

test('a current self report survives a missing peer price without relaxing joint checks', t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:60,devices:{desktop:100}},friend:{cap:40,devices:{mac:100}}})
  const base = {...week,tokens:100,meter:52,at:start,scale:'a'.repeat(16),partial:false}
  const send = (token,seq,points,extra={},tokens=100) => find(hub.sync(token,{
    records:[record(points,tokens,seq)], reports:[{...base,points,...extra}]
  }))
  const check = w => {
    assert.equal(w.split,'waiting')
    assert.deepEqual(w.members.map(m=>m.used),[null,null])
    assert.equal(w.members[0].independent,3)
    assert.equal(w.members[1].independent,undefined)
    assert.equal(w.allowance,40)
    assert.equal(hub.spent([week.pool,week.window,week.end],'friend'),null)
  }
  check(send(mac,1,3))
  send(desktop,1,null,{scale:'b'.repeat(16)})
  check(send(mac,2,3))
  advance(121000)
  check(send(mac,3,3,{at:start+121000}))
  send(desktop,2,null,{at:start+121000,meter:48})
  check(send(mac,4,3,{at:start+121000}))
  assert.equal(send(mac,5,3,{at:start+121000},110).members[0].independent,undefined)
  assert.equal(send(mac,6,53,{at:start+121000,tokens:110},110).members[0].independent,undefined)
  advance(61000)
  assert.equal(send(mac,7,3,{tokens:110},110).members[0].independent,undefined)
  assert.equal(send(mac,8,3,{tokens:110,at:start+188000},110).members[0].independent,undefined)
  const partial = send(mac,9,3,{tokens:110,at:start+182000,partial:true},110)
  check(partial)
  assert.equal(partial.members[0].partialEstimate,true)
  send(desktop,3,9,{at:start+182000,scale:'b'.repeat(16)})
  const mismatch = send(mac,10,3,{tokens:110,at:start+182000},110)
  assert.equal(mismatch.split,'incompatible')
  assert.deepEqual(mismatch.members.map(m=>m.independent),[undefined,undefined])
})

test('a lower unpriced meter cannot veto the matching device’s own price', t => {
  const {hub,desktop,mac}=setup(t)
  hub.plan('codex',{me:{cap:60,devices:{desktop:100}},friend:{cap:40,devices:{mac:100}}})
  const send = (token,points,meter,seq) => find(hub.sync(token,{
    records:[record(points,100,seq)],
    reports:[{...week,tokens:100,points,meter,at:start,scale:'a'.repeat(16),partial:false}]
  }))
  for (const [a,b,seq] of [[desktop,mac,1],[mac,desktop,2]]) {
    send(a,null,51,seq)
    const w=send(b,52,52,seq)
    assert.equal(w.split,'waiting')
    assert.equal(w.members.find(m=>m.member===(b===mac?'friend':'me')).independent,52)
    assert.deepEqual(w.members.map(m=>m.used),[null,null])
    assert.deepEqual(send(a,null,51,seq).members.map(m=>m.independent),[undefined,undefined])
  }
})

test('a revoked report cannot supply the meter, legacy preview or comparison anchor', t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:60,devices:{desktop:100}},friend:{cap:40,devices:{mac:100}}})
  const send = (token,points,meter) => find(hub.sync(token,{
    records:[record(points)],
    reports:[{...week,tokens:100,points,meter,at:start,scale:'a'.repeat(16),partial:false}]
  }))
  send(desktop,3,40)
  hub.revoke('me','desktop')
  const guest=find(hub.sync(mac,empty))
  assert.equal(guest.meter,undefined)
  assert.equal(guest.preview,undefined)
  advance(1000)
  assert.equal(send(mac,2,50).meter,50)
})

test('a third missing price or an over-meter price cannot veto valid personal estimates', t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:40,devices:{desktop:100}},friend:{cap:30,devices:{mac:100}},
    visitor:{cap:30,devices:{bb:100}}})
  const third=hub.join(hub.invite('visitor','bb')).token
  const send = (token,points,meter,seq,scale='a') => find(hub.sync(token,{
    records:[record(points,100,seq)],
    reports:[{...week,tokens:100,points,meter,at:start,scale:scale.repeat(16),partial:false}]
  }))
  send(desktop,3,50,1)
  send(mac,4,50,1)
  advance(1000)
  const distant=send(third,null,48,1)
  assert.deepEqual(distant.members.map(m=>m.independent),[undefined,undefined,undefined])
  const read = (member,device) => find(hub.snapshot(member,device,start+1000))
  for (const w of [read('me','desktop'),read('friend','mac')]) {
    assert.equal(w.split,'waiting')
    assert.deepEqual(w.members.map(m=>m.independent),[4,3,undefined])
    assert.deepEqual(w.members.map(m=>m.used),[null,null,null])
  }
  send(third,null,50,2)
  const invalid = send(mac,51,50,2,'b')
  assert.deepEqual(invalid.members.map(m=>m.independent),[undefined,3,undefined])
  assert.deepEqual(read('me','desktop').members.map(m=>m.independent),[undefined,3,undefined])
  assert.equal(hub.spent(['codex','7d',week.end],'me'),null)
})

for (const reversed of [false,true]) test('a middle poll cannot bridge incompatible prices, reversed='+reversed, t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:40,devices:{desktop:100}},friend:{cap:30,devices:{mac:100}},
    visitor:{cap:30,devices:{bb:100}}})
  const viewer=hub.join(hub.invite('visitor','bb')).token
  advance(170000)
  const send = (token,points,meter,offset,seq) => find(hub.sync(token,{
    records:[record(points,100,seq)],
    reports:[{...week,tokens:100,points,meter,at:start+offset,scale:'a'.repeat(16),partial:false}]
  }))
  for (const [seq,left,right,early,late,valid] of [
    [1,49,51,85000,85000,false],
    [2,50,50,0,170000,false],
    [3,49,50,25000,145000,true],
  ]) {
    const pair=[[desktop,3,left,early],[mac,4,right,late]]
    for (const args of reversed ? pair.reverse() : pair) {
      send(...args,seq)
      advance(100)
    }
    const middle=send(viewer,null,50,85000,seq)
    const now=start+170000+200*seq
    // The middle reading must not let either endpoint display just one
    // side of an incompatible pair, even if that endpoint is the viewer.
    for (const row of [middle,find(hub.snapshot('me','desktop',now)),find(hub.snapshot('friend','mac',now))]) {
      assert.equal(row.split,'waiting')
      assert.deepEqual(row.members.map(m=>m.independent),valid?[4,3,undefined]:[undefined,undefined,undefined])
      assert.deepEqual(row.members.map(m=>m.used),[null,null,null])
    }
  }
})

for (const reversed of [false,true]) test('a third unpriced poll cannot lower the viewer’s price ceiling, reversed='+reversed, t => {
  const {hub,desktop,mac,advance}=setup(t)
  hub.plan('codex',{me:{cap:40,devices:{desktop:100}},friend:{cap:30,devices:{mac:100}},
    visitor:{cap:30,devices:{bb:100}}})
  const visitor=hub.join(hub.invite('visitor','bb')).token
  const send = (token,points,meter) => find(hub.sync(token,{
    records:[record(points)],
    reports:[{...week,tokens:100,points,meter,at:start,scale:'a'.repeat(16),partial:false}]
  }))
  const [reporter,viewer]=reversed?[mac,desktop]:[desktop,mac]
  send(reporter,45,45)
  const before=send(viewer,null,45)
  advance(500)
  const lower=send(visitor,null,44)
  assert.ok(lower.members.every(m=>m.independent==null))
  const after=find(hub.snapshot(reversed?'me':'friend',reversed?'desktop':'mac',start+500))
  for(const w of [before,after]) {
    assert.equal(w.split,'waiting')
    assert.equal(w.members.find(m=>m.member===(reversed?'friend':'me')).independent,45)
    assert.ok(w.members.every(m=>m.used===null))
  }
})

test('activity follows only new work between equal meter readings, survives restart and never grants quota', t => {
  const state = setup(t,{HUB_ADMIN:'me/desktop'})
  const {desktop,mac,advance} = state
  state.hub.plan('codex',{me:{cap:70,devices:{desktop:100}},friend:{cap:30,devices:{mac:100}}})
  const key='c'.repeat(16)
  const report = { ...week, points:null, meter:20, at:start, scale:key, partial:true }
  const owner = (tokens,units,remote=2,seq=1) => ({
    records:[record(null,tokens,seq)],catalog:[{pool:'codex',provider:'codex'}],
    reports:[{...report,tokens,activity:{signature:key,unpriced:0,models:[{model:'m1',tokens,units}],agent:{key,units:remote}}}]
  })
  const peer = (tokens,seq=1,missing=10) => ({
    records:[record(null,tokens,seq),record(null,missing,seq,week,'unknown')],
    reports:[{...report,tokens:tokens+missing}]
  })
  const read = (device,packet) => find(state.hub.sync(device,packet))
  const shares = w => w.members.map(m=>m.independent)
  read(desktop,owner(300,6))
  const first = read(mac,peer(100))
  assert.deepEqual(first.activity,{meter:20,observed:0,proxy:true})
  assert.deepEqual(shares(first),[4,16])
  assert.equal(first.split,'waiting')
  assert.ok(first.members.every(m=>m.used===null && m.partialEstimate))
  assert.equal(first.members[0].projected,true)
  assert.equal(JSON.stringify(first).includes('units'),false)
  assert.equal(read(desktop,owner(300,6)).activity.hermes,4)
  assert.deepEqual(shares(read(mac,peer(200,2))),[4,16])
  state.restart()
  advance(10000)
  report.at+=10000
  report.meter=24
  assert.equal(read(desktop,owner(400,8,2,2)).activity,undefined)
  const step = read(mac,peer(200,2))
  assert.deepEqual(shares(step),[6,18])
  assert.equal(step.activity.observed,4)
  assert.deepEqual(shares(read(mac,peer(200,2))),[6,18])
  report.meter=25
  read(mac,peer(200,2))
  const unchanged = read(desktop,owner(400,8,2,2))
  assert.deepEqual(shares(unchanged),[6,18])
  assert.equal(unchanged.activity.observed,4)
  report.meter=27
  read(mac,peer(210,3,20))
  assert.deepEqual(shares(read(desktop,owner(400,8,2,2))),[6,18])
  report.meter=28
  read(mac,peer(210,3,20))
  const updated = read(desktop,owner(400,8,3,3))
  assert.equal(updated.activity.hermes,5)
  assert.deepEqual(shares(updated),[6,19])
  assert.equal(state.hub.spent([week.pool,week.window,week.end],'friend'),null)
  assert.throws(()=>state.hub.rebalance(week,'friend'),/known_usage/)
  advance(121000)
  assert.equal(read(mac,peer(210,3,20)).activity,undefined)
})

test('activity uses direct compatible weights before proxy, rejecting malformed and stale evidence', t => {
  const state = setup(t,{HUB_ADMIN:'me/desktop'})
  const {hub,desktop,mac} = state
  hub.plan('codex',{me:{cap:70,devices:{desktop:100}},friend:{cap:30,devices:{mac:100}}})
  const upload = (units, signature='b'.repeat(16)) => ({
    records:[record(null,100)],reports:[{...week,points:null,tokens:100,scale:'a'.repeat(16),meter:16,at:start,partial:true,
      activity:{signature,models:[{model:'m1',tokens:100,units}],unpriced:0}}]
  })
  hub.sync(desktop,{...upload(3),catalog:[{pool:'codex',provider:'codex'}]})
  assert.throws(()=>hub.sync(mac,upload(-1)),/invalid_activity/)
  assert.equal(find(hub.sync(mac,upload(1,'a'.repeat(16)))).activity,undefined)
  const direct=find(hub.sync(mac,upload(1)))
  assert.equal(direct.activity.proxy,false)
  assert.deepEqual(direct.members.map(m=>m.independent),[4,12])
  const off=upload(3)
  delete off.reports[0].activity
  assert.equal(find(hub.sync(desktop,off)).activity,undefined)
  hub.sync(desktop,upload(3))
  state.restart()
  const checkpoint = () => state.hub.db.prepare('SELECT state FROM meter_steps').get().state
  const before = checkpoint()
  assert.equal(find(state.hub.sync(desktop,upload(3))).activity,undefined)
  assert.equal(checkpoint(),before)
  const legacy = upload(1)
  delete legacy.reports[0].activity
  assert.equal(find(state.hub.sync(mac,legacy)).activity,undefined)
  assert.equal(checkpoint(),before)
  assert.deepEqual(find(state.hub.sync(mac,upload(1))).members.map(m=>m.independent),[4,12])
})

test('a flat poll after a long absence anchors new counters before the next increase', async () => {
  const {advance} = await import('../calibration.mjs')
  const sample = (minutes,meter,a,b) => ({
    scope:'same',at:start+minutes*60000,meter,
    inputs:[a,b].map(n=>({parts:[['m',n,1]],missing:0})),
  })
  const previous = advance(undefined,sample(0,20,1,1))
  const flat = advance(previous,sample(31,20,9,1))
  const next = advance(flat,sample(32,22,9,3))
  assert.deepEqual(next.shares,[10,12])
})
