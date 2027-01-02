import type { Ledger, LocalWindow } from "./ledger.js";

export type AutoEstimate = {
  method: "plan" | "observed";
  used: number;
  unitsPerPoint: number;
  samples: number;
  points: number;
  reliable: boolean;
  byModel: Record<string, number>;
};

import { weightedUnits, weightSignature } from "./weights.js";
export { weightedUnits } from "./weights.js";

function median(numbers: number[]) {
  if (!numbers.length) return 0;
  const a = numbers.slice().sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 === 1 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

const minute = 60_000;
function prior(w: LocalWindow, plan: string) {
  if (w.end === null) return null;
  let weekly: number;
  if (/codex|openai/i.test(w.provider))
    weekly = /pro|200/i.test(plan) ? 400 : /business|team/i.test(plan) ? 120 : 50;
  else if (/gemini|antigravity/i.test(w.provider)) weekly = /ultra/i.test(plan) ? 200 : 60;
  else if (/claude/i.test(w.provider))
    weekly = /20x|max\s*20|200/i.test(plan) ? 500 : /5x|max|100/i.test(plan) ? 180 : 45;
  else return null;
  switch ((w.end - w.start) / (60 * minute)) {
    case 5:
      return Math.max(5, Math.round(weekly * 0.12));
    case 24:
      return Math.max(10, Math.round(weekly * 0.25));
    case 168:
      return weekly;
    default:
      return null;
  }
}

// A shared plan has a stable scale even when this particular poll cannot
// price its activity. The scale alone is never evidence of a percentage.
export function sharedPlanRate(w: LocalWindow, planLabel: string | null) {
  const allowance = prior(w, (planLabel ?? "").toLowerCase().trim());
  return allowance == null ? undefined : allowance / 100;
}

// Independent local estimate. Only the aggregate can be shared with consent.
// A shared meter is not a training target for the plan rate or the guard.
export function localShare(w: LocalWindow, plan: string, fallback: AutoEstimate | null) {
  return localReading(w, plan, fallback)?.used;
}

export function localReading(
  w: LocalWindow,
  plan: string,
  fallback: AutoEstimate | null,
): { used: number; points?: Map<number, number> } | undefined {
  const { meterCosts, total, asOf, end, mac } = w;
  if (
    !asOf ||
    !end ||
    asOf < w.start ||
    asOf >= end ||
    !total ||
    total > 100 ||
    total < 0 ||
    w.stale ||
    w.inactive ||
    w.incomplete ||
    w.approximateStart ||
    !w.tokens ||
    (mac && (!mac.checkedAt || mac.checkedAt !== asOf))
  )
    return;
  if (!meterCosts?.size) {
    // A missing map is normal on BB-only windows, but not evidence that a
    // configured desktop scan has completed. Never fill a calibration gap.
    if (!meterCosts && (mac || w.policy.shareCalibrated || w.policy.includeDesktop)) return;
    // Without per-step readings, only show an unclipped plan estimate.
    if (fallback && fallback.used > 0 && fallback.used < total) return { used: fallback.used };
    return;
  }
  return bandShare(w, plan, meterCosts);
}

// Only display estimates may use a verified subset when the ledger has gaps. Keep
// localShare's completeness checks intact for calibration and Hub reports.
export function bandShare(
  w: LocalWindow,
  plan: string,
  meterCosts: ReadonlyMap<number, number>,
  gaps?: LocalWindow["verifiedCosts"],
) {
  const { total } = w;
  if (!total || total < 0 || total > 100) return;
  const allowance = prior(w, plan);
  if (!allowance) return;
  // A step recorded at k% is evidence for the band [k, k+1). Never carry
  // excess work across a tick or assign a gap to the first step after idle.
  // Use only interior, completed bands for a robust local rate. Concurrent
  // usage can lower observed cost per point, so keep the plan rate as a floor.
  const samples: number[] = [];
  for (const [k, cost] of meterCosts) {
    // A native step can precede the next provider poll by one tick.
    // It cannot invalidate older completed bands in the display subtotal.
    if (gaps && k > total && k <= total + 1) continue;
    if (k > total) return;
    if (gaps?.unlocated || gaps?.incomplete.has(k)) continue;
    if (k + 1 <= total && meterCosts.has(k - 1) && meterCosts.has(k + 1)) samples.push(cost);
  }
  const rate = Math.max(allowance / 100, samples.length >= 5 ? median(samples) : 0);
  let used = 0;
  const points = new Map<number, number>();
  for (const [k, cost] of meterCosts) {
    // Only the partial panel estimate waits for the next whole tick.
    if (gaps && k + 1 > total) continue;
    const part = Math.min(1, total - k, cost / rate);
    if (part > 0) points.set(k, part);
    used += part;
  }
  if (used > 0 && used <= total) return { used, points };
}

type Pair = {
  at: number;
  cost: number;
  points: number;
  elapsed: number;
  model: string;
};
type Observation = {
  cursor: number;
  polledAt: number;
  discard: boolean;
  signature: string;
  id: string;
  at: number;
  total: number;
  cost: number;
  pairs: Pair[];
  uncertainUntil: number;
};

export function autoEstimate(
  ledger: Ledger,
  w: LocalWindow,
  planLabel: string | null,
  learn: boolean,
): AutoEstimate | null {
  const { asOf: at, total, end } = w;
  // One bounded history per subscription and window type. Carry rates across
  // resets, but never create a sample from opposite sides of a reset.
  const key =
    (w.mac?.checkedAt ? "mac-auto:v1:" : "auto:v1:") +
    JSON.stringify([w.subscription, w.budgetKey ?? w.label, w.group]);
  // An incomplete poll must not become part of a later apparently clean pair.
  // Invalidate only the pending baseline, retaining previously valid rates.
  function skip() {
    if (learn && at) {
      const open = ledger.get<Observation>(key);
      if (open?.id === w.id && at > (open.polledAt ?? open.at)) {
        ledger.set(key, {
          ...open,
          polledAt: at,
          discard: true,
          uncertainUntil: at + 15 * minute,
        });
      }
    }
    return null;
  }

  if (
    !at ||
    total === null ||
    !Number.isFinite(total) ||
    total < 0 ||
    total > 100 ||
    end === null ||
    at < w.start ||
    at >= end ||
    w.stale ||
    w.incomplete ||
    w.approximateStart ||
    (w.policy.pool ? learn || w.deviceShare !== 100 : w.shared) ||
    w.policy.automatic === false ||
    (w.budget ?? w.policy.budget) ||
    w.source === "budget" ||
    w.sessions.some((r) => r.last > at)
  )
    return skip();

  const plan = (planLabel ?? "").toLowerCase().trim();
  const allowance = prior(w, plan);
  if (!allowance) return skip();
  const byModel: Record<string, number> = Object.create(null);
  let cost = 0;
  for (const row of w.models) {
    // The native log includes automatic reviews. There is no known quota
    // rate for those steps. Keep their raw count out of the generic GPT rate.
    if (w.mac && row.model === "codex-auto-review" && !w.policy.modelWeights?.[row.model]) continue;
    const n = weightedUnits(row, w.policy.weights, w.policy.modelWeights);
    if (n === null || !Number.isFinite(n) || n < 0) return skip();
    cost += n;
    byModel[row.model] = n;
  }

  if (w.mac && !Object.keys(byModel).length) return skip();
  const complete =
    !w.mac?.checkedAt || (w.mac.checkedAt === at && w.mac.status === "ready" && !w.mac.skipped);
  const signature = JSON.stringify([plan, allowance, weightSignature(w.policy)]);
  const saved = ledger.get<Observation>(key);
  const prev = saved?.signature === signature ? saved : undefined;
  const lastPoll = prev?.polledAt ?? prev?.at;
  if (lastPoll !== undefined && at < lastPoll) return null;
  let pairs = prev?.pairs.filter((x) => at - x.at <= 28 * 24 * 60 * minute) ?? [];
  let uncertainUntil = prev?.uncertainUntil ?? 0;
  if (learn && !complete) skip();
  if (learn && complete && (lastPoll === undefined || at > lastPoll)) {
    let keep = false,
      discard = false;
    if (prev && prev.id === w.id) {
      const elapsed = at - prev.at,
        points = total - prev.total,
        delta = cost - prev.cost;
      // Sessions are grouped by thread, provider session and model. Count
      // only models that actually changed since the opening observation.
      const active = new Set(w.sessions.filter((s) => s.last > prev.at).map((s) => s.model));
      const overlap = ledger.db
        .prepare("SELECT 1 FROM aq_events WHERE rowid>? AND (sub IS NULL OR (sub=? AND at<=?)) LIMIT 1")
        .get(prev.cursor, w.subscription, prev.at);
      const relative = points > 0 ? (delta * 100) / (points * allowance) : 0;
      // Long continuous work can stay below a whole point. Do not bridge a
      // sleep, an outage or an interval whose activity cannot be isolated.
      const clean =
        !prev.discard &&
        !overlap &&
        elapsed <= 45 * minute &&
        at - (prev.polledAt ?? prev.at) <= 5 * minute &&
        active.size === 1 &&
        delta > 0;
      if (points === 0 && (prev.discard || delta !== 0 || overlap || active.size > 0)) {
        // The provider may round to whole points. Retain the opening cost,
        // timestamp and cursor through intervening local work and idle polls.
        // If the interval becomes invalid, discard its entire next tick,
        // including any clean-looking tail after the contamination.
        keep = clean;
        discard = !clean;
        if (discard) uncertainUntil = at + 15 * minute;
      } else if (
        clean &&
        points >= 0.5 &&
        points <= 10 &&
        elapsed >= 15_000 &&
        relative >= 0.05 &&
        relative <= 20
      ) {
        const center = median(pairs.map((p) => p.cost / p.points));
        const sampleRate = delta / points;
        if (pairs.length >= 2 && (sampleRate < center / 3 || sampleRate > 3 * center))
          uncertainUntil = at + 15 * minute;
        else pairs = [...pairs, { at, cost: delta, points, elapsed, model: [...active][0] }].slice(-20);
      } else if (points !== 0) {
        uncertainUntil = at + 15 * minute;
      }
    }
    const opening =
      keep && prev
        ? prev
        : {
            id: w.id,
            at,
            total,
            cost,
            signature,
            cursor: (
              ledger.db.prepare("SELECT COALESCE(MAX(rowid),0) AS cursor FROM aq_events").get() as {
                cursor: number;
              }
            ).cursor,
          };
    ledger.set(key, {
      ...opening,
      polledAt: at,
      discard,
      pairs,
      uncertainUntil,
    } satisfies Observation);
  }
  const samples = pairs.length;
  const points = pairs.reduce((sum, p) => sum + p.points, 0);
  const rates = pairs.map((p) => p.cost / p.points);
  const consistent = samples >= 3 && points >= 3 && Math.max(...rates) <= 2 * Math.min(...rates);
  // One sustained +3 point sample can guide the display, never a default stop.
  // A private learned rate cannot be compared with a peer's plan rate.
  const observed =
    !w.policy.pool && (consistent || (samples === 1 && points >= 3 && pairs[0].elapsed >= 15 * minute));
  const covered = w.models.every((row) => pairs.some((sample) => sample.model === row.model));
  const rate = observed ? median(rates) : allowance / 100;
  // Positive local work and a still-zero provider meter give no
  // attributable share yet. Never claim a measured zero or stop on it.
  if (cost > 0 && total === 0) return null;
  // An over-meter model price cannot explain a multi-member split.
  // A confirmed sole seat still needs its capped local estimate for an
  // explicit "Pause anyway" policy, including the first poll after restart.
  const soleSeat = w.shared && w.members.length === 1;
  if (w.provider === "codex" && w.policy.pool && !soleSeat && !w.mac && cost / rate > total) return null;
  const used = Math.min(total, cost / rate);
  for (const model of Object.keys(byModel)) byModel[model] = cost ? (byModel[model] * used) / cost : 0;
  return {
    method: observed ? "observed" : "plan",
    used,
    unitsPerPoint: rate,
    samples,
    points,
    reliable: complete && consistent && covered && at >= uncertainUntil && cost > 0 && cost / rate <= total,
    byModel,
  };
}
