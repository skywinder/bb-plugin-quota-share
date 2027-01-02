export class HubError extends Error {
  constructor(code, status = 400) {
    super(code)
    this.status = status
  }
}

export function requireThat(ok, code = 'invalid_request', status = 400) {
  if (!ok) throw new HubError(code, status)
}

export function identifier(s) {
  requireThat(typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(s), 'invalid_id')
  return s
}

function plain(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function fields(obj, names) {
  requireThat(plain(obj) && Object.keys(obj).length === names.length && names.every(k => Object.hasOwn(obj, k)), 'unexpected_fields')
}

function percent(n) {
  return Number.isFinite(n) && n >= 0 && n <= 100
}

function basisPoints(n) {
  requireThat(percent(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-8, 'invalid_percentage')
  return Math.round(n * 100)
}

export function validatePlan(plan) {
  requireThat(plain(plan) && Object.keys(plan).length > 0, 'empty_plan')
  let total = 0
  for (const [member, item] of Object.entries(plan)) {
    identifier(member)
    fields(item, ['cap', 'devices'])
    total += basisPoints(item.cap)
    requireThat(plain(item.devices), 'missing_devices')
    let sum = 0
    for (const [device, share] of Object.entries(item.devices)) {
      identifier(device)
      sum += basisPoints(share)
    }
    requireThat(sum === 10000, 'device_shares_must_sum_to_100')
  }
  requireThat(total <= 10000, 'member_caps_exceed_100')
}

function label(s, maxLength) {
  return typeof s === 'string' && s.length > 0 && s.length <= maxLength && s.trim() === s && !/[\u0000-\u001f\u007f-\u009f]/.test(s)
}

export function displayName(s) {
  return label(s, 40) && !/[\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(s)
}

export function windowKey(item) {
  identifier(item.pool)
  requireThat(label(item.window, 100), 'invalid_window')
  requireThat(Number.isSafeInteger(item.end) && item.end > 0, 'invalid_reset')
  return [item.pool, item.window, item.end]
}

export function validateSync(payload) {
  fields(payload, ['records', ...['ack', 'reports', 'empty','catalog'].filter(k => Object.hasOwn(payload ?? {}, k))])
  const {records, ack = []} = payload
  requireThat(Array.isArray(records) && records.length <= 2048 && Array.isArray(ack) && ack.length <= 2048, 'invalid_batch')
  if (Object.hasOwn(payload, 'catalog')) {
    requireThat(Array.isArray(payload.catalog) && payload.catalog.length <= 128)
    for (const item of payload.catalog) {
      fields(item, ['pool','provider',...['email','match'].filter(k => Object.hasOwn(item ?? {}, k))])
      identifier(item.pool)
      identifier(item.provider)
      if (Object.hasOwn(item,'match')) requireThat(typeof item.match === 'string' && /^[a-f0-9]{64}$/.test(item.match))
      if (Object.hasOwn(item,'email')) requireThat(label(item.email,254) && /^[^\s@\p{C}]+@[^\s@\p{C}]+$/u.test(item.email))
    }
  }
  if (Object.hasOwn(payload, 'empty'))
    requireThat(!records.length && ['no-windows','share-off','no-reset','idle','consent','changed'].includes(payload.empty), 'invalid_reason')
  if (Object.hasOwn(payload, 'reports')) {
    requireThat(Array.isArray(payload.reports) && payload.reports.length <= records.length, 'invalid_reports')
    for (const r of payload.reports) {
      fields(r, ['pool','window','end','tokens','points','scale','meter','at','partial',...['reference','activity'].filter(k=>Object.hasOwn(r ?? {},k))])
      if (Object.hasOwn(r,'activity')) {
        const a = r.activity
        const validKey = k => typeof k === 'string' && /^[a-f0-9]{16}$/.test(k)
        const positive = n => Number.isFinite(n) && n>0 && n<=1e12
        fields(a,['signature','models','unpriced',...(Object.hasOwn(a ?? {},'agent') ? ['agent'] : [])])
        requireThat(r.points === null && r.partial === true && validKey(a.signature) &&
          Number.isSafeInteger(a.unpriced) && a.unpriced >= 0 && a.unpriced <= r.tokens &&
          Array.isArray(a.models) && a.models.length && a.models.length <= 512,'invalid_activity')
        if (Object.hasOwn(a,'agent')) {
          fields(a.agent,['key','units'])
          requireThat(validKey(a.agent.key) && positive(a.agent.units),'invalid_activity')
        }
        const names = new Set()
        for (const x of a.models) {
          fields(x,['model','tokens','units'])
          requireThat(label(x.model,128) && !names.has(x.model) && positive(x.units) &&
            Number.isSafeInteger(x.tokens) && x.tokens>0,'invalid_activity')
          names.add(x.model)
        }
      }
      if (Object.hasOwn(r,'reference')) {
        requireThat(r.points === null && r.partial === true && Array.isArray(r.reference) &&
          r.reference.length && r.reference.length <= 512, 'invalid_reference')
        const models = new Set()
        for (const row of r.reference) {
          fields(row,['model','points','tokens'])
          requireThat(label(row.model,128) && !models.has(row.model) && percent(row.points) && row.points>0 &&
            Number.isSafeInteger(row.tokens) && row.tokens>0,'invalid_reference')
          models.add(row.model)
        }
      }
      windowKey(r)
      requireThat(Number.isSafeInteger(r.tokens) && r.tokens >= 0 && Number.isSafeInteger(r.at) && r.at >= 0 &&
        (r.points === null || (Number.isFinite(r.points) && r.points >= 0 && r.points <= 1e12)) &&
        typeof r.scale === 'string' && /^[0-9a-f]{16}$/.test(r.scale) &&
        (r.meter === null || percent(r.meter)) && typeof r.partial === 'boolean', 'invalid_report')
    }
  }
  for (const r of records) {
    fields(r, ['pool', 'window', 'end', 'model', 'seq', 'tokens', 'used', ...(Object.hasOwn(r ?? {}, 'match') ? ['match'] : [])])
    if (Object.hasOwn(r,'match')) requireThat(typeof r.match === 'string' && /^[a-f0-9]{64}$/.test(r.match))
    windowKey(r)
    requireThat(label(r.model, 128), 'invalid_model')
    requireThat(Number.isSafeInteger(r.seq) && r.seq >= 0 && Number.isSafeInteger(r.tokens) && r.tokens >= 0, 'invalid_counter')
    requireThat(r.used === null || percent(r.used), 'invalid_usage')
  }
  for (const a of ack) {
    fields(a, ['pool', 'window', 'end', 'version'])
    windowKey(a)
    requireThat(Number.isSafeInteger(a.version) && a.version >= 0, 'invalid_version')
  }
}

export function totalUsed(rows) {
  if (rows.some(r => r.used === null)) return null
  return Math.min(100, rows.reduce((sum, r) => sum + (r.used ?? 0), 0))
}

// All grants are absolute ceilings for the current period, not top-ups.
// Split only the unspent remainder. Integer arithmetic bounds rounding drift.
export function split(cap, devices, spent = {}) {
  const units = 1_000_000
  const names = Object.keys(devices).sort()
  const base = names.map(id => Math.ceil((spent[id] ?? 0) * units))
  const remaining = Math.max(0, Math.round(cap * units) - base.reduce((a, b) => a + b, 0))
  let cumulative = 0
  let allocated = 0
  return Object.fromEntries(names.map((id, i) => {
    cumulative += basisPoints(devices[id])
    const next = Math.floor(remaining * cumulative / 10000)
    const allowance = Math.min(100, (base[i] + next - allocated) / units)
    allocated = next
    return [id, allowance]
  }))
}
