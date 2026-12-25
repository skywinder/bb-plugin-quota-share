import type { QuotaWindow } from "./types.js";

const hour = 3_600_000;

// Average over the observed part of the window, including idle time. The
// aggregate ledger cannot establish an exact rolling hour. Never project from
// another device's activity or a plan prior. All units are whole-window points.
export function personalForecast(w: QuotaWindow, since?: number): QuotaWindow["forecast"] {
  const { end, asOf } = w;
  if (
    !since ||
    !Number.isSafeInteger(since) ||
    since < 0 ||
    !Number.isSafeInteger(w.start) ||
    !end ||
    !Number.isSafeInteger(end) ||
    !asOf ||
    !Number.isSafeInteger(asOf) ||
    asOf >= end ||
    w.stale ||
    w.approximateStart ||
    w.incomplete ||
    w.calibrating ||
    w.shared ||
    w.policy.pool ||
    w.source === "unknown" ||
    (w.source === "automatic" && (w.estimate?.method !== "observed" || !w.estimate.reliable))
  )
    return;
  const start = Math.max(since, w.start);
  const elapsed = asOf - start;
  const used = w.personalUsed ?? w.used;
  const limit = Math.min(w.allowance, w.cap);
  if (
    elapsed < 15 * 60_000 ||
    used === null ||
    !Number.isFinite(used) ||
    used <= 0 ||
    !Number.isFinite(limit) ||
    used >= limit
  )
    return;

  let events = 0;
  for (const s of w.sessions) {
    // A new local update can arrive before the next authoritative snapshot.
    if (!Number.isSafeInteger(s.last) || s.last < start || s.last > asOf) return;
    if (s.tokens > 0) events += s.eventCount ?? 1;
  }
  if (events < 3) return;
  const perHour = used / (elapsed / hour);
  const projected = perHour * ((end - start) / hour);
  if (!(perHour > 0) || !Number.isFinite(projected)) return;
  const eta = asOf + Math.ceil(((limit - used) / perHour) * hour);
  return { perHour, projected, exhaustion: eta < end ? eta : null };
}
