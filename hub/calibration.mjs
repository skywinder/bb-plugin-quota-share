// Display-only. An interval supplies a common conversion factor, not a
// separate rate for each person. A legacy device has only counts per model.
// Price its *increment* at the matching model's mean; never reprice its past.
const sum = xs => xs.reduce((a,b) => a+b,0)
const unnamed = name => ['unknown','auto','default','inherit'].includes(name.trim().toLowerCase())

export function sampleFor(members, reports, weights, publisher) {
  const source = weights.get(publisher)
  if (!source || reports.length !== members.length || !members.length) return
  const rates = new Map(source.models.filter(x=>!unnamed(x.model) && x.model !== "codex-auto-review").map(x=>[x.model,x.units/x.tokens]))
  const scope = [publisher,source.signature,source.agent?.key ?? null]
  const inputs = []
  let proxy = false
  const meter = reports[0].meter
  if (!(meter > 0)) return
  for (const m of members) {
    const r = reports.find(x=>x.member===m.member)
    if (!r || r.points != null || r.meter !== meter || !m.tokens) return
    const data = weights.get(m.member)
    if (data && (data.signature !== source.signature || (data.agent && data !== source))) return
    if (!data && r.scale !== reports.find(x=>x.member===publisher).scale) return
    const rows = data?.models ?? m.models
    const counts = new Map(m.models.map(x=>[x.model,x.tokens]))
    if (rows.some(x=>x.tokens > (counts.get(x.model) ?? 0))) return
    const priced = rows.filter(x=>!unnamed(x.model) && (data || rates.has(x.model)))
    if (!priced.length) return
    proxy ||= !data
    scope.push([m.member,m.cap,r.device,!!data])
    inputs.push({
      parts:priced.map(x=>[x.model,data ? x.units : x.tokens,data ? 1 : rates.get(x.model)]),
      missing:data ? data.unpriced : m.tokens-sum(priced.map(x=>x.tokens)),
    })
  }
  if (source.agent) inputs.push({parts:[['agent',source.agent.units,1]],missing:0})
  return {scope:JSON.stringify(scope),at:Math.max(...reports.map(r=>r.at)),meter,inputs,proxy}
}

export function advance(previous, sample) {
  const {scope,at,meter,inputs} = sample
  // The first observation only sets relative shares. Keep this baseline
  // distinct from observed changes, including across server restarts.
  const old = previous?.scope === scope ? previous : undefined
  if (old && (at < old.last || meter < old.meter)) return
  // Direct weights are in TEMP storage. On restart the meter can be
  // readable before the guest has uploaded its weights again. Do not
  // replace that seat's direct checkpoint with a legacy proxy.
  if (!old && previous && sample.proxy) {
    const prior = JSON.parse(previous.scope).slice(3)
    const seats = JSON.parse(scope).slice(3)
    if (seats.some(([member,,device,direct]) => !direct && prior.some(
      ([id,,source,priced]) => priced && id === member && device === source))) return
  }
  let gap = old && at-old.last > 30*60_000
  // The first flat poll after a gap anchors new counters. Otherwise
  // keep accumulating work until the meter actually moves.
  if (old && meter === old.meter && !gap) return at > old.last ? {...old,last:at} : old
  const work = inputs.map(({parts,missing},i) => {
    const before = old?.inputs[i]
    if (before && missing !== before.missing) gap = true
    const prior = new Map(before?.parts.map(([model,n])=>[model,n]))
    const delta = sum(parts.map(([model,n,rate])=>{
      const last = prior.get(model) ?? 0
      prior.delete(model)
      if (n < last) gap = true
      return (n-last)*rate
    }))
    if (prior.size) gap = true
    return delta
  })
  const units = sum(work)
  if (!Number.isFinite(units)) return
  const change = meter-(old?.meter ?? 0)
  // Do not turn a jump with no attributable work into a charge. Re-anchor
  // after the gap so those counters cannot be used again on the next tick.
  const usable = !gap && units>0
  const shares = work.map((n,i)=>(old?.shares[i] ?? 0)+(usable ? change*(n/units) : 0))
  if (shares.some(x=>!Number.isFinite(x) || x<=0) || sum(shares)>meter+1e-8) return
  return {scope,at,last:at,meter,inputs,shares,observed:(old?.observed ?? 0)+(old && usable ? change : 0)}
}
