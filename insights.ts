import { hermesContact, type Dashboard, type QuotaWindow, type SharedWindow, type Stat } from "./types.js";
import { STALE_MS, units, type Ledger, type LocalWindow } from "./ledger.js";
import { sessionKey } from "./desktop.js";
import { autoEstimate, bandShare, localReading, sharedPlanRate, weightedUnits } from "./estimate.js";

// A linear projection of provider-wide consumption. Only the provider's clock
// and a dated, recognizable window are suitable for this calculation.
export function forecast(w: QuotaWindow) {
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

function samePartialScan(w: LocalWindow, prior?: LocalWindow) {
  return (
    w.mac?.status === "partial" &&
    prior?.mac?.status === "partial" &&
    !!w.mac.checkedAt &&
    prior.mac.checkedAt === w.mac.checkedAt &&
    prior.mac.skipped === w.mac.skipped &&
    prior.mac.skippedTokens === w.mac.skippedTokens &&
    prior.mac.counterGaps === w.mac.counterGaps
  );
}

// Use one coherent reading for the two usage panels while BB is ahead
// of the provider. Never pass the display snapshot to dispatch or sync.
export function displayAtPoll(w: LocalWindow, prior?: LocalWindow): LocalWindow {
  if (
    prior?.source !== "automatic" ||
    prior.personalUsed == null ||
    prior.stale ||
    !w.asOf ||
    (!w.shared && !w.sessions.some((s) => s.last > w.asOf!)) ||
    w.stale ||
    w.incomplete ||
    w.inactive ||
    w.calibrating ||
    w.localEstimate != null ||
    prior.id !== w.id ||
    prior.end !== w.end ||
    !prior.asOf ||
    prior.asOf > w.asOf ||
    w.asOf - prior.asOf >= 120_000 ||
    (!w.shared && prior.asOf !== w.asOf) ||
    prior.total !== w.total ||
    prior.cap !== w.cap ||
    prior.allowance !== w.allowance ||
    prior.shared !== w.shared ||
    prior.mac?.status !== w.mac?.status ||
    (!w.shared && prior.mac?.checkedAt !== w.mac?.checkedAt) ||
    (w.shared && w.mac && w.mac.status !== "ready" && !samePartialScan(w, prior)) ||
    JSON.stringify(prior.policy) !== JSON.stringify(w.policy)
  )
    return w;
  if (
    w.shared &&
    (w.split !== "waiting" ||
      prior.reportRate !== w.reportRate ||
      prior.members.length !== w.members.length ||
      prior.members.some((m, i) => {
        const next = w.members[i];
        return (
          m.member !== next.member ||
          m.cap !== next.cap ||
          m.tokens !== next.tokens ||
          (m.lastSeen !== next.lastSeen &&
            (m.lastSeen == null || next.lastSeen == null || next.lastSeen < m.lastSeen)) ||
          m.used !== (next.previousShare ?? null)
        );
      }))
  )
    return w;
  // Preserve the original asOf and member receipt times. The UI expires
  // this reading even if the provider polls again before the next upload.
  return { ...prior, blocked: w.blocked, warning: w.warning };
}

// Allocate exactly the completed bands used by the meter. Use the original
// band cost so an unverified step cannot be charged to a different session.
function bandPortions(w: LocalWindow, points: Map<number, number>, totals: Map<number, number>) {
  const bySession = new Map<string, number>();
  for (const [band, amount] of points) {
    for (const [key, cost] of w.verifiedCosts?.bands.get(band) ?? []) {
      const part = (amount * cost) / totals.get(band)!;
      bySession.set(key, (bySession.get(key) ?? 0) + part);
    }
  }
  return bySession;
}

// Attach these to panel rows only. A newer turn cannot inherit the share
// of an earlier one, even when both models are the same.
function displayPortions(w: LocalWindow) {
  const bySession = w.localPortions;
  if (!bySession) return w;
  const byModel = new Map<string, number>();
  const sessions = w.sessions.map((row) => {
    const portion = bySession.get(sessionKey(row));
    if (portion == null) return row;
    byModel.set(row.model, (byModel.get(row.model) ?? 0) + portion);
    return { ...row, portion };
  });
  const models = w.models.map((row) => {
    const portion = byModel.get(row.model);
    return portion == null ? row : { ...row, portion };
  });
  return { ...w, sessions, models };
}

function completedBands(w: LocalWindow, plan: string) {
  if (!w.verifiedCosts) return;
  const totals = new Map<number, number>();
  for (const [band, rows] of w.verifiedCosts.bands)
    totals.set(
      band,
      [...rows.values()].reduce((sum, n) => sum + n, 0),
    );
  const estimate = bandShare(w, plan, totals, w.verifiedCosts);
  if (estimate) return { totals, estimate, gaps: w.verifiedCosts.incomplete };
}

// Price a separate preview with the same weighted units as a complete
// Hermes reading. Use only completed intervals with verified local work.
// The open band and intervals with known gaps cannot supply the rate.
export function partialHermesReading(w: LocalWindow, plan: string, cost: number) {
  if (
    !w.asOf ||
    !w.total ||
    w.mac?.checkedAt !== w.asOf ||
    w.deviceShare !== 100 ||
    w.calibrating ||
    w.inactive ||
    w.stale ||
    w.approximateStart ||
    !(cost > 0)
  )
    return;
  const bands = completedBands(w, plan);
  if (!bands) return;
  let points = 0,
    units = 0;
  for (const [band, value] of bands.estimate.points) {
    if (bands.gaps.has(band)) continue;
    points += value;
    units += bands.totals.get(band)!;
  }
  if (!units) return;
  const hermes = (cost * points) / units;
  if (hermes > 0 && hermes <= w.total) {
    // If none of the eligible bands constrained the rate, the preview
    // amounts to the plan assumption. Don't present it as learned usage.
    const rate = sharedPlanRate(w, plan);
    const byPlan = rate != null && Math.abs(points * rate - units) <= units * 1e-9;
    return { start: w.start, at: w.asOf, total: w.total, local: bands.estimate.used, hermes,
      ...(byPlan && { byPlan: true }) };
  }
}

function partialReading(w: LocalWindow, plan: string, verifiedTokens?: Map<string, number>) {
  if (!w.verifiedCosts) return;
  const bands = completedBands(w, plan);
  if (!bands) return;
  const { totals, estimate } = bands;
  if (verifiedTokens) {
    const models = new Map(w.sessions.map((s) => [sessionKey(s), s.model]));
    for (const [band, points] of estimate.points) {
      if (points <= 0) continue;
      for (const [key, count] of w.verifiedCosts.tokens.get(band) ?? []) {
        const model = models.get(key);
        if (model) verifiedTokens.set(model, (verifiedTokens.get(model) ?? 0) + count);
      }
    }
  }
  return displayPortions({
    ...w,
    localPortions: bandPortions(w, estimate.points, totals),
    localEstimate: estimate.used,
    partialLocal: true,
  });
}

// Use only tokens from the same completed intervals as the measured cost.
export function modelReference(w: LocalWindow, plan: string) {
  const verified = new Map<string, number>();
  return partialReading(w, plan, verified)?.models.flatMap(({ model, portion }) => {
    const tokens = verified.get(model);
    return tokens && portion && portion > 0 && portion <= 100 ? [{ model, tokens, points: portion }] : [];
  });
}

// BB has no per-step provider readings. The priced subset is a display
// estimate only. Never substitute it for a complete usage report.
export function bbPlanPreview(ledger: Ledger, w: LocalWindow) {
  const { policy, asOf, total, end } = w;
  if (
    w.provider !== "codex" || !w.shared || !policy.pool || w.split !== "waiting" ||
    w.source !== "unknown" || w.localEstimate != null || w.deviceShare !== 100 ||
    w.mac || policy.includeDesktop || policy.shareCalibrated || w.remoteUsage || w.apps ||
    w.budget || policy.budget || policy.automatic === false || w.calibrating ||
    w.stale || w.inactive || w.approximateStart || w.incomplete || !asOf || !end ||
    asOf < w.start || asOf >= end || !total || total < 0 || total > 100 ||
    Object.values(w.contributions).some((v) => v != null)
  ) return;
  const plan = ledger.find(w.subscription)?.planLabel;
  if (!plan || !/\b(pro|plus|team|business)\b/i.test(plan)) return;
  const rate = sharedPlanRate(w, plan);
  if (!rate) return;
  const localPortions = new Map<string, number>();
  let used = 0;
  let partial = false;
  for (const row of w.sessions) {
    if (row.origin || row.last < w.start || row.last > asOf) return;
    const cost = row.model === "codex-auto-review" && !policy.modelWeights?.[row.model]
      ? null : weightedUnits(row, policy.weights, policy.modelWeights);
    if (cost == null) {
      partial = true;
      continue;
    }
    const portion = cost / rate;
    localPortions.set(sessionKey(row), portion);
    used += portion;
  }
  // When even the known subset reaches the meter, the unpriced remainder
  // cannot be inferred. Do not assign all subscription usage to this seat.
  // Complete windows already have the normal direct-report path. Don't
  // override its history with a second estimate while awaiting the receipt.
  if (!partial || !(used > 0 && used < total)) return;
  return displayPortions({ ...w, localEstimate: used, localPortions, partialLocal: true });
}

// The first matching Hub split can arrive after a new turn has already
// started. Rebuild that exact poll just as Peer.align does for uploads.
// A fresh heartbeat can also change lastSeen without changing token totals.
export function panelReading(ledger: Ledger, w: LocalWindow, prior?: LocalWindow, member?: string) {
  if (member && w.members.some((m) => m.member === member && m.tokens <= w.tokens)) {
    const preview = bbPlanPreview(ledger, w);
    if (preview) return preview;
  }
  if (
    member &&
    (w.waitingAlone ||
      (w.shared &&
        w.policy.shareCalibrated &&
        w.policy.shareDesktop &&
        w.members.some((m) => m.member !== member && m.lastSeen != null))) &&
    w.split === "waiting" &&
    w.mac?.checkedAt &&
    w.localEstimate == null &&
    w.source === "unknown" &&
    w.deviceShare === 100 &&
    !w.calibrating &&
    !w.stale &&
    !w.inactive &&
    w.asOf &&
    w.end &&
    w.asOf >= w.start &&
    w.asOf < w.end &&
    (w.incomplete ||
      w.mac.status === "partial" ||
      w.verifiedCosts?.incomplete.size ||
      w.verifiedCosts?.unlocated ||
      (prior?.partialLocal && w.mac.checkedAt < w.asOf))
  ) {
    if (w.verifiedCosts && w.mac.checkedAt === w.asOf) {
      const partial = partialReading(w, ledger.find(w.subscription)?.planLabel ?? "");
      if (partial) return partial;
    }
    // Keep the local subtotal on its original poll while the native scan
    // catches up. A Hub receipt can independently refresh the member shares.
    if (
      prior?.partialLocal &&
      prior.asOf === w.mac.checkedAt &&
      prior.asOf < w.asOf &&
      w.asOf - prior.asOf < 120_000 &&
      prior.id === w.id &&
      prior.total === w.total &&
      prior.cap === w.cap &&
      prior.members.length === w.members.length &&
      prior.members.every((m, i) => m.member === w.members[i].member && m.cap === w.members[i].cap) &&
      JSON.stringify(prior.policy) === JSON.stringify(w.policy)
    )
      return { ...prior, members: w.members, blocked: w.blocked, warning: w.warning };
  }
  // While a peer is absent, rebuild the *same* local poll for display.
  // Its denominator and its app shares must never come from different turns.
  if (
    member &&
    w.waitingAlone &&
    w.asOf &&
    !w.stale &&
    !w.inactive &&
    !w.incomplete &&
    w.sessions.some((s) => s.last > w.asOf!)
  ) {
    const poll = ledger.windows(w.asOf, member, w.subscription, w.id)[0];
    if (poll?.reportApps && poll.waitingAlone && poll.total === w.total) {
      const aligned = withInsights(ledger, poll);
      if (aligned.apps && aligned.localEstimate != null)
        return displayPortions({
          ...w,
          apps: aligned.apps,
          localEstimate: aligned.localEstimate,
          localPortions: aligned.localPortions,
        });
    }
  }
  if (w.localEstimate != null) return displayPortions(w);
  const cached = displayAtPoll(w, prior);
  if (
    cached !== w ||
    !member ||
    !w.shared ||
    !w.asOf ||
    w.stale ||
    w.incomplete ||
    w.split !== "waiting" ||
    !w.members.some((m) => m.previousShare != null) ||
    !w.sessions.some((s) => s.last > w.asOf!)
  )
    return cached;
  const poll = ledger.windows(w.asOf, member, w.subscription, w.id)[0];
  if (!poll || poll.reported == null) return w;
  return displayAtPoll(w, withInsights(ledger, poll));
}

// Only the two panels may consume the Hub's provisional activity split.
// Neither the local session list nor the guard has per-session evidence for it.
export function activityPanel(
  w: LocalWindow, sw: SharedWindow, hub: NonNullable<Dashboard["hub"]>, now: number,
): LocalWindow | undefined {
  const a = sw.activity;
  const binding = hub.hermesQuota;
  const linked = binding?.subscription === w.subscription && binding.pool === w.policy.pool;
  if (!a || !hub.reportsEnabled || hub.error || !w.shared || w.provider !== "codex" ||
      sw.split !== "waiting" || w.split !== "waiting" || !w.total || w.total !== a.meter ||
      w.stale || w.approximateStart || !w.asOf || w.asOf < a.at || w.asOf > now ||
      w.end !== sw.end || w.start !== a.start || w.end <= now || now - a.at > 120_000 ||
      sw.pool !== w.policy.pool || w.deviceShare !== 100 || w.budget || w.calibrating || w.inactive ||
      w.policy.automatic === false || w.source === "calibrated" ||
      (w.mac && (!w.policy.shareCalibrated || !w.policy.shareDesktop)) ||
      w.members.length !== a.shares.length || w.members.some((m,i) =>
        m.member !== sw.members[i]?.member || m.cap !== sw.members[i]?.cap || m.lastSeen == null ||
        m.lastSeen > now || now - m.lastSeen > 120_000 || Math.abs(m.lastSeen-w.asOf!) > 120_000)) return;
  if (linked ? !hub.admin || hub.hermesUnavailable || !a.hermes || !w.remoteUsage?.tokens ||
      !hermesContact(hub.hermes?.find(h => h.id === binding.id), w.start, now) : !!a.hermes) return;
  const mine = a.shares[w.members.findIndex(m => m.member === hub.member)];
  if (!mine || mine <= (a.hermes ?? 0)) return;
  const { apps, localPortions, remoteUsage, ...base } = w;
  const agent = remoteUsage && { ...remoteUsage };
  if (agent) delete agent.preview;
  return {
    ...base,
    activityEstimate: { observed: a.observed, proxy: a.proxy },
    localEstimate: mine - (a.hermes ?? 0),
    partialLocal: true,
    ...(a.hermes && agent && { remoteUsage: { ...agent, estimate: a.hermes } }),
    members: w.members.map((m,i) => ({ ...m, independent: a.shares[i], partialEstimate: true })),
    models: w.models.map(({ portion, ...row }) => row),
    sessions: w.sessions.map(({ portion, ...row }) => row),
  };
}

// A peer can upload counts without a comparable price. Rebuild only the
// accepted local poll for display, keeping newer turns out of its denominator.
// Never feed this view back to sync, the ledger, or the pause guard.
export function modelPanel(
  ledger: Ledger,
  w: LocalWindow,
  sw: SharedWindow,
  member: string,
  now: number,
  prior?: LocalWindow,
) {
  const { apps, appsAt: at } = sw;
  const owner = sw.members.find((m) => m.member === member);
  if (
    !owner?.lastSeen ||
    !w.asOf ||
    !w.end ||
    !w.total ||
    w.provider !== "codex" ||
    !w.policy.shareCalibrated ||
    !w.policy.shareDesktop ||
    !w.shared ||
    w.deviceShare !== 100 ||
    !w.mac?.checkedAt ||
    w.stale ||
    w.inactive ||
    w.incomplete ||
    w.calibrating ||
    w.budget ||
    w.policy.automatic === false ||
    (sw.split !== "waiting" && sw.split !== "incompatible") ||
    w.split !== sw.split ||
    sw.end !== w.end ||
    now >= w.end ||
    now - owner.lastSeen > 120_000 ||
    owner.lastSeen > now ||
    !sw.members.some((m) => m !== owner && m.lastSeen != null && m.tokens > 0)
  )
    return;
  // A provider poll, Mac scan and Hub receipt arrive separately. Keep one
  // dated sample intact until the next receipt, even while BB is streaming.
  if (
    prior?.modelEstimate &&
    prior.split === w.split &&
    prior.asOf &&
    prior.asOf >= w.start &&
    prior.asOf <= w.asOf &&
    prior.asOf <= now &&
    now - prior.asOf <= STALE_MS &&
    prior.total != null &&
    prior.total <= w.total &&
    prior.id === w.id &&
    prior.end === w.end &&
    prior.cap === w.cap &&
    prior.allowance === w.allowance &&
    JSON.stringify(prior.policy) === JSON.stringify(w.policy) &&
    prior.members.length === w.members.length &&
    prior.members.every((m, i) => m.member === w.members[i].member && m.cap === w.members[i].cap) &&
    ((!apps && !at && prior.tokens <= owner.tokens &&
      (prior.total === w.total || w.members.every((m) => m.independent == null))) ||
      (prior.asOf === at &&
        prior.total === sw.reading &&
        prior.tokens === owner.tokens &&
        JSON.stringify(prior.members) === JSON.stringify(w.members) &&
        JSON.stringify(prior.apps) === JSON.stringify(apps)))
  ) {
    const { latestTotal, ...snapshot } = prior;
    return {
      ...snapshot,
      ...(w.total === prior.total && { members: w.members }),
      ...(w.total > prior.total && { latestTotal: w.total }),
      blocked: w.blocked,
      warning: w.warning,
    };
  }
  if (
    !apps ||
    !at ||
    sw.reading !== w.total ||
    at < w.start ||
    at > w.asOf ||
    at > now ||
    now - at > STALE_MS
  )
    return;
  const local = apps.bb + apps.desktop;
  if (!(local > 0) || local + (apps.hermes ?? 0) > w.total + 1e-9) return;
  const poll =
    w.tokens === owner.tokens && !w.sessions.some((s) => s.last > at)
      ? w
      : ledger.windows(at, member, w.subscription, w.id)[0];
  if (
    !poll ||
    poll.tokens !== owner.tokens ||
    poll.incomplete ||
    poll.mac?.checkedAt !== at ||
    !poll.reportApps ||
    poll.sessions.some((s) => s.last > at)
  )
    return;
  const weight = (row: Stat) =>
    row.model === "codex-auto-review" && !w.policy.modelWeights?.[row.model]
      ? null
      : weightedUnits(row, w.policy.weights, w.policy.modelWeights);
  const cost = poll.models.reduce((sum, m) => sum + (weight(m) ?? 0), 0);
  if (!(cost > 0)) return;
  const price = <T extends Stat>(row: T): T => {
    const weighted = weight(row);
    return weighted == null ? row : { ...row, weighted, portion: (local * weighted) / cost };
  };
  return {
    ...w,
    asOf: at,
    apps,
    modelEstimate: true,
    tokens: poll.tokens,
    models: poll.models.map(price),
    sessions: poll.sessions.map(price),
    mac: { ...poll.mac, bbUsed: apps.bb, desktopUsed: apps.desktop },
  } satisfies LocalWindow;
}

export function withInsights(
  ledger: Ledger,
  w: LocalWindow,
  learn = false,
  previous?: LocalWindow,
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
  const plan = canEstimate ? (ledger.find(w.subscription)?.planLabel ?? "") : "";
  let estimate = canEstimate
    ? autoEstimate(ledger, w, plan, learn && !inPool && (!w.mac || !!w.mac.checkedAt))
    : null;
  // Upload the raw local model contributions, never feed an allocation back
  // into the next round. Only a matching Hub result can drive a shared hold.
  if (
    !forUpload &&
    inPool &&
    canEstimate &&
    (!w.shared || w.members.length > 1 || (w.policy.shareCalibrated && !!w.split))
  ) {
    if (
      estimate &&
      w.reportRate === estimate.unitsPerPoint &&
      w.reported != null &&
      (w.split === "weighted" || w.split === "partial")
    ) {
      // Hermes is already in the member total. Never charge those points
      // to local sessions, models or the Desktop remainder a second time.
      const used = w.reported;
      const apps = w.reportApps;
      if (apps && Math.abs(apps.bb + apps.desktop + (apps.hermes ?? 0) - used) < 1e-8) w = { ...w, apps };
      const factor = estimate.used ? Math.max(0, used - (w.apps?.hermes ?? 0)) / estimate.used : 0;
      for (const model of Object.keys(estimate.byModel)) estimate.byModel[model] *= factor;
      estimate = { ...estimate, used, reliable: false };
    } else {
      const reading = w.waitingAlone ? localReading(w, plan, estimate) : undefined;
      let local = reading?.used;
      let localPortions: Map<string, number> | undefined;
      if (reading?.points && w.meterCosts) {
        localPortions = bandPortions(w, reading.points, w.meterCosts);
      } else if (reading && estimate) {
        // The unclipped fallback is exactly the model cost / plan rate.
        // Freeze it at this poll, before adding any remote agent's spend.
        localPortions = new Map();
        for (const row of w.sessions) {
          if (!Object.hasOwn(estimate.byModel, row.model)) continue;
          const cost = weightedUnits(row, w.policy.weights, w.policy.modelWeights);
          if (cost != null) localPortions.set(sessionKey(row), cost / estimate.unitsPerPoint);
        }
      }
      // A BB turn may land between polls, or the native scan may still be
      // catching up to a rising meter. Keep the last local estimate for
      // display only until the scan completes, not after a meter decrease.
      if (
        local == null &&
        w.waitingAlone &&
        w.meterCosts &&
        (!w.mac || w.mac.status === "ready" || samePartialScan(w, previous)) &&
        !w.stale &&
        !w.inactive &&
        !w.incomplete &&
        w.asOf &&
        previous?.localEstimate != null &&
        previous.id === w.id &&
        previous.total != null &&
        w.total != null &&
        previous.total <= w.total &&
        previous.end === w.end &&
        previous.cap === w.cap &&
        JSON.stringify(previous.policy) === JSON.stringify(w.policy) &&
        ((previous.asOf === w.asOf &&
          previous.total === w.total &&
          w.sessions.some((s) => s.last > w.asOf!)) ||
          (w.mac?.checkedAt &&
            w.mac.checkedAt < w.asOf &&
            w.asOf - w.mac.checkedAt < STALE_MS &&
            previous.mac?.checkedAt === w.mac.checkedAt))
      ) {
        // Carry only device usage. The previous total may already include
        // Hermes, which must be matched again against the current poll.
        local = previous.apps ? previous.apps.bb + previous.apps.desktop : previous.localEstimate;
        localPortions = previous.localPortions;
      }
      const apps = w.reportApps;
      if (
        apps &&
        local != null &&
        Math.abs(local - apps.bb - apps.desktop) < 1e-8 &&
        local + (apps.hermes ?? 0) <= (w.total ?? 0)
      ) {
        local += apps.hermes ?? 0;
        w = { ...w, apps };
      }
      estimate = null;
      w = {
        ...w,
        ...(local != null && { localEstimate: local }),
        ...(localPortions && { localPortions }),
        used: null,
        personalUsed: null,
        split: w.split === "incompatible" ? w.split : "waiting",
        members: w.members.map((m) => ({
          ...m,
          used: null,
          // Without weighted reports the Hub can still acknowledge a
          // zero counter. Keep it for the dated preview only.
          ...(!w.split && w.total === 0 && m.tokens === 0 && m.used === 0 && { independent: 0 }),
          ...(m.used != null &&
            (w.split === "weighted" || w.split === "partial") && { previousShare: m.used }),
        })),
      };
    }
  }
  let info: LocalWindow = { ...w };
  // Only a complete, dated zero report with a known rate is comparable.
  if (
    estimate &&
    (w.tokens > 0 ||
      (inPool && !w.mac?.skipped && (!w.mac || w.mac.status === "ready") && (forUpload || w.reported === 0)))
  ) {
    const { method, used, samples, points, reliable } = estimate;
    const pause = w.policy.autoPause ?? "observed";
    const stop =
      w.policy.enabled &&
      !(w.policy.shareCalibrated && w.shared) &&
      (pause === "always" || (pause === "observed" && reliable));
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
    (!estimate || w.split === "partial" || w.policy.shareCalibrated) &&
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
      desktopUsed: Math.max(0, info.used - bbUsed - (info.apps?.hermes ?? 0)),
    };
  }
  return info;
}
