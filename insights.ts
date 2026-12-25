import type { QuotaWindow, Stat } from "./types.js";
import { units, type Ledger, type LocalWindow } from "./ledger.js";
import { personalForecast } from "./personal.js";
import { autoEstimate, weightedUnits } from "./estimate.js";

// A linear projection of provider-wide consumption. Only the provider's clock
// and a dated, recognizable window are suitable for this calculation.
export function forecast(w: QuotaWindow): QuotaWindow["forecast"] {
  if (
    w.stale ||
    w.approximateStart ||
    !w.end ||
    !w.asOf ||
    w.asOf >= w.end ||
    !w.total ||
    w.total < 1 ||
    w.asOf - w.start < 15 * 60_000
  )
    return;
  const duration = (w.end - w.start) / 3600_000;
  if (![5, 24, 168].some((h) => Math.abs(h - duration) < 0.001)) return;
  const perHour = w.total / ((w.asOf - w.start) / 3600_000);
  const projected = perHour * duration;
  return {
    perHour,
    projected,
    exhaustion: projected >= 100 ? Math.round(w.start + (3600_000 * 100) / perHour) : null,
  };
}

export function withInsights(
  ledger: Ledger,
  w: LocalWindow,
  learn = false,
  previous?: LocalWindow,
  since?: number,
  forUpload = false,
): LocalWindow {
  // Never replace a manual rate, even one covering only part of the traffic.
  // With exactly one device the local spend is also the member spend.
  // Only reuse local weights/rates. A shared meter cannot teach attribution.
  const inPool = !!w.policy.pool;
  const canEstimate =
    w.policy.automatic !== false &&
    (inPool ? w.deviceShare === 100 : !w.shared) &&
    !w.budget &&
    w.source === "unknown" &&
    !w.calibrating &&
    !Object.values(w.contributions).some((x) => x != null);
  let estimate = canEstimate
    ? autoEstimate(
        ledger,
        w,
        ledger.find(w.subscription)?.planLabel ?? null,
        learn && !inPool && (!w.mac || !!w.mac.checkedAt),
      )
    : null;
  // Upload the raw local model contributions, never feed an allocation back
  // into the next round. Only a matching Hub result can drive a shared hold.
  if (!forUpload && inPool && canEstimate && (!w.shared || w.members.length > 1)) {
    if (
      estimate &&
      w.reportRate === estimate.unitsPerPoint &&
      w.reported != null &&
      (w.split === "weighted" || w.split === "partial")
    ) {
      const factor = estimate.used ? w.reported / estimate.used : 0;
      for (const model of Object.keys(estimate.byModel)) estimate.byModel[model] *= factor;
      estimate = { ...estimate, used: w.reported, reliable: false };
    } else {
      estimate = null;
      w = {
        ...w,
        used: null,
        personalUsed: null,
        split: w.split === "incompatible" ? w.split : "waiting",
        members: w.members.map((m) => ({
          ...m,
          used: null,
          ...(m.used != null &&
            (w.split === "weighted" || w.split === "partial") && { previousShare: m.used }),
        })),
      };
    }
  }
  // Live BB rejects own properties set to undefined, even for optional fields.
  const projection = forecast(w);
  let info: LocalWindow = { ...w, ...(projection && { forecast: projection }) };
  // Only a complete, dated zero report with a known rate is comparable.
  if (
    estimate &&
    (w.tokens > 0 ||
      (inPool && !w.mac?.skipped && (!w.mac || w.mac.status === "ready") && (forUpload || w.reported === 0)))
  ) {
    const { method, used, samples, points, reliable } = estimate;
    const pause = w.policy.autoPause ?? "observed";
    const stop = w.policy.enabled && (pause === "always" || (pause === "observed" && reliable));
    info = {
      ...info,
      source: "automatic",
      estimate: {
        method,
        samples,
        points,
        reliable,
        unitsPerPoint: estimate.unitsPerPoint,
      },
      contributions: estimate.byModel,
      used,
      personalUsed: used,
      blocked: w.blocked || (stop && used + 1e-9 >= Math.min(w.allowance, w.cap)),
    };
  }
  // A confirmed shared hold survives an in-flight poll or missing peer.
  // Never expose the old percentage as a new measurement in this state.
  if (
    inPool &&
    !forUpload &&
    (!estimate || w.split === "partial") &&
    canEstimate &&
    !w.inactive &&
    previous?.id === w.id &&
    previous.blocked &&
    previous.source === "automatic" &&
    previous.cap === w.cap &&
    previous.allowance === w.allowance &&
    JSON.stringify(previous.policy) === JSON.stringify(w.policy)
  ) {
    info.source = "automatic";
    info.blocked = true;
    info.stale = true;
  }
  // A token delta can precede the next provider reading. Never release an
  // already queued automatic hold in that gap or apply it after a policy edit.
  if (
    canEstimate &&
    !estimate &&
    !inPool &&
    previous?.id === w.id &&
    previous.blocked &&
    previous.source === "automatic" &&
    previous.asOf === w.asOf &&
    w.asOf &&
    !w.stale &&
    w.sessions.some((s) => s.last > w.asOf!) &&
    JSON.stringify(previous.policy) === JSON.stringify(w.policy)
  ) {
    info = {
      ...info,
      source: "automatic",
      blocked: true,
      stale: true,
      used: previous.used,
      personalUsed: previous.personalUsed,
      estimate: previous.estimate,
    };
  }
  // A provider poll precedes the native snapshot. A provisional view with
  // lower confidence cannot release a hold while these two reads disagree.
  if (
    !inPool &&
    w.mac?.checkedAt &&
    w.asOf &&
    w.mac.checkedAt < w.asOf &&
    previous?.id === w.id &&
    previous.blocked &&
    previous.source === "automatic" &&
    JSON.stringify(previous.policy) === JSON.stringify(w.policy)
  ) {
    info.blocked = true;
    if (!estimate) {
      info.source = "automatic";
      info.used = previous.used;
      info.personalUsed = previous.personalUsed;
      if (previous.estimate) info.estimate = previous.estimate;
      info.stale = true;
    }
  }
  const threshold = (w.policy.warnAt ?? 80) / 100;
  info.warning = !!(
    (info.used ?? info.minimum ?? 0) >= w.allowance * threshold ||
    (info.personalUsed ?? info.personalMinimum ?? 0) >= w.cap * threshold
  );
  if (w.policy.action === "notify") {
    info.warning ||= info.blocked;
    info.blocked = false;
  }
  const personal = personalForecast(info, w.mac?.checkedAt ? w.start : since);
  if (personal) info.personalForecast = personal;
  // Portion is in points of the *whole* window, never of a thread's own total.
  const amounts = estimate?.byModel ?? w.contributions;
  const relative = (r: Stat) =>
    w.mac && !w.budget && r.model === "codex-auto-review" && !w.policy.modelWeights?.[r.model]
      ? null
      : weightedUnits(r, w.policy.weights, w.policy.modelWeights);
  const weight = (r: Stat) =>
    estimate ? relative(r) : w.budget && w.policy.unit !== "weighted" ? r.tokens : units(r, w.policy);
  const totals = new Map(w.models.map((m) => [m.model, weight(m)]));
  function attach<T extends Stat>(r: T): T {
    const value = Object.hasOwn(amounts, r.model) ? amounts[r.model] : null;
    const sum = totals.get(r.model),
      n = weight(r);
    const weighted = relative(r);
    return {
      ...r,
      ...(weighted != null && { weighted }),
      ...(value === 0 && sum === 0 && n === 0
        ? { portion: 0 }
        : value != null && sum && n != null
          ? { portion: (value * n) / sum }
          : {}),
    };
  }
  info.models = w.models.map(attach);
  info.sessions = w.sessions.map(attach);
  const priced = info.models.filter((m) => !estimate || !w.mac || Object.hasOwn(estimate.byModel, m.model));
  if (priced.every((m) => m.weighted != null)) info.weighted = priced.reduce((n, m) => n + m.weighted!, 0);
  if (w.mac && !w.mac.checkedAt && info.source !== "unknown") info.mac = { ...w.mac, bbUsed: info.used };
  if (w.mac && w.mac.checkedAt && info.used !== null && (estimate || w.budget)) {
    const bbUsed = info.sessions
      .filter((r) => r.origin !== "desktop")
      .reduce((n, r) => n + (r.portion ?? 0), 0);
    info.mac = {
      ...w.mac,
      bbUsed,
      desktopUsed: Math.max(0, info.used - bbUsed),
    };
  }
  return info;
}
