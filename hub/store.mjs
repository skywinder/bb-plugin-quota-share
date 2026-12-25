import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fields, identifier, requireThat, split, totalUsed, validatePlan, validateSync, windowKey } from './model.mjs'

const digest = secret => createHash('sha256').update(secret).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
// An in-app invitation is valid only while its issuer's credential is current.
// CLI invitations retain their original format and can only pair an empty slot.
const issuedDigest = (issuer, code) => digest(issuer + ':' + code)
const FRESH = 120_000
const RESET_JITTER = 5_000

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

// Editing quotas is a separate authority. Sending invitations never implies it.
function quotaEditor({HUB_QUOTA_FROM: from}) {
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
    this.editor = quotaEditor(env)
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
      CREATE TABLE IF NOT EXISTS plans (pool TEXT PRIMARY KEY, config TEXT NOT NULL) STRICT;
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

  inviteTargets(caller, now) {
    if (!this.grant || !sameDevice(caller, this.grant.owner)) return undefined
    const plans = this.db.prepare('SELECT config FROM plans').all()
      .map(row => JSON.parse(row.config)).filter(plan => inPlan(plan, caller))
    const lookup = this.db.prepare(`
      SELECT token IS NOT NULL AS paired, revoked OR (token IS NULL AND lastSeen IS NOT NULL) AS unavailable,
        CASE WHEN invite IS NOT NULL AND expires>? THEN expires END AS pendingUntil
      FROM devices d WHERE member=? AND device=?
    `)
    const targets = []
    for (const target of this.grant.targets) {
      if (!plans.some(plan => inPlan(plan, target))) continue
      const row = lookup.get(now, target.member, target.device)
      if (!row?.unavailable) targets.push({...target, paired: !!row?.paired, pendingUntil: row?.pendingUntil ?? null})
    }
    return targets
  }

  // The editing device sees and changes member caps, never the device split.
  quotas(caller) {
    if (!this.editor || !sameDevice(caller, this.editor)) return undefined
    return this.db.prepare('SELECT pool,config FROM plans ORDER BY pool').all()
      .map(row => ({pool: row.pool, plan: JSON.parse(row.config)}))
      .filter(({plan}) => inPlan(plan, caller))
      .map(({pool, plan}) => ({pool, caps: Object.fromEntries(Object.entries(plan).map(([m, {cap}]) => [m, cap]))}))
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
      const plan = JSON.parse(this.db.prepare('SELECT config FROM plans WHERE pool=?').get(pool).config)
      for (const member of Object.keys(plan)) plan[member].cap = caps[member]
      this.plan(pool, plan)
      this.applyCaps(pool, plan)
      return {pool, caps}
    })
  }

  // An explicit edit also reaches an open window, but only when that is safe:
  // one device per member, no rebalance under way, everyone in touch right now
  // and the new caps still cover what is already spent. Any other window keeps
  // its frozen allocation until the next reset.
  applyCaps(pool, plan) {
    const windows = new Map()
    for (const row of this.db.prepare('SELECT label,reset,member,state FROM allocations WHERE pool=? AND reset>?').all(pool, this.now())) {
      const id = JSON.stringify([row.label, row.reset])
      if (!windows.has(id)) windows.set(id, {key: [pool, row.label, row.reset], members: []})
      windows.get(id).members.push({member: row.member, state: JSON.parse(row.state)})
    }
    for (const {key, members} of windows.values()) {
      const simple = members.length === Object.keys(plan).length && members.every(({member, state}) =>
        Object.hasOwn(plan, member) && !state.waiting && Object.keys(state.devices).length === 1)
      if (!simple) continue
      const reserved = members.map(({member, state}) => {
        const [device] = Object.keys(state.devices)
        const seat = this.db.prepare('SELECT token,lastSeen FROM devices WHERE member=? AND device=?').get(member, device)
        // A seat nobody ever connected cannot hold or spend an allowance.
        if (!seat?.token && !seat?.lastSeen) return plan[member].cap
        const rows = this.rows(key, member)
        const spent = rows.length && rows.every(r => r.seen >= this.now() - FRESH) ? totalUsed(rows) : null
        return spent === null ? Infinity : Math.max(plan[member].cap, spent)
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
      requireThat(this.grant.targets.some(t => sameDevice(t, payload)), 'forbidden', 403)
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
      if (cli) return {token, ...cli}
      const owner = this.grant?.owner
      const issuer = owner && this.db.prepare('SELECT token FROM devices WHERE member=? AND device=? AND revoked=0')
        .get(owner.member, owner.device)?.token
      requireThat(issuer, 'invalid_invite', 401)
      const seat = redeem.get(digest(token), now, issuedDigest(issuer, invite), now, 1)
      // Roll back the entire exchange if the operator withdrew the grant or plan.
      requireThat(seat && this.inviteTargets(owner, now).some(t => sameDevice(t, seat)), 'invalid_invite', 401)
      return {token, ...seat}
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
      const spent = totalUsed(records)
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

  snapshot(member, device, now, requested = new Map()) {
    const active = this.db.prepare('SELECT pool,label,reset,state FROM allocations WHERE member=? AND reset>? ORDER BY reset,pool,label').all(member, now)
    const windows = []
    for (const {pool, label: window, reset: end, state} of active) {
      const {cap, devices, grants, version} = JSON.parse(state)
      if (!Object.hasOwn(devices, device)) continue
      const key = [pool, window, end]
      const members = this.db.prepare('SELECT member,state FROM allocations WHERE pool=? AND label=? AND reset=? ORDER BY member')
        .all(...key).map(r => this.summary(key, r.member, JSON.parse(r.state).cap))
      // Peers match the response against their own exact provider timestamp.
      const localEnd = requested.get(JSON.stringify(key)) ?? end
      windows.push({pool, window, end: localEnd, members, cap, deviceShare: devices[device], allowance: grants[device], version})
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
      for (const r of payload.records) {
        if (r.end <= now) continue
        const key = resolve(r)
        const id = JSON.stringify(key)
        if (!windows.has(id)) windows.set(id, this.open(key, member, device))
        const state = windows.get(id)
        if (!state || !Object.hasOwn(state.devices, device)) continue
        if (!requested.has(id) || r.end === key[2]) requested.set(id, r.end)
        if (this.put.run(...key, member, device, r.model, r.seq, r.tokens, r.used, now).changes) accepted.add(id)
      }
      for (const ack of payload.ack ?? []) {
        if (ack.end <= now) continue
        const key = resolve(ack)
        if (accepted.has(JSON.stringify(key))) this.acknowledge(key, member, device, ack.version)
      }
      this.db.prepare('UPDATE devices SET lastSeen=? WHERE member=? AND device=?').run(now, member, device)
      const result = this.snapshot(member, device, now, requested)
      const targets = this.inviteTargets(owner, now)
      if (targets) result.inviteTargets = targets
      const quotas = this.quotas(owner)
      if (quotas) result.quotas = quotas
      return result
    })
  }

  status() {
    const devices = this.db.prepare('SELECT member,device,revoked,lastSeen,token IS NOT NULL AS paired FROM devices').all()
    const plans = this.db.prepare('SELECT * FROM plans').all().map(r => ({pool:r.pool, config: JSON.parse(r.config)}))
    const windows = this.db.prepare('SELECT pool,label,reset,member,state FROM allocations WHERE reset>?').all(this.now())
      .map(r => ({ pool:r.pool, window:r.label, end:r.reset, member:r.member, ...JSON.parse(r.state) }))
    return {devices, plans, windows}
  }
}
