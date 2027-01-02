import { advance, sampleFor } from './calibration.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { HermesUsage } from './hermes.mjs'
import { HubError, displayName, fields, identifier, requireThat, split, totalUsed, validatePlan, validateSync, windowKey } from './model.mjs'

const digest = secret => createHash('sha256').update(secret).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
// An in-app invitation is valid only while its issuer's credential is current.
// CLI invitations retain their original format and can only pair an empty slot.
const issuedDigest = (issuer, code) => digest(issuer + ':' + code)
const FRESH = 120_000
// A middle reading can match two polls that do not match each other.
function alignedReports(reports) {
  if (reports.length < 2) return true
  const meters = reports.map(r => r.meter)
  const times = reports.map(r => r.at)
  return Math.max(...meters) - Math.min(...meters) <= 1 &&
    Math.max(...times) - Math.min(...times) <= FRESH
}
const RESET_JITTER = 5_000
const NEW_DEVICE = 'bb'
const SYNC_BUCKET_MS = 5 * 60_000
const SYNC_HISTORY_MS = 7 * 24 * 60 * 60_000

// No alias carries authority on its own. The operator grants one exact device
// access to a finite set of member/device pairs. Invalid settings fail closed.
function invitationGrant({HUB_INVITE_FROM: from, HUB_INVITE_TO: to}) {
  if (!from || !to) return null
  const parse = value => {
    const parts = value.trim().split('/')
    requireThat(parts.length === 2)
    return {member: identifier(parts[0]), device: identifier(parts[1])}
  }
  try {
    const owner = parse(from)
    const targets = [...new Set(to.split(',').map(s => s.trim()))].map(parse)
    if (targets.length > 64 || targets.some(t => t.member === owner.member)) return null
    return {owner, targets}
  } catch { return null }
}

// HUB_QUOTA_FROM may edit member quotas. HUB_ADMIN may also add, invite and
// remove people. Being allowed to send particular invitations implies neither.
function onlyDevice(from) {
  try {
    const [member, device, ...rest] = (from ?? '').trim().split('/')
    return from && !rest.length ? {member: identifier(member), device: identifier(device)} : null
  } catch { return null }
}

const sameDevice = (a, b) => a.member === b.member && a.device === b.device
const inPlan = (plan, {member, device}) =>
  Object.hasOwn(plan, member) && Object.hasOwn(plan[member].devices, device)

