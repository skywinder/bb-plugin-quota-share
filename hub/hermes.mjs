import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { displayName, fields, requireThat } from './model.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const secret = /^[A-Za-z0-9_-]{43}$/
const metric = /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,127}$/
// Older senders cannot edit a rejected pending batch. Scrub unsafe labels
// on receipt, preserving the event ID and provider-specific version suffix.
const label = value => value.includes('://') || (value.includes('@') && !/^[^@]+@(?:[0-9]{8}|[0-9]{3}|default)$/.test(value))
  ? 'unknown' : value
const uuid = /^[a-f0-9-]{36}$/
const day = 86_400_000
const buckets = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']
const columns = buckets.map(bucket => `coalesce(sum(${bucket}),0) AS ${bucket}`).join(',')
const total = 'sum(input+output+cacheRead+cacheWrite)'

export class HermesUsage {
  constructor(hub) {
    this.hub = hub
    this.db = hub.db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hermes_instances (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, invite TEXT UNIQUE, expires INTEGER,
        issuer TEXT NOT NULL,
        token TEXT UNIQUE, revoked INTEGER NOT NULL DEFAULT 0,
        lastSeen INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS hermes_usage (
        instance TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, provider TEXT NOT NULL,
        model TEXT NOT NULL, kind TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
        cacheRead INTEGER NOT NULL, cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL,
        PRIMARY KEY(instance,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS hermes_usage_at ON hermes_usage(instance,at);
    `)
    this.insert = this.db.prepare('INSERT INTO hermes_usage VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(instance,id) DO NOTHING')
  }

  admin(token) {
    requireThat(this.hub.isAdmin(this.hub.authenticate(token)), 'forbidden', 403)
  }

  invite(token, payload) {
    return this.hub.atomic(() => {
      this.admin(token)
      fields(payload, ['name'])
      requireThat(displayName(payload.name), 'invalid_name')
      const now = this.hub.now()
      this.db.prepare('DELETE FROM hermes_instances WHERE token IS NULL AND expires<=?').run(now)
      const code = randomBytes(32).toString('base64url')
      const expiresAt = now + 15 * 60_000
      this.db.prepare('INSERT INTO hermes_instances (id,name,invite,expires,issuer) VALUES (?,?,?,?,?)')
        .run(randomUUID(),payload.name,digest(code),expiresAt,digest(token))
      return {code,expiresAt}
    })
  }

  revoke(token, payload) {
    return this.hub.atomic(() => {
      this.admin(token)
      fields(payload, ['id'])
      requireThat(typeof payload.id === 'string' && uuid.test(payload.id), 'invalid_id')
      const row = this.db.prepare('SELECT token FROM hermes_instances WHERE id=?').get(payload.id)
      requireThat(row, 'unknown_instance', 404)
      if (row.token === null) this.db.prepare('DELETE FROM hermes_instances WHERE id=?').run(payload.id)
      else this.db.prepare('UPDATE hermes_instances SET revoked=1, invite=NULL WHERE id=?').run(payload.id)
      return {id:payload.id}
    })
  }

  // Check the original issuing device on every use, including downloads.
  // A recovered receipt requires the original invite AND the active
  // credential. Neither downloads nor a first join get an extended TTL.
  invitation(code, now, receiptKey = null) {
    requireThat(typeof code === 'string' && secret.test(code), 'invalid_invite', 403)
    return this.db.prepare(`SELECT h.* FROM hermes_instances h JOIN devices d ON d.token=h.issuer
      WHERE h.invite=? AND (h.expires>? OR h.token=?) AND h.revoked=0 AND d.revoked=0 AND d.member=? AND d.device=?`)
      .get(digest(code),now,receiptKey,this.hub.admin?.member ?? null,this.hub.admin?.device ?? null)
  }

  join(payload) {
    fields(payload, ['invite','token'])
    requireThat(typeof payload.invite === 'string' && secret.test(payload.invite) &&
      typeof payload.token === 'string' && secret.test(payload.token) && payload.invite !== payload.token, 'invalid_credentials')
    return this.hub.atomic(() => {
      const now = this.hub.now()
      const key = digest(payload.token)
      const row = this.invitation(payload.invite, now, key)
      requireThat(row && (row.token === null || row.token === key), 'invalid_invite', 403)
      if (!row.token) {
        requireThat(!this.db.prepare('SELECT 1 FROM hermes_instances WHERE token=?').get(key), 'invalid_credentials')
        this.db.prepare('UPDATE hermes_instances SET token=? WHERE id=?').run(key,row.id)
      }
      return {id:row.id,name:row.name}
    })
  }

  upload(token, payload) {
    fields(payload, ['events'])
    requireThat(Array.isArray(payload.events) && payload.events.length <= 100, 'invalid_batch')
    for (const event of payload.events) {
      fields(event, ['id','at','provider','model','kind',...buckets])
      requireThat(typeof event.id === 'string' && /^[a-f0-9]{64}$/.test(event.id) &&
        Number.isSafeInteger(event.at) && event.at > 0 &&
        typeof event.provider === 'string' && metric.test(event.provider) &&
        typeof event.model === 'string' && metric.test(event.model) &&
        (event.kind === 'main' || event.kind === 'auxiliary') &&
        buckets.every(key => Number.isSafeInteger(event[key]) && event[key] >= 0 && event[key] <= 1e10) &&
        event.input + event.output + event.cacheRead + event.cacheWrite > 0, 'invalid_event')
    }
    return this.hub.atomic(() => {
      const row = this.db.prepare('SELECT id FROM hermes_instances WHERE token=? AND revoked=0').get(digest(token))
      requireThat(row, 'unauthorized', 401)
      const now = this.hub.now()
      for (const event of payload.events)
        this.insert.run(row.id,event.id,Math.min(event.at,now),label(event.provider),label(event.model),event.kind,...buckets.map(key => event[key]))
      this.db.prepare('UPDATE hermes_instances SET lastSeen=? WHERE id=?').run(now,row.id)
      return {received:payload.events.length}
    })
  }

  // Rolling 7/30-day totals cross provider resets. Only the operator may
  // read model sums for the exact subscription interval, never event IDs.
  period(token, payload) {
    this.admin(token)
    fields(payload, ['id','start','at'])
    const {id,start,at} = payload
    requireThat(typeof id === 'string' && uuid.test(id) &&
      Number.isSafeInteger(start) && Number.isSafeInteger(at) && start > 0 &&
      at >= start && at - start <= 31 * day, 'invalid_period')
    requireThat(this.db.prepare('SELECT 1 FROM hermes_instances WHERE id=? AND token IS NOT NULL')
      .get(id), 'unknown_instance', 404)
    return this.db.prepare(`SELECT model,count(*) AS requests,${columns}
      FROM hermes_usage WHERE instance=? AND provider='openai-codex' AND at>=? AND at<=?
      GROUP BY model ORDER BY model`).all(id,start,at)
  }

  overview(now) {
    const instances = this.db.prepare(`SELECT id,name,lastSeen,revoked,
      CASE WHEN token IS NULL THEN expires END AS pendingUntil
      FROM hermes_instances WHERE token IS NOT NULL OR expires>?
      ORDER BY name COLLATE NOCASE,id`).all(now)
    const sums = this.db.prepare(`SELECT count(*) AS requests,${columns}
      FROM hermes_usage WHERE instance=? AND at>?`)
    const models = this.db.prepare(`SELECT provider,model,count(*) AS requests,${columns}
      FROM hermes_usage WHERE instance=? AND at>? GROUP BY provider,model
      ORDER BY ${total} DESC,provider,model LIMIT 13`)
    return instances.map(({revoked, ...row}) => {
      const latest = models.all(row.id,now - 30 * day)
      return {...row, revoked:!!revoked, week:sums.get(row.id,now - 7 * day),
        month:sums.get(row.id,now - 30 * day), models:latest.slice(0,12), moreModels:latest.length > 12}
    })
  }
}
