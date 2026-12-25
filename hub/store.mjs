import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { HubError, displayName, fields, identifier, requireThat, split, totalUsed, validatePlan, validateSync, windowKey } from './model.mjs'

const digest = secret => createHash('sha256').update(secret).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
// An in-app invitation is valid only while its issuer's credential is current.
// CLI invitations retain their original format and can only pair an empty slot.
const issuedDigest = (issuer, code) => digest(issuer + ':' + code)
const FRESH = 120_000
const RESET_JITTER = 5_000
const NEW_DEVICE = 'bb'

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
      CREATE TABLE IF NOT EXISTS upload_issues (
        member TEXT, device TEXT, reason TEXT NOT NULL, PRIMARY KEY(member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS estimates (
        pool TEXT, label TEXT, reset INTEGER, member TEXT, device TEXT,
        tokens INTEGER, points REAL, scale TEXT, meter REAL, at INTEGER, partial INTEGER, seen INTEGER,
        PRIMARY KEY(pool,label,reset,member,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS plans (pool TEXT PRIMARY KEY, config TEXT NOT NULL) STRICT;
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
    const plans = this.db.prepare('SELECT config FROM plans ORDER BY pool').all()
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
      pools.push({pool, members})
    }
    return pools
  }

  // Whoever may edit quotas sees and changes member caps, never the device split.
  quotas(caller) {
    if (!this.isAdmin(caller) && !(this.editor && sameDevice(caller, this.editor))) return undefined
    return this.db.prepare('SELECT pool,config FROM plans ORDER BY pool').all()
      .map(row => ({pool: row.pool, plan: JSON.parse(row.config)}))
      .filter(({plan}) => inPlan(plan, caller))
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
    return {token, ...seat, weightedV1: true}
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
    if (sum && !meter) return missing('waiting')
    const factor = sum ? Math.min(1, meter / sum) : 1
    for (const m of active) m.used = byMember.get(m.member).points * factor
    return {split: partial ? 'partial' : 'weighted'}
  }

  usage(key, now) {
    const members = this.db.prepare('SELECT member,state FROM allocations WHERE pool=? AND label=? AND reset=? ORDER BY member')
      .all(...key).map(r => this.summary(key, r.member, JSON.parse(r.state).cap))
    return {members, ...this.apportion(key, members, now)}
  }

  snapshot(member, device, now, requested = new Map()) {
    const active = this.db.prepare('SELECT pool,label,reset,state FROM allocations WHERE member=? AND reset>? ORDER BY reset,pool,label').all(member, now)
    const windows = []
    for (const {pool, label: window, reset: end, state} of active) {
      const {cap, devices, grants, version} = JSON.parse(state)
      if (!Object.hasOwn(devices, device)) continue
      const key = [pool, window, end]
      // Peers match the response against their own exact provider timestamp.
      const localEnd = requested.get(JSON.stringify(key)) ?? end
      windows.push({pool, window, end: localEnd, ...this.usage(key, now), cap, deviceShare: devices[device], allowance: grants[device], version})
    }
    return {member, device, windows}
  }

  sync(token, payload) {
    return this.atomic(() => {
      const owner = this.authenticate(token)
      const {member, device} = owner
      validateSync(payload)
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
          // Multiple candidates leave the exact key untouched.
          if (matches.length === 1) key[2] = matches[0].reset
          resolved.set(id, key)
        }
        return resolved.get(id)
      }
      for (const [index, r] of payload.records.entries()) {
        if (r.end <= now) { receipt.expired++; continue }
        const key = resolve(r)
        const id = JSON.stringify(key)
        if (!windows.has(id)) windows.set(id, this.open(key, member, device))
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
      for (const id of accepted) {
        const key = JSON.parse(id)
        const r = reports.get(id)
        if (!r) {
          this.db.prepare('DELETE FROM estimates WHERE pool=? AND label=? AND reset=? AND member=? AND device=?')
            .run(...key, member, device)
          continue
        }
        const rows = this.rows(key, member)
        const usable = !failed.has(id) && windows.get(id).devices[device] === 100 &&
          rows.every(x => x.device === device && x.seen === now && x.used !== null) &&
          rows.reduce((n, x) => n + x.tokens, 0) === r.tokens
        this.db.prepare('INSERT OR REPLACE INTO estimates VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(...key, member, device, r.tokens, usable ? r.points : null, r.scale, r.meter, r.at, +r.partial, now)
      }
      this.db.prepare('DELETE FROM upload_issues WHERE member=? AND device=?').run(member, device)
      if (!payload.records.length) {
        this.db.prepare('INSERT INTO upload_issues VALUES (?,?,?)').run(member, device, payload.empty ?? 'unspecified')
        this.db.prepare('UPDATE estimates SET points=NULL WHERE member=? AND device=? AND reset>?').run(member, device, now)
      }
      for (const ack of payload.ack ?? []) {
        if (ack.end <= now) continue
        const key = resolve(ack)
        if (accepted.has(JSON.stringify(key))) this.acknowledge(key, member, device, ack.version)
      }
      this.db.prepare('UPDATE devices SET lastSeen=? WHERE member=? AND device=?').run(now, member, device)
      const result = this.snapshot(member, device, now, requested)
      // Keep only the latest packet counts for the local operator. No request
      // bodies, unknown pool names or other devices' diagnostics go to peers.
      this.db.prepare('INSERT OR REPLACE INTO sync_status VALUES (?,?,?,?,?,?,?,?)')
        .run(member, device, now, payload.records.length, receipt.accepted, receipt.expired, receipt.excluded, receipt.outdated)
      if (rejected.length) result.rejected = rejected
      result.weightedV1 = true
      result.receipt = receipt
      result.roster = this.roster(owner)
      const targets = this.inviteTargets(owner, now)
      if (targets) result.inviteTargets = targets
      const quotas = this.quotas(owner)
      if (quotas) result.quotas = quotas
      if (this.isAdmin({member, device})) result.admin = true
      const names = this.names([
        member,
        ...result.roster.flatMap(p => p.members.map(m => m.member)),
        ...result.windows.flatMap(w => w.members.map(m => m.member)),
        ...(quotas ?? []).flatMap(q => Object.keys(q.caps)),
        ...(targets ?? []).map(t => t.member),
      ])
      if (Object.keys(names).length) result.names = names
      return result
    })
  }

  status() {
    const devices = this.db.prepare('SELECT member,device,revoked,lastSeen,token IS NOT NULL AS paired FROM devices').all()
    const plans = this.db.prepare('SELECT * FROM plans').all().map(r => ({pool:r.pool, config: JSON.parse(r.config)}))
    const windows = this.db.prepare('SELECT pool,label,reset,member,state FROM allocations WHERE reset>?').all(this.now())
      .map(r => ({ pool:r.pool, window:r.label, end:r.reset, member:r.member, ...JSON.parse(r.state) }))
    return {devices, plans, windows, sync: this.db.prepare('SELECT s.*,i.reason FROM sync_status s LEFT JOIN upload_issues i USING(member,device)').all()}
  }
}