export class Hub {
  constructor(dir = process.env.HUB_DATA_DIR || './data', clock = Date.now, env = process.env) {
    this.now = clock
    this.grant = invitationGrant(env)
    this.admin = onlyDevice(env.HUB_ADMIN)
    this.editor = onlyDevice(env.HUB_QUOTA_FROM)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(dir, 'quota.sqlite'))
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS devices (
        member TEXT, device TEXT, invite TEXT UNIQUE, expires INTEGER,
        token TEXT UNIQUE, revoked INTEGER DEFAULT 0, lastSeen INTEGER,
        PRIMARY KEY(member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sync_status (
        member TEXT, device TEXT, checked INTEGER, submitted INTEGER,
        accepted INTEGER, expired INTEGER, excluded INTEGER, outdated INTEGER,
        PRIMARY KEY(member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sync_history (
        bucket INTEGER, member TEXT, device TEXT, packets INTEGER,
        submitted INTEGER, accepted INTEGER, expired INTEGER, excluded INTEGER, outdated INTEGER,
        reports INTEGER, missing_points INTEGER, discarded_points INTEGER,
        PRIMARY KEY(bucket,member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS upload_issues (
        member TEXT, device TEXT, reason TEXT NOT NULL, PRIMARY KEY(member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS estimates (
        pool TEXT, label TEXT, reset INTEGER, member TEXT, device TEXT,
        tokens INTEGER, points REAL, scale TEXT, meter REAL, at INTEGER, partial INTEGER, seen INTEGER,
        PRIMARY KEY(pool,label,reset,member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS publications (
        pool TEXT PRIMARY KEY, member TEXT, device TEXT, provider TEXT, email TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS account_matches (
        pool TEXT PRIMARY KEY, fingerprint TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS invite_scopes (
        member TEXT, device TEXT, pool TEXT, scope TEXT NOT NULL,
        PRIMARY KEY(member,device,pool)
      ) STRICT;
      CREATE TEMP TABLE activity_reports (
        pool TEXT, label TEXT, reset INTEGER, member TEXT, device TEXT, seen INTEGER, data TEXT,
        PRIMARY KEY(pool,label,reset,member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS meter_steps (
        pool TEXT, label TEXT, reset INTEGER, state TEXT,
        PRIMARY KEY(pool,label,reset)
      ) STRICT;
      CREATE TEMP TABLE model_reference (
        pool TEXT, label TEXT, reset INTEGER, member TEXT, device TEXT, seen INTEGER, costs TEXT,
        PRIMARY KEY(pool,label,reset,member,device)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS clear_account_match AFTER DELETE ON publications
        BEGIN DELETE FROM account_matches WHERE pool=OLD.pool; END;
      CREATE TABLE IF NOT EXISTS links (
        pool TEXT PRIMARY KEY, member TEXT, device TEXT, recipient TEXT, code TEXT UNIQUE, expires INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS plans (pool TEXT PRIMARY KEY, config TEXT NOT NULL) STRICT;
      CREATE TRIGGER IF NOT EXISTS clear_invite_scope AFTER DELETE ON plans
        BEGIN DELETE FROM invite_scopes WHERE pool=OLD.pool; END;
      CREATE TABLE IF NOT EXISTS names (member TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS allocations (
        pool TEXT, label TEXT, reset INTEGER, member TEXT, state TEXT NOT NULL,
        PRIMARY KEY(pool,label,reset,member)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS counters (
        pool TEXT, label TEXT, reset INTEGER, member TEXT, device TEXT, model TEXT,
        seq INTEGER NOT NULL, tokens INTEGER NOT NULL, used REAL, seen INTEGER NOT NULL,
        PRIMARY KEY(pool,label,reset,member,device,model)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS live ON allocations(member,reset);
    `)
    this.hermes = new HermesUsage(this)
    this.put = this.db.prepare(`
      INSERT INTO counters VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(pool,label,reset,member,device,model) DO UPDATE SET
        seq=excluded.seq,tokens=excluded.tokens,used=excluded.used,seen=excluded.seen
      WHERE excluded.seq > counters.seq AND excluded.tokens >= counters.tokens
         OR (excluded.seq = counters.seq AND excluded.tokens = counters.tokens AND excluded.used IS counters.used)
    `)
    this.nearby = this.db.prepare(`
      SELECT DISTINCT reset FROM allocations
      WHERE pool=? AND label=? AND reset>? AND reset<?
      LIMIT 2
    `)
    this.addSyncHistory = this.db.prepare(`
      INSERT INTO sync_history VALUES (?,?,?,1,?,?,?,?,?,?,?,?)
      ON CONFLICT(bucket,member,device) DO UPDATE SET
        packets=packets+1, submitted=submitted+excluded.submitted, accepted=accepted+excluded.accepted,
        expired=expired+excluded.expired, excluded=sync_history.excluded+excluded.excluded,
        outdated=outdated+excluded.outdated, reports=reports+excluded.reports,
        missing_points=missing_points+excluded.missing_points, discarded_points=discarded_points+excluded.discarded_points
    `)
    this.pruneSyncHistory = this.db.prepare('DELETE FROM sync_history WHERE bucket<?')
  }

  close() { this.db.close() }

  atomic(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  plan(pool, config) {
    identifier(pool)
    validatePlan(config)
    this.db.prepare('INSERT OR REPLACE INTO plans VALUES (?,?)').run(pool, JSON.stringify(config))
  }

  authenticate(token) {
    requireThat(typeof token === 'string' && token.length === 43, 'unauthorized', 401)
    const caller = this.db.prepare('SELECT member,device FROM devices WHERE token=? AND revoked=0').get(digest(token))
    requireThat(caller, 'unauthorized', 401)
    return caller
  }

  // Every seat this device may invite, or null without any such right.
  seats(caller) {
    const seats = []
    const add = seat => { if (!seats.some(s => sameDevice(s, seat))) seats.push(seat) }
    const plans = this.db.prepare('SELECT config FROM plans WHERE pool NOT IN (SELECT pool FROM links) ORDER BY pool').all()
      .map(row => JSON.parse(row.config)).filter(plan => inPlan(plan, caller))
    const grant = this.grant && sameDevice(caller, this.grant.owner)
    const admin = this.isAdmin(caller)
    if (!grant && !admin) return null
    if (grant) for (const target of this.grant.targets) add({...target, active: plans.some(plan => inPlan(plan, target))})
    if (admin) for (const plan of plans) for (const [member, {devices}] of Object.entries(plan))
      if (member !== caller.member) for (const device of Object.keys(devices)) add({member, device, active: true})
    return seats
  }

  inviteTargets(caller, now) {
    const seats = this.seats(caller)
    if (!seats) return undefined
    const lookup = this.db.prepare(`
      SELECT token IS NOT NULL AS paired, revoked OR (token IS NULL AND lastSeen IS NOT NULL) AS unavailable,
        CASE WHEN invite IS NOT NULL AND expires>? THEN expires END AS pendingUntil
      FROM devices d WHERE member=? AND device=?
    `)
    const targets = []
    for (const {member, device, active} of seats) {
      if (!active) continue
      const row = lookup.get(now, member, device)
      if (!row?.unavailable) targets.push({member, device, paired: !!row?.paired, pendingUntil: row?.pendingUntil ?? null})
    }
    return targets
  }

  isAdmin(caller) {
    return !!this.admin && sameDevice(caller, this.admin)
  }

  // A connected member can offer a separate subscription without receiving
  // any invite, device management or quota rights on the existing plans.
  contacts(caller) {
    const result = new Set()
    for (const {config} of this.db.prepare('SELECT config FROM plans WHERE pool NOT IN (SELECT pool FROM links)').all()) {
      const plan = JSON.parse(config)
      if (inPlan(plan, caller)) for (const m of Object.keys(plan)) if (m !== caller.member) result.add(m)
    }
    return [...result]
  }

  offer(token, payload) {
    return this.atomic(() => {
      const sender = this.authenticate(token)
      fields(payload, ['member','pool'])
      const recipient = identifier(payload.member)
      requireThat(this.contacts(sender).includes(recipient), 'forbidden', 403)
      const pool = payload.pool === null ? 's.' + randomBytes(12).toString('hex') : identifier(payload.pool)
      const code = secret(), expiresAt = this.now() + 900000
      if (payload.pool === null) {
        // Discard unredeemed drafts whose link was explicitly cancelled.
        for (const row of this.db.prepare('SELECT pool FROM links WHERE member=? AND device=? AND code IS NULL AND expires IS NOT NULL').all(sender.member,sender.device)){
          for(const table of ['links','plans','publications']) this.db.prepare('DELETE FROM '+table+' WHERE pool=?').run(row.pool)
        }
        requireThat(this.db.prepare('SELECT count(*) n FROM links WHERE member=? AND device=?').get(sender.member,sender.device).n < 64)
        this.plan(pool, {[sender.member]:{cap:50,devices:{[sender.device]:100}}})
        this.db.prepare('INSERT INTO links VALUES (?,?,?,?,?,?)').run(pool,sender.member,sender.device,recipient,issuedDigest(digest(token),code),expiresAt)
      } else {
        const link = this.db.prepare('SELECT * FROM links WHERE pool=?').get(pool)
        requireThat(link && sameDevice(link,sender) && link.recipient === recipient && link.expires !== null,'forbidden',403)
        this.db.prepare('UPDATE links SET code=?,expires=? WHERE pool=?').run(issuedDigest(digest(token),code),expiresAt,pool)
      }
      return {pool, code, expiresAt}
    })
  }

  accept(token, payload) {
    return this.atomic(() => {
      const caller = this.authenticate(token)
      fields(payload,['code'])
      requireThat(typeof payload.code === 'string' && payload.code.length === 43)
      const link = this.db.prepare(`SELECT l.*,d.token FROM links l JOIN devices d USING(member,device)
        JOIN publications p USING(pool,member,device)
        WHERE recipient=? AND l.expires>? AND d.revoked=0 AND d.token IS NOT NULL AND p.provider IS NOT NULL`)
        .all(caller.member,this.now()).find(row => row.code === issuedDigest(row.token,payload.code))
      requireThat(link && this.contacts(caller).includes(link.member) && this.contacts(link).includes(caller.member),'invalid_link',403)
      const plan = this.config(link.pool)
      plan[caller.member] = {cap:50,devices:{[caller.device]:100}}
      this.plan(link.pool,plan)
      this.db.prepare('UPDATE links SET code=NULL,expires=NULL WHERE pool=?').run(link.pool)
      return {pool:link.pool}
    })
  }

  // The complete list replaces the previous one, including on a heartbeat
  // with zero usage. Legacy installations keep working until first publication.
  publish(caller, list) {
    const items = new Map(list.map(item => [item.pool,item]))
    const save = this.db.prepare('INSERT OR REPLACE INTO publications VALUES (?,?,?,?,?)')
    for (const row of this.db.prepare('SELECT pool,config FROM plans').all()) {
      if (!inPlan(JSON.parse(row.config),caller)) continue
      const link = this.db.prepare('SELECT * FROM links WHERE pool=?').get(row.pool)
      if (!(link ? sameDevice(link,caller) : this.isAdmin(caller))) continue
      const item = items.get(row.pool)
      save.run(row.pool,caller.member,caller.device,item?.provider ?? null,item?.email ?? null)
      this.db.prepare('DELETE FROM account_matches WHERE pool=?').run(row.pool)
      if (item?.match) this.db.prepare('INSERT INTO account_matches VALUES (?,?)').run(row.pool,item.match)
      if (link && !item) this.db.prepare('UPDATE links SET code=NULL WHERE pool=?').run(row.pool)
    }
  }

  visible(pool, caller) {
    const plan = this.db.prepare('SELECT config FROM plans WHERE pool=?').get(pool)
    if (!plan || !inPlan(JSON.parse(plan.config),caller)) return false
    const pub = this.db.prepare('SELECT * FROM publications WHERE pool=?').get(pool)
    if (!pub) return !this.db.prepare('SELECT 1 FROM links WHERE pool=?').get(pool)
    if (!pub.provider || this.db.prepare('SELECT 1 FROM links WHERE pool=? AND expires IS NOT NULL').get(pool)) return false
    return !!this.db.prepare('SELECT 1 FROM devices WHERE member=? AND device=? AND token IS NOT NULL AND revoked=0').get(pub.member,pub.device)
  }

  // Presence is independent of usage. Only include devices in a plan shared
  // with this installation. Peers see one timestamp per person, never keys,
  // device names, private plans or management capabilities.
  roster(caller) {
    const seen = this.db.prepare(`
      SELECT lastSeen,reason FROM devices LEFT JOIN upload_issues USING(member,device)
      WHERE member=? AND device=? AND token IS NOT NULL AND revoked=0
    `)
    const pools = []
    for (const {pool, config} of this.db.prepare('SELECT pool,config FROM plans ORDER BY pool').all()) {
      const plan = JSON.parse(config)
      if (!inPlan(plan, caller)) continue
      const members = Object.entries(plan).map(([member, {cap, devices}]) => {
        let lastSeen = null, issue
        for (const device of Object.keys(devices)) {
          const row = seen.get(member, device)
          if (row?.lastSeen != null && row.lastSeen >= (lastSeen ?? 0)) {
            lastSeen = row.lastSeen
            issue = row.reason
          }
        }
        return {member, cap, lastSeen, ...(issue && Object.keys(devices).length === 1 && {issue})}
      })
      const pub = this.db.prepare('SELECT * FROM publications LEFT JOIN account_matches USING(pool) WHERE pool=?').get(pool)
      const link = this.db.prepare('SELECT * FROM links WHERE pool=?').get(pool)
      const mine = link ? sameDevice(link,caller) : this.isAdmin(caller)
      if (!mine && !this.visible(pool,caller)) continue
      if (mine && link && !pub?.provider) continue
      const scope = pub?.provider && this.db.prepare(
        'SELECT scope FROM invite_scopes WHERE pool=? AND member=? AND device=?'
      ).get(pool,caller.member,caller.device)?.scope
      pools.push({pool, members, ...(pub?.provider && {publisher:pub.member,provider:pub.provider,...(pub.email && {email:pub.email})}),
        ...(scope && {scope}), ...(pub?.provider && sameDevice(pub,caller) && {publishing:true}),
        ...(pub?.provider && pub.fingerprint && {match:pub.fingerprint}),
        ...(link && mine && link.expires !== null && {pendingFor:link.recipient})})
    }
    return pools
  }

  // Whoever may edit quotas sees and changes member caps, never the device split.
  quotas(caller) {
    if (!this.isAdmin(caller) && !(this.editor && sameDevice(caller, this.editor))) return undefined
    return this.db.prepare('SELECT pool,config FROM plans ORDER BY pool').all()
      .map(row => ({pool: row.pool, plan: JSON.parse(row.config)}))
      .filter(({plan,pool}) => inPlan(plan, caller) && !this.db.prepare('SELECT 1 FROM links WHERE pool=?').get(pool) &&
        (this.isAdmin(caller) || this.visible(pool,caller)))
      .map(({pool, plan}) => ({pool, caps: Object.fromEntries(Object.entries(plan).map(([m, {cap}]) => [m, cap]))}))
  }

  config(pool) {
    return JSON.parse(this.db.prepare('SELECT config FROM plans WHERE pool=?').get(pool).config)
  }

  // Add a person with one device. Their share comes from the free part of the
  // plan first and then from the administrator's own quota, never from others.
  addMember(token, payload) {
    return this.atomic(() => {
      const caller = this.authenticate(token)
      requireThat(this.isAdmin(caller), 'forbidden', 403)
      const allowed = this.quotas(caller)
      fields(payload, ['name', 'cap', 'pools'])
      const {name, cap, pools} = payload
      requireThat(displayName(name), 'invalid_name')
      requireThat(Array.isArray(pools) && pools.length > 0 && new Set(pools).size === pools.length)
      requireThat(pools.every(pool => allowed.some(q => q.pool === pool)), 'forbidden', 403)
      // A removed person's name is free again. Their ID and past usage are not.
      const present = [...new Set(allowed.flatMap(q => Object.keys(q.caps)))]
      const names = this.names(present)
      requireThat(!present.some(m => (names[m] ?? m).toLowerCase() === name.toLowerCase()), 'name_taken', 409)
      const member = this.freeMember(name)
      for (const pool of pools) {
        const plan = this.config(pool)
        const free = 100 - Object.values(plan).reduce((sum, p) => sum + p.cap, 0)
        const own = plan[caller.member]
        const left = Math.round((own.cap - Math.max(0, cap - free)) * 100) / 100
        requireThat(left === own.cap || left >= 1, 'quota_too_large', 409)
        own.cap = left
        plan[member] = {cap, devices: {[NEW_DEVICE]: 100}}
        this.plan(pool, plan)
        this.admit(pool, plan, caller, member)
      }
      this.db.prepare('INSERT INTO names VALUES (?,?)').run(member, name)
      return {member, device: NEW_DEVICE}
    })
  }

  // Identifiers are permanent, so a removed person's ID is never handed out again.
  freeMember(name) {
    const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'person'
    const used = new Set(this.db.prepare(
      'SELECT member FROM devices UNION SELECT member FROM names UNION SELECT member FROM allocations UNION SELECT member FROM counters',
    ).all().map(r => r.member))
    for (const row of this.db.prepare('SELECT config FROM plans').all()) for (const m of Object.keys(JSON.parse(row.config))) used.add(m)
    let id = base
    for (let n = 2; used.has(id); n++) id = base + '-' + n
    return id
  }

  // Let a new person into an open window right away. Only the administrator
  // gives something up, and only what they verifiably haven't spent. Otherwise
  // that window keeps its roster and the person joins after the reset.
  admit(pool, plan, caller, member) {
    for (const {key, members} of this.openWindows(pool)) {
      const roster = Object.keys(plan).filter(m => m !== member)
      const own = members.find(m => m.member === caller.member)
      if (!own || members.length !== roster.length || !roster.every(m => members.some(x => x.member === m))) continue
      const others = members.reduce((sum, m) => m === own ? sum : sum + m.state.cap, 0)
      const {cap: added, devices} = plan[member]
      const cap = Math.min(own.state.cap, Math.round((100 - others - added) * 100) / 100)
      if (cap < 0) continue
      if (cap < own.state.cap) {
        if (own.state.waiting || Object.keys(own.state.devices).length !== 1) continue
        // A rolling reset can disappear from the snapshot while its old
        // counters are still fresh. Never reduce that window's allocation.
        if (!this.lastAdminReceipt?.has(JSON.stringify(key))) continue
        // A partial single-seat subtotal cannot justify giving away quota.
        // This restriction doesn't apply to editing one's own cap.
        if (members.length === 1 && this.db.prepare(
          'SELECT 1 FROM estimates WHERE pool=? AND label=? AND reset=? AND member=? AND partial=1 AND tokens>0'
        ).get(...key, caller.member)) continue
        const spent = this.spent(key, caller.member)
        if (spent === null || spent > cap) continue
        this.save(key, caller.member, {...own.state, cap, grants: split(cap, own.state.devices), version: own.state.version + 1})
      }
      this.db.prepare('INSERT INTO allocations VALUES (?,?,?,?,?)').run(...key, member,
        JSON.stringify({cap: added, devices, grants: split(added, devices), version: 1, waiting: null}))
    }
  }

  // Removing revokes the key at once. Open windows keep the recorded usage.
  removeMember(token, payload) {
    return this.atomic(() => {
      const caller = this.authenticate(token)
      requireThat(this.isAdmin(caller), 'forbidden', 403)
      const allowed = this.quotas(caller)
      fields(payload, ['member'])
      const {member} = payload
      identifier(member)
      const pools = allowed.filter(q => Object.hasOwn(q.caps, member)).map(q => q.pool)
      requireThat(member !== caller.member && pools.length, 'forbidden', 403)
      for (const pool of pools) {
        const plan = this.config(pool)
        delete plan[member]
        this.plan(pool, plan)
      }
      for (const row of this.db.prepare('SELECT pool FROM links WHERE member=? OR recipient=?').all(member,member)) {
        this.db.prepare('DELETE FROM publications WHERE pool=?').run(row.pool)
        this.db.prepare('DELETE FROM plans WHERE pool=?').run(row.pool)
        this.db.prepare('DELETE FROM links WHERE pool=?').run(row.pool)
      }
      const remains = this.db.prepare('SELECT config FROM plans').all().some(r => Object.hasOwn(JSON.parse(r.config), member))
      if (!remains) this.db.prepare('UPDATE devices SET revoked=1,token=NULL,invite=NULL,expires=NULL WHERE member=?').run(member)
      return {member}
    })
  }

  openWindows(pool) {
    const windows = new Map()
    for (const row of this.db.prepare('SELECT label,reset,member,state FROM allocations WHERE pool=? AND reset>?').all(pool, this.now())) {
      const id = JSON.stringify([row.label, row.reset])
      if (!windows.has(id)) windows.set(id, {key: [pool, row.label, row.reset], members: []})
      windows.get(id).members.push({member: row.member, state: JSON.parse(row.state)})
    }
    return [...windows.values()]
  }

  // A single-device grant must be checked against the same allocation
  // returned to the client. Raw clipped counters can overstate consumption.
  spent(key, member) {
    const {members, split} = this.usage(key, this.now())
    if (split) return split === 'weighted' ? members.find(m => m.member === member)?.used ?? null : null
    const rows = this.rows(key, member)
    return rows.length && rows.every(r => r.seen >= this.now() - FRESH) ? totalUsed(rows) : null
  }

  // Display names of the people this caller already sees by ID.
  names(ids) {
    const known = new Map(this.db.prepare('SELECT member,name FROM names').all().map(r => [r.member, r.name]))
    return Object.fromEntries([...new Set(ids)].filter(id => known.has(id)).map(id => [id, known.get(id)]))
  }

  setQuota(token, payload) {
    return this.atomic(() => {
      const allowed = this.quotas(this.authenticate(token))
      requireThat(allowed, 'forbidden', 403)
      fields(payload, ['pool', 'caps'])
      const {pool, caps} = payload
      const current = allowed.find(q => q.pool === pool)
      requireThat(current, 'forbidden', 403)
      fields(caps, Object.keys(current.caps))
      const plan = this.config(pool)
      for (const member of Object.keys(plan)) plan[member].cap = caps[member]
      this.plan(pool, plan)
      this.applyCaps(pool, plan)
      return {pool, caps}
    })
  }

  // An explicit edit also reaches an open window, but only when that is safe:
  // one device per member, no rebalance under way, everyone whose cap changes
  // in touch right now, and the new caps still covering what they spent. Any
  // other window keeps its frozen allocation until the next reset.
  applyCaps(pool, plan) {
    for (const {key, members} of this.openWindows(pool)) {
      const simple = members.length === Object.keys(plan).length && members.every(({member, state}) =>
        Object.hasOwn(plan, member) && !state.waiting && Object.keys(state.devices).length === 1)
      if (!simple) continue
      const reserved = members.map(({member, state}) => {
        const {cap} = plan[member]
        const [device] = Object.keys(state.devices)
        const seat = this.db.prepare('SELECT token,lastSeen FROM devices WHERE member=? AND device=?').get(member, device)
        // A seat nobody ever connected cannot hold or spend an allowance.
        if (!seat?.token && !seat?.lastSeen) return cap
        const spent = this.spent(key, member)
        if (state.cap === cap) return Math.max(cap, spent ?? 0)
        return spent === null ? Infinity : Math.max(cap, spent)
      })
      if (reserved.reduce((a, b) => a + b, 0) > 100 + 1e-9) continue
      for (const {member, state} of members) {
        const {cap} = plan[member]
        if (state.cap === cap) continue
        this.save(key, member, {...state, cap, grants: split(cap, state.devices), version: state.version + 1})
      }
    }
  }

  issueInvite(token, payload) {
    return this.atomic(() => {
      const caller = this.authenticate(token)
      const targets = this.inviteTargets(caller, this.now())
      requireThat(targets, 'forbidden', 403)
      fields(payload, ['member', 'device', 'paired', 'pendingUntil'])
      const {member, device, paired, pendingUntil} = payload
      identifier(member)
      identifier(device)
      requireThat(typeof paired === 'boolean')
      requireThat(pendingUntil === null || (Number.isSafeInteger(pendingUntil) && pendingUntil > 0))
      requireThat(this.seats(caller).some(t => sameDevice(t, payload)), 'forbidden', 403)
      const current = targets.find(t => sameDevice(t, payload))
      requireThat(current && current.paired === paired && current.pendingUntil === pendingUntil, 'invite_changed', 409)
      return this.createInvite(member, device, digest(token))
    })
  }

  invite(member, device) {
    return this.createInvite(member, device).code
  }

  createInvite(member, device, issuer = null) {
    identifier(member)
    identifier(device)
    const code = secret()
    const result = this.db.prepare(`
      INSERT INTO devices(member,device,invite,expires) VALUES (?,?,?,?)
      ON CONFLICT(member,device) DO UPDATE SET invite=excluded.invite,
        expires=MAX(excluded.expires, COALESCE(devices.expires,0)+1)
      WHERE devices.revoked=0 AND (devices.token IS NULL OR ?)
      RETURNING expires
    `).get(member, device, issuer ? issuedDigest(issuer, code) : digest(code), this.now() + 15 * 60_000, issuer ? 1 : 0)
    requireThat(result, 'already_paired_or_revoked')
    return {code, expiresAt:result.expires}
  }

  rotate(member, device) {
    const code = secret()
    const result = this.db.prepare(`
      UPDATE devices SET token=NULL, invite=?, expires=?, lastSeen=COALESCE(lastSeen,?)
      WHERE member=? AND device=? AND revoked=0 AND token IS NOT NULL
    `).run(digest(code), this.now() + 15 * 60_000, this.now(), identifier(member), identifier(device))
    requireThat(result.changes === 1, 'not_paired_or_revoked')
    return code
  }

  revoke(member, device) {
    const result = this.db.prepare('UPDATE devices SET revoked=1,token=NULL,invite=NULL,expires=NULL WHERE member=? AND device=?')
      .run(identifier(member), identifier(device))
    requireThat(result.changes === 1, 'unknown_device')
  }

  paired(token, seat) {
    this.db.prepare('DELETE FROM upload_issues WHERE member=? AND device=?').run(seat.member, seat.device)
    // Freeze membership at redemption even if the publisher has not synced.
    // Only reveal the corresponding pool once its publication is visible.
    // Reverse links have their own explicit acceptance flow.
    this.db.prepare('DELETE FROM invite_scopes WHERE member=? AND device=?').run(seat.member,seat.device)
    const invited = []
    for (const row of this.db.prepare('SELECT pool,config FROM plans WHERE pool NOT IN (SELECT pool FROM links)').all()) {
      if (!inPlan(JSON.parse(row.config),seat)) continue
      const scope = randomBytes(16).toString('hex')
      this.db.prepare('INSERT INTO invite_scopes VALUES (?,?,?,?)').run(seat.member,seat.device,row.pool,scope)
      invited.push(scope)
    }
    return {token, ...seat, weightedV1: true, invited}
  }

  join(invite) {
    requireThat(typeof invite === 'string' && invite.length === 43, 'invalid_invite', 401)
    return this.atomic(() => {
      const token = secret()
      const now = this.now()
      const redeem = this.db.prepare(`
        UPDATE devices SET token=?, invite=NULL, expires=NULL, lastSeen=?
        WHERE invite=? AND expires>? AND revoked=0 AND (token IS NULL OR ?) RETURNING member,device
      `)
      const cli = redeem.get(digest(token), now, digest(invite), now, 0)
      if (cli) return this.paired(token, cli)
      for (const owner of [this.grant?.owner, this.admin]) {
        const issuer = owner && this.db.prepare('SELECT token FROM devices WHERE member=? AND device=? AND revoked=0')
          .get(owner.member, owner.device)?.token
        const seat = issuer && redeem.get(digest(token), now, issuedDigest(issuer, invite), now, 1)
        if (!seat) continue
        // Roll back the entire exchange if the operator withdrew the right or plan.
        requireThat(this.inviteTargets(owner, now).some(t => sameDevice(t, seat)), 'invalid_invite', 401)
        return this.paired(token, seat)
      }
      throw new HubError('invalid_invite', 401)
    })
  }

  // Freeze the complete member roster and plan on first use of this quota window.
  // Config edits apply at the next reset, never on an isolated laptop reconnect.
  open(key, member, device) {
    const rows = this.db.prepare('SELECT member,state FROM allocations WHERE pool=? AND label=? AND reset=?').all(...key)
    const saved = rows.find(r => r.member === member)
    if (rows.length) return saved ? JSON.parse(saved.state) : null
    const plan = this.db.prepare('SELECT config FROM plans WHERE pool=?').get(key[0])
    if (!plan) return null
    const config = JSON.parse(plan.config)
    if (!Object.hasOwn(config, member) || !Object.hasOwn(config[member].devices, device)) return null
    for (const [name, {cap, devices}] of Object.entries(config)) {
      const state = { cap, devices, grants: split(cap, devices), version: 1, waiting: null }
      this.db.prepare('INSERT INTO allocations VALUES (?,?,?,?,?)').run(...key, name, JSON.stringify(state))
    }
    return this.state(key, member)
  }

  state(key, member) {
    const row = this.db.prepare('SELECT state FROM allocations WHERE pool=? AND label=? AND reset=? AND member=?').get(...key, member)
    requireThat(row, 'unknown_window')
    return JSON.parse(row.state)
  }

  save(key, member, state) {
    this.db.prepare('UPDATE allocations SET state=? WHERE pool=? AND label=? AND reset=? AND member=?')
      .run(JSON.stringify(state), ...key, member)
  }

  rows(key, member) {
    const rows = this.db.prepare('SELECT device,model,tokens,used,seen FROM counters WHERE pool=? AND label=? AND reset=? AND member=?')
      .all(...key, member)
    // A plugin with no usage yet reports a zero sentinel. Once a device
    // has real counters it stops sending the sentinel, so it must not
    // block reconciliation as stale or appear as a phantom extra model.
    const active = new Set(rows.filter(r => r.tokens > 0).map(r => r.device))
    return rows.filter(r => !(r.model === 'unknown' && !r.tokens && !r.used && active.has(r.device)))
  }

  balances(key, member, state) {
    const rows = this.rows(key, member)
    return Object.fromEntries(Object.keys(state.devices).map(device => {
      const records = rows.filter(r => r.device === device)
      const spent = Object.keys(state.devices).length === 1 ? this.spent(key, member) : totalUsed(records)
      requireThat(records.length && spent !== null && records.every(r => r.seen >= this.now() - FRESH),
        'sync_all_devices_with_known_usage_first')
      return [device, spent]
    }))
  }

  // Two phases. No grant can increase until *every* device has durably
  // applied the reduced ceiling, then reported its counters with that version.
  rebalance(window, member, cancel = false) {
    const key = windowKey(window)
    identifier(member)
    return this.atomic(() => {
      const state = this.state(key, member)
      requireThat(window.end > this.now(), 'window_closed')
      if (cancel) {
        requireThat(state.waiting, 'no_rebalance_in_progress')
        state.grants = state.waiting.old
        state.waiting = null
      } else {
        requireThat(!state.waiting, 'rebalance_in_progress')
        const spent = this.balances(key, member, state)
        state.waiting = {old: state.grants, acks: []}
        state.grants = Object.fromEntries(Object.entries(spent).map(([d, value]) => [d, Math.min(value, state.grants[d])]))
      }
      state.version++
      this.save(key, member, state)
      return state
    })
  }

  acknowledge(key, member, device, version) {
    const state = this.state(key, member)
    const pending = state.waiting
    if (!pending || version !== state.version || key[2] <= this.now()) return
    if (!pending.acks.includes(device)) pending.acks.push(device)
    if (Object.keys(state.devices).every(d => pending.acks.includes(d))) {
      let spent
      try { spent = this.balances(key, member, state) }
      catch (error) {
        if (error.message !== 'sync_all_devices_with_known_usage_first') throw error
        return
      }
      state.grants = split(state.cap, state.devices, spent)
      state.version++
      state.waiting = null
    }
    this.save(key, member, state)
  }

  summary(key, member, cap) {
    const rows = this.rows(key, member)
    const models = new Map()
    let tokens = 0
    let lastSeen = null
    for (const row of rows) {
      tokens += row.tokens
      requireThat(Number.isSafeInteger(tokens), 'counter_overflow')
      if (row.tokens > 0) models.set(row.model, (models.get(row.model) ?? 0) + row.tokens)
      lastSeen = Math.max(lastSeen ?? 0, row.seen)
    }
    return {
      member, cap, tokens, used: rows.length ? totalUsed(rows) : null,
      models: Array.from(models, ([model, tokens]) => ({model, tokens})), lastSeen,
    }
  }

  // Only estimates on the same scale and provider reading can be combined.
  // Never use quota allocations as evidence of activity. Keep the cumulative
  // counters intact for retries and the independent grant protocol.
  apportion(key, members, now) {
    if (members.length < 2) return {}
    const reports = this.db.prepare('SELECT * FROM estimates WHERE pool=? AND label=? AND reset=?').all(...key)
    if (!reports.length) return {}
    const missing = split => {
      for (const m of members) {
        if (m.used !== null && !reports.some(r => r.member === m.member)) m.independent = m.used
        m.used = null
      }
      return {split}
    }
    // Unredeemed seats have never reported. A removed seat may still
    // have historical counters, which must not be charged to active seats.
    const plan = this.config(key[0])
    const paired = this.db.prepare('SELECT 1 FROM devices WHERE member=? AND device=? AND token IS NOT NULL AND revoked=0')
    const active = members.filter(m => Object.hasOwn(plan,m.member) &&
      Object.keys(plan[m.member].devices).some(d => paired.get(m.member,d)))
    const byMember = new Map(reports.map(r => [r.member, r]))
    const current = active.map(m => byMember.get(m.member))
    if (!active.length || active.some(m => {
      const r = byMember.get(m.member)
      return !r || r.points == null || (r.tokens === 0 ? r.points !== 0 || r.partial : r.points <= 0) ||
        r.meter == null || r.tokens !== m.tokens || r.seen !== m.lastSeen ||
        r.seen < now - FRESH || r.at > now + RESET_JITTER || r.at < now - 180_000
    })) return missing('waiting')
    const {scale} = current[0]
    const meter = Math.min(...current.map(r => r.meter))
    if (current.some(r => r.scale !== scale)) return missing('incompatible')
    if (current.some(r => r.meter - meter > 1)) return missing('waiting')
    let partial = current.some(r => r.partial || r.meter !== meter)
    let sum = current.reduce((n, r) => n + r.points, 0)
    for (const m of members) if (!active.includes(m)) {
      m.used = null
      if (!m.tokens) continue
      const old = byMember.get(m.member)
      // Reserve previous work as unknown. If we cannot price it, abstain.
      if (!old?.points || old.scale !== scale || old.tokens !== m.tokens) return missing('waiting')
      partial = true
      sum += old.points
    }
    // A peer arriving cannot change another member's estimate. Conflicting
    // reports have no defensible remainder and must not authorize grants.
    if (sum > meter + 1e-9) return missing('waiting')
    for (const m of active) m.used = byMember.get(m.member).points
    return {split: partial ? 'partial' : 'weighted'}
  }

  usage(key, now) {
    const members = this.db.prepare('SELECT member,state FROM allocations WHERE pool=? AND label=? AND reset=? ORDER BY member')
      .all(...key).map(r => this.summary(key, r.member, JSON.parse(r.state).cap))
    return {members, ...this.apportion(key, members, now)}
  }

  // BB and native Codex may disagree by a few seconds even on the same
  // weekly meter. Two existing rows can predate publication. Route the next
  // cumulative report to the publisher's window, never sum old counters.
  publishedReset(pool, label, end, now) {
    if (/ · [TW]\d+/.test(label)) return
    const pub = this.db.prepare("SELECT member,device FROM publications WHERE pool=? AND provider='codex'").get(pool)
    if (!pub) return
    const nearby = this.db.prepare(`SELECT DISTINCT reset FROM allocations
      WHERE pool=? AND label=? AND reset>? AND reset<? ORDER BY reset LIMIT 3`)
      .all(pool,label,Math.max(now,end-10000),end+10000)
    if (!nearby.length || nearby.length>2) return
    const anchor = this.db.prepare(`SELECT reset FROM estimates
      WHERE pool=? AND label=? AND reset>? AND reset<? AND member=? AND device=?`)
      .all(pool,label,Math.max(now,end-10000),end+10000,pub.member,pub.device)
    if (anchor.length!==1) return
    if (nearby.length===2) {
      if (!nearby.some(r=>r.reset===end)) return
      const states = nearby.map(row=>this.db.prepare('SELECT member,state FROM allocations WHERE pool=? AND label=? AND reset=? ORDER BY member').all(pool,label,row.reset))
      if (JSON.stringify(states[0])!==JSON.stringify(states[1]) || states[0].some(row=>{
        const state=JSON.parse(row.state)
        return state.version!==1 || state.waiting || Object.keys(state.devices).length!==1
      })) return
    }
    return anchor[0].reset
  }

  // Only decorate the response. Keep usage(), grants and persisted counters
  // independent of a model's average cost on somebody else's device.
  modelPreview(key, members, readings, meter, standalone, viewer) {
    const pub = this.db.prepare("SELECT member,device FROM publications WHERE pool=? AND provider='codex'").get(key[0])
    if (!pub || / · (T\d+|W\d+-[a-f0-9]{16})$/.test(key[1])) return
    const anchor = readings.find(r => sameDevice(r,pub))
    if (!anchor) return
    const reference = this.db.prepare(
      'SELECT costs FROM model_reference WHERE pool=? AND label=? AND reset=? AND member=? AND device=? AND seen=?'
    )
    const unnamed = model => ['unknown','auto','default','inherit'].includes(model.trim().toLowerCase())
    // Prefer the guest's own weighted subtotal over applying another
    // machine's cache mix. It must cover whole named rows of this exact
    // receipt. A guest can never supply reference rates for other people.
    let direct = false
    if (standalone) for (const m of members) {
      if (m.member === pub.member || m.independent != null || !m.tokens) continue
      const r = readings.find(r => r.member === m.member)
      if (!r?.partial || r.points != null) continue
      const sample = reference.get(...key,r.member,r.device,r.seen)
      if (!sample) continue
      const rows = this.rows(key,m.member)
      const subset = JSON.parse(sample.costs)
      if (rows.some(x => x.device !== r.device || x.seen !== r.seen) ||
          !subset.every(x => !unnamed(x.model) && rows.some(y => x.model === y.model && x.tokens === y.tokens)) ||
          subset.reduce((n,x) => n+x.tokens,0) >= m.tokens) continue
      const points = subset.reduce((n,x) => n+x.points,0)
      if (points > 0 && points < Math.min(meter,anchor.meter,r.meter)) {
        m.independent = points
        m.partialEstimate = true
        direct = true
      }
    }
    // Activity divides the whole meter. Never layer that estimate on
    // top of a guest's own independently priced model subtotal.
    if (!direct) {
      const activity = this.activityPreview(key,members,readings,viewer)
      if (activity) return activity
    }
    const sample = anchor.points == null && reference.get(...key,anchor.member,anchor.device,anchor.seen)
    const costs = sample && new Map(JSON.parse(sample.costs).map(row=>[row.model,row]))
    if (anchor.points == null && !costs) return
    const rates = new Map()
    let sum = 0
    for (const row of this.rows(key, pub.member)) {
      if (row.device !== pub.device || row.seen !== anchor.seen) return
      const subset = costs && costs.get(row.model)
      if (subset) costs.delete(row.model)
      const used = costs ? subset?.points ?? 0 : row.used
      const tokens = subset ? subset.tokens : row.tokens
      if (used == null || tokens > row.tokens) return
      sum += used
      // Placeholders cannot identify a common model, even on both devices.
      if (tokens && used > 0 && !unnamed(row.model))
        rates.set(row.model,used / tokens)
    }
    const ceiling = Math.min(anchor.meter, meter)
    if (!(sum > 0 && sum <= ceiling + 1e-9) || costs?.size ||
      (!costs && Math.abs(sum - anchor.points) > 1e-8)) return
    let projected = false
    for (const m of members) {
      if (m.member === pub.member || m.independent != null || !m.tokens) continue
      const r = readings.find(r => r.member === m.member)
      if (!r || r.points != null || Math.abs(r.meter - anchor.meter) > 1) continue
      const rows = this.rows(key, m.member)
      if (rows.some(x => x.device !== r.device || x.seen !== r.seen)) continue
      // A named model can also lack a rate. Charge only the intersection
      // of verified models, leaving the other counters unassigned.
      const partial = !!r.partial || rows.some(x => x.tokens > 0 && !rates.has(x.model))
      const points = rows.reduce((n,x) => n + (rates.get(x.model) ?? 0) * x.tokens, 0)
      // Explain a missing price without sending an impossible percentage.
      if (points > Math.min(r.meter,ceiling)) m.overMeter = true
      if (points > 0 && points <= Math.min(r.meter,ceiling)) {
        m.independent = points
        m.projected = true
        if (partial) m.partialEstimate = true
        projected = true
      }
    }
    // Projected estimates use just the publisher's rates. Exposing
    // standalone reports together also requires the clients' scales to agree.
    if (standalone || projected) {
      const publisher = members.find(m => m.member === pub.member)
      publisher.independent = Math.min(sum, ceiling)
      if (costs || anchor.partial) publisher.partialEstimate = true
    }
  }

  activityPreview(key, members, reports, viewer) {
    if (reports.length !== members.length || reports.some(r=>r.points!=null || r.at < key[2]-604800000 || r.at >= key[2])) return
    const pub = this.db.prepare("SELECT member,device FROM publications WHERE pool=? AND provider='codex'").get(key[0])
    if (!pub || !reports.some(r=>sameDevice(r,pub)) || / · [TW]\d+/.test(key[1])) return
    const weights = new Map()
    for (const r of reports) {
      if (this.rows(key,r.member).some(x=>x.device !== r.device || x.seen !== r.seen)) return
      const data = this.db.prepare('SELECT data FROM activity_reports WHERE pool=? AND label=? AND reset=? AND member=? AND device=? AND seen=?')
        .get(...key,r.member,r.device,r.seen)
      if (data) weights.set(r.member,JSON.parse(data.data))
    }
    const sample = sampleFor(members,reports,weights,pub.member)
    if (!sample) return
    const row = this.db.prepare('SELECT state FROM meter_steps WHERE pool=? AND label=? AND reset=?').get(...key)
    const prior = row && JSON.parse(row.state)
    const step = advance(prior,sample)
    if (!step) return
    if (step !== prior) this.db.prepare('INSERT OR REPLACE INTO meter_steps VALUES (?,?,?,?)').run(...key,JSON.stringify(step))
    const agent = step.shares[members.length]
    for (const [i,m] of members.entries()) {
      m.independent = step.shares[i]+(m.member===pub.member ? agent ?? 0 : 0)
      m.partialEstimate = true
      if (!weights.has(m.member)) m.projected = true
    }
    // The linked app is part of the publisher's seat. Only that device
    // receives its separate percentage. No weights are returned to peers.
    return {observed:step.observed,proxy:sample.proxy,meter:step.meter,
      ...(agent && sameDevice(pub,viewer) && this.isAdmin(viewer) && {hermes:agent})}
  }

  snapshot(member, device, now, requested = new Map()) {
    const active = this.db.prepare('SELECT pool,label,reset,state FROM allocations WHERE member=? AND reset>? ORDER BY reset,pool,label').all(member, now)
    const windows = []
    for (const {pool, label: window, reset: end, state} of active) {
      const {cap, devices, grants, version} = JSON.parse(state)
      if (!Object.hasOwn(devices, device) || !this.visible(pool,{member,device})) continue
      const key = [pool, window, end]
      // Peers match the response against their own exact provider timestamp.
      const canonical = this.publishedReset(pool,window,end,now)
      if (canonical && canonical !== end) continue
      const localEnd = requested.get(JSON.stringify(key)) ?? end
      const usage = this.usage(key, now)
      // An unmatched viewer may still see the provider meter. Never add
      // individual estimates to this reading or use it to grant quota.
      const readings = this.db.prepare(`SELECT member,device,meter,points,partial,scale,at,seen,tokens FROM estimates
        WHERE pool=? AND label=? AND reset=? AND meter IS NOT NULL AND seen>=? AND at BETWEEN ? AND ?`)
        .all(...key,now-FRESH,now-180000,now+RESET_JITTER)
        .filter(r=>usage.members.some(m=>m.member===r.member && r.seen===m.lastSeen && r.tokens===m.tokens))
      const plan = this.config(pool)
      const paired = this.db.prepare('SELECT 1 FROM devices WHERE member=? AND device=? AND token IS NOT NULL AND revoked=0')
      const eligible = readings.filter(r =>
        Object.hasOwn(plan,r.member) && plan[r.member].devices[r.device] === 100 && paired.get(r.member,r.device))
      const latest = eligible.sort((a,b)=>b.seen-a.seen)[0]
      let activity
      if (latest && usage.split === 'waiting') {
        // Compare against the viewer's poll when available. An unrelated
        // newer counters-only upload must not move two reporters apart.
        const anchor = eligible.find(r => r.member === member && r.device === device) ?? latest
        const comparable = eligible.filter(r =>
          Math.abs(r.at - anchor.at) <= FRESH && Math.abs(r.meter - anchor.meter) <= 1)
        // Reject unusable prices before checking scales. A counters-only
        // client can have no rate. Its activity is still useful for previews.
        const priced = eligible.filter(r => r.points != null && r.points <= r.meter &&
          (r.tokens > 0 ? r.points > 0 : r.points === 0 && !r.partial))
        const joint = comparable.length > 1
        const matchingPrices = priced.filter(r => comparable.includes(r))
        // Only the viewer and participating prices bound this display.
        // A third counters-only poll cannot lower someone else's ceiling.
        const ceiling = Math.min(anchor.meter, ...matchingPrices.map(r => r.meter))
        // Check the full set before taking a viewer's subset. Otherwise
        // an unpriced third poll can bypass the two-price skew guard.
        const compatiblePrices = alignedReports(priced) &&
          priced.every(r => r.scale === priced[0].scale)
        for (const m of usage.members) {
          const r = matchingPrices.find(r => r.member === m.member)
          if (!r || !compatiblePrices) continue
          const matched = joint && r.points <= ceiling
          // The reporting device can display its own positive price up
          // to its own meter. Never merge incompatible priced reports.
          const self = r === anchor && r.member === member && r.device === device && r.points > 0
          if (!matched && !self) continue
          m.independent = r.points
          if (r.partial) m.partialEstimate = true
        }
        if (compatiblePrices && joint && alignedReports(comparable)) {
          const sameScale = comparable.every(r => r.scale === anchor.scale)
          if (sameScale || !priced.length)
            activity = this.modelPreview(key,usage.members,comparable,anchor.meter,sameScale,{member,device})
        }
      }
      const preview = latest && usage.split === 'waiting' && eligible.length === 1 &&
        !latest.partial && latest.points > 0 && latest.points < latest.meter &&
        usage.members.every(m=>m.member===latest.member || !m.lastSeen || m.lastSeen<now-FRESH)
      windows.push({pool, window, end: localEnd, ...usage, ...(activity && {activity}),
        ...(latest && {meter:latest.meter}), ...(preview && {preview:{member:latest.member,used:latest.points}}),
        cap, deviceShare: devices[device], allowance: grants[device], version})
    }
    // An earlier rolling provider reset is not another subscription. Keep
    // dated history in the ledger but omit superseded readings from sync.
    const fresh = new Set(windows.filter(w=>w.meter!=null).map(w=>JSON.stringify([w.pool,w.window])))
    return {member, device, windows:windows.filter(w=>w.meter!=null ||
      requested.has(JSON.stringify([w.pool,w.window,w.end])) || !fresh.has(JSON.stringify([w.pool,w.window])))}
  }

  sync(token, payload) {
    let confirmed
    const reply = this.atomic(() => {
      const owner = this.authenticate(token)
      const {member, device} = owner
      validateSync(payload)
      if (payload.catalog) this.publish(owner,payload.catalog)
      const now = this.now()
      const windows = new Map()
      const accepted = new Set()
      const rejected = []
      const receipt = {accepted: 0, expired: 0, excluded: 0, outdated: 0}
      const requested = new Map()
      const resolved = new Map()
      // Provider polling can shift a reset by a second. Pin each incoming
      // key for the entire packet, including acknowledgements. Never round
      // across pools, budget labels, closed windows or ambiguous neighbours.
      const resolve = item => {
        const key = windowKey(item)
        const id = JSON.stringify(key)
        if (!resolved.has(id)) {
          const [pool, label, end] = key
          const matches = this.nearby.all(pool, label, Math.max(now, end - RESET_JITTER), end + RESET_JITTER)
          const published = this.publishedReset(pool,label,end,now)
          if (published) key[2] = published
          else if (matches.length === 1) key[2] = matches[0].reset
          resolved.set(id, key)
        }
        return resolved.get(id)
      }
      for (const [index, r] of payload.records.entries()) {
        if (r.end <= now) { receipt.expired++; continue }
        const key = resolve(r)
        const id = JSON.stringify(key)
        if (r.match && this.db.prepare('SELECT fingerprint FROM account_matches WHERE pool=?').get(r.pool)?.fingerprint !== r.match) {
          windows.set(id,false)
          rejected.push(index)
          receipt.excluded++
          continue
        }
        if (!windows.has(id)) windows.set(id, this.visible(r.pool,owner) && this.open(key, member, device))
        const state = windows.get(id)
        if (!state || !Object.hasOwn(state.devices, device)) { rejected.push(index); receipt.excluded++; continue }
        if (!requested.has(id) || r.end === key[2]) requested.set(id, r.end)
        if (this.put.run(...key, member, device, r.model, r.seq, r.tokens, r.used, now).changes) {
          accepted.add(id)
          receipt.accepted++
        } else { rejected.push(index); receipt.outdated++ }
      }
      // A report is metadata for an accepted cumulative snapshot. Reject
      // orphaned metadata and never reuse it for a later legacy upload.
      const reports = new Map()
      for (const r of payload.reports ?? []) {
        if (r.end <= now) continue
        const id = JSON.stringify(resolve(r))
        requireThat(windows.has(id) && !reports.has(id), 'invalid_report')
        reports.set(id, r)
      }
      const failed = new Set(rejected.map(i => JSON.stringify(resolve(payload.records[i]))))
      let savedReports = 0, missingPoints = 0, discardedPoints = 0
      this.db.prepare('DELETE FROM meter_steps WHERE reset<=?').run(now)
      this.db.prepare('DELETE FROM activity_reports WHERE seen<?').run(now-FRESH)
      this.db.prepare('DELETE FROM model_reference WHERE seen<?').run(now-FRESH)
      for (const id of accepted) {
        const key = JSON.parse(id)
        const r = reports.get(id)
        const publishing = this.db.prepare(
          "SELECT 1 FROM publications WHERE pool=? AND member=? AND device=? AND provider='codex'"
        ).get(key[0],member,device)
        this.db.prepare('DELETE FROM activity_reports WHERE pool=? AND label=? AND reset=? AND member=? AND device=?')
          .run(...key,member,device)
        this.db.prepare('DELETE FROM model_reference WHERE pool=? AND label=? AND reset=? AND member=? AND device=?')
          .run(...key,member,device)
        if (!r) {
          this.db.prepare('DELETE FROM estimates WHERE pool=? AND label=? AND reset=? AND member=? AND device=?')
            .run(...key, member, device)
          continue
        }
        const rows = this.rows(key, member)
        if (r.activity && (!r.activity.agent || (publishing && this.isAdmin(owner))) && !failed.has(id) &&
          windows.get(id).devices[device] === 100 && rows.every(x=>x.device===device && x.seen===now) &&
          rows.reduce((n,x)=>n+x.tokens,0) === r.tokens &&
          r.activity.models.every(x=>rows.some(y=>x.model===y.model && x.tokens<=y.tokens))) {
          this.db.prepare('INSERT INTO activity_reports VALUES (?,?,?,?,?,?,?)')
            .run(...key,member,device,now,JSON.stringify(r.activity))
        }
        if (r.reference && !failed.has(id) && windows.get(id).devices[device] === 100 &&
          rows.every(x => x.device === device && x.seen === now) && rows.reduce((n,x)=>n+x.tokens,0) === r.tokens) {
          this.db.prepare('INSERT INTO model_reference VALUES (?,?,?,?,?,?,?)').run(...key,member,device,now,JSON.stringify(r.reference))
        }
        const usable = !failed.has(id) && windows.get(id).devices[device] === 100 &&
          rows.every(x => x.device === device && x.seen === now && x.used !== null) &&
          rows.reduce((n, x) => n + x.tokens, 0) === r.tokens
        savedReports++
        if (r.points === null) missingPoints++
        else if (!usable) discardedPoints++
        this.db.prepare('INSERT OR REPLACE INTO estimates VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(...key, member, device, r.tokens, usable ? r.points : null, r.scale, r.meter, r.at, +r.partial, now)
      }
      this.db.prepare('DELETE FROM upload_issues WHERE member=? AND device=?').run(member, device)
      if (!payload.records.length) {
        this.db.prepare('INSERT INTO upload_issues VALUES (?,?,?)').run(member, device, payload.empty ?? 'unspecified')
        this.db.prepare('UPDATE estimates SET points=NULL,meter=NULL WHERE member=? AND device=? AND reset>?').run(member, device, now)
      }
      for (const ack of payload.ack ?? []) {
        if (ack.end <= now) continue
        const key = resolve(ack)
        if (accepted.has(JSON.stringify(key))) this.acknowledge(key, member, device, ack.version)
      }
      this.db.prepare('UPDATE devices SET lastSeen=? WHERE member=? AND device=?').run(now, member, device)
      const result = this.snapshot(member, device, now, requested)
      result.catalogV1 = true
      result.matchV1 = true
      result.activityV1 = true
      result.contacts = this.contacts(owner)
      // The operator can distinguish successful uploads from usable estimates.
      // Keep only aggregates in history and do not expose them in sync replies.
      this.db.prepare('INSERT OR REPLACE INTO sync_status VALUES (?,?,?,?,?,?,?,?)')
        .run(member, device, now, payload.records.length, receipt.accepted, receipt.expired, receipt.excluded, receipt.outdated)
      const bucket = Math.floor(now / SYNC_BUCKET_MS) * SYNC_BUCKET_MS
      this.addSyncHistory.run(bucket, member, device, payload.records.length,
        receipt.accepted, receipt.expired, receipt.excluded, receipt.outdated, savedReports, missingPoints, discardedPoints)
      this.pruneSyncHistory.run(bucket - SYNC_HISTORY_MS + SYNC_BUCKET_MS)
      if (rejected.length) result.rejected = rejected
      result.weightedV1 = true
      result.receipt = receipt
      result.roster = this.roster(owner)
      const targets = this.inviteTargets(owner, now)
      if (targets) result.inviteTargets = targets
      const quotas = this.quotas(owner)
      if (quotas) result.quotas = quotas
      if (this.isAdmin(owner)) {
        // The Hub has one administrator device. Remember exact canonical
        // windows, not timestamps: two packets can land in the same ms.
        // A roster-only request (for example to issue an invitation)
        // isn't a new counter upload and doesn't extend its freshness.
        if (payload.records.length) confirmed = new Set([...accepted].filter(id => !failed.has(id)))
        result.admin = true
        result.hermes = this.hermes.overview(now)
      }
      const names = this.names([
        member,
        ...result.contacts,
        ...result.roster.flatMap(p => p.members.map(m => m.member)),
        ...result.windows.flatMap(w => w.members.map(m => m.member)),
        ...(quotas ?? []).flatMap(q => Object.keys(q.caps)),
        ...(targets ?? []).map(t => t.member),
      ])
      if (Object.keys(names).length) result.names = names
      return result
    })
    // Publish only after commit. A restart requires a fresh sync before
    // giving away any of the administrator's current quota.
    if (confirmed) this.lastAdminReceipt = confirmed
    return reply
  }

  status() {
    const devices = this.db.prepare('SELECT member,device,revoked,lastSeen,token IS NOT NULL AS paired FROM devices').all()
    const plans = this.db.prepare('SELECT * FROM plans').all().map(r => ({pool:r.pool, config: JSON.parse(r.config)}))
    const windows = this.db.prepare('SELECT pool,label,reset,member,state FROM allocations WHERE reset>?').all(this.now())
      .map(r => ({ pool:r.pool, window:r.label, end:r.reset, member:r.member, ...JSON.parse(r.state) }))
    return {devices, plans, windows, sync: this.db.prepare('SELECT s.*,i.reason FROM sync_status s LEFT JOIN upload_issues i USING(member,device)').all()}
  }

  diagnostics(hours) {
    const now = this.now()
    const since = now - hours * 60 * 60_000
    const history = this.db.prepare('SELECT * FROM sync_history WHERE bucket>=? ORDER BY bucket DESC,member,device')
      .all(Math.floor(since / SYNC_BUCKET_MS) * SYNC_BUCKET_MS)
    const windows = this.db.prepare(`
      SELECT c.member,c.device,c.pool,c.label,c.reset,MAX(c.seen) AS seen,SUM(c.tokens) AS tokens,
        SUM(c.used IS NULL) AS records_without_usage,e.points,e.meter,e.partial,e.at AS meter_at,e.seen AS report_seen
      FROM counters c LEFT JOIN estimates e USING(pool,label,reset,member,device)
      WHERE c.reset>?
      GROUP BY c.pool,c.label,c.reset,c.member,c.device
      HAVING MAX(c.seen)>=?
      ORDER BY seen DESC,c.member,c.device
    `).all(now,since)
    return { now, history, windows }
  }
}
