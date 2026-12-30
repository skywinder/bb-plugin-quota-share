import type { AppShares, Dashboard, Member, Person, QuotaWindow } from "./types.js";
import { hermesContact, hubCurrent } from "./types.js";
import { displayModel } from "./weights.js";

type Props = { w: QuotaWindow; now: number; hub: Dashboard["hub"] };

// Shares of recorded activity only. A single positive counter does not
// establish that its owner is responsible for all of the usage.
export function recordedActivityShares(counts: number[]) {
  if (
    counts.some((count) => !Number.isSafeInteger(count) || count < 0) ||
    counts.filter((count) => count > 0).length < 2
  )
    return;
  const sum = counts.reduce((n, count) => n + count, 0);
  return counts.map((count) => (count > 0 ? 100 * (count / sum) : null));
}

function currentMeter(w: QuotaWindow, now: number) {
  return (
    !w.stale &&
    !w.approximateStart &&
    w.end != null &&
    w.end > now &&
    w.asOf != null &&
    w.asOf >= w.start &&
    w.asOf <= now &&
    now - w.asOf <= 180_000 &&
    w.total != null &&
    w.total >= 0 &&
    w.total <= 100 &&
    w.source !== "budget" &&
    !(w.budget ?? w.policy.budget) &&
    w.split !== "incompatible"
  );
}

// lastSeen is the receipt time of a cumulative report. Apply the same
// skew bound to previews and estimates as to the shared remainder.
function aligned(w: QuotaWindow, now: number, m?: Member) {
  return (
    m?.lastSeen != null &&
    m.lastSeen >= w.start &&
    m.lastSeen <= now &&
    now - m.lastSeen <= 120_000 &&
    w.asOf != null &&
    Math.abs(m.lastSeen - w.asOf) <= 120_000
  );
}

// The RPC and both renderers must agree on whether a saved component
// is superseded by a current, fully reconciled app breakdown.
export function matchesApps(me: number | null, apps: AppShares) {
  return me != null && Math.abs(apps.bb + apps.desktop + (apps.hermes ?? 0) - me) < 1e-8;
}

export function separateHermes(me: number | null, apps?: AppShares) {
  if (apps?.hermes != null && matchesApps(me, apps))
    return { local: apps.bb + apps.desktop, hermes: apps.hermes };
}

export function planComponents(me: number | null, apps?: AppShares, hermesEstimate?: number, partialHermes?: number) {
  const linked = separateHermes(me, apps);
  if (linked) return linked;
  // The member price may be newer than both parts of a cached app split.
  if (me != null && apps && !matchesApps(me, apps)) return { local: me, hermes: null };
  // The partial Mac subtotal excludes Hermes. Never subtract a preview from it.
  if (!apps && hermesEstimate == null && partialHermes != null) return { local: me, hermes: partialHermes };
  // A separately calibrated agent already counts toward its member's total.
  if (hermesEstimate != null && (me == null || me >= hermesEstimate))
    return { local: me == null ? null : me - hermesEstimate, hermes: hermesEstimate };
  return { local: me, hermes: null };
}

export function hermesEstimate({ w, now, hub }: Props) {
  const estimated = w.remoteUsage?.estimate;
  if (
    estimated != null &&
    w.shared &&
    hub &&
    !hub.error &&
    currentMeter(w, now) &&
    estimated >= 0 &&
    estimated <= w.total! &&
    aligned(
      w,
      now,
      w.members.find((m) => m.member === hub.member),
    )
  )
    return estimated;
}

// Member counters accumulate until reset. They remain useful after their
// prices expire, but the legend should flag a late report in either view.
export function tokenReportState(w: QuotaWindow, now: number) {
  let delayed = false;
  for (const { tokens, lastSeen } of w.members) {
    if (!tokens) continue;
    if (lastSeen == null || lastSeen < w.start || lastSeen > now) return "invalid";
    if (now - lastSeen > 120_000) delayed = true;
  }
  if (delayed) return "delayed";
  // Newer local turns are absent from the provider total. Don't use
  // their counters to distribute that older reading on either surface.
  if (w.asOf != null && w.sessions.some((s) => s.last > w.asOf!)) return "invalid";
}

// Receipt time is the only upper bound we have for remote activity.
// A local-only seat has exact session times even if its upload came later.
export function activityReportState({ w, now, hub }: Props) {
  if (hub?.error) return "invalid";
  const state = tokenReportState(w, now);
  if (state || w.asOf == null) return state;
  // A retained poll can receive newer member rows without its local
  // sessions being refreshed. The old counters cannot size the bar.
  const own = w.members.find((m) => m.member === hub?.member);
  if (w.deviceShare === 100 && own && own.tokens > w.tokens) return "invalid";
  if (w.remoteUsage?.tokens) {
    if (own?.lastSeen == null || own.lastSeen > w.asOf || !aligned(w, now, own)) return "invalid";
  }
  for (const m of w.members) {
    if (m.lastSeen == null || m.lastSeen <= w.asOf) continue;
    if (m.tokens > 0 && (m.member !== hub?.member || w.deviceShare !== 100)) return "invalid";
  }
}

// Hub counters lack the peer's input/cache/output mix. Use the observed
// points per token for the *same* model on this device. Do not price an
// unknown model, assign the residual to a person, or use their quota.
function peerEstimate(peer: Member, w: QuotaWindow) {
  if (!peer.tokens || !Number.isSafeInteger(peer.tokens)) return null;
  let cost = 0,
    counted = 0;
  for (const row of peer.models) {
    if (!row.tokens) continue;
    const local = w.models.find((m) => m.model === displayModel(w.provider, row.model));
    if (!local?.tokens || local.portion == null) return null;
    cost += row.tokens * (local.portion / local.tokens);
    counted += row.tokens;
  }
  return counted === peer.tokens && cost > 0 && cost <= 100 ? cost : null;
}

export function person(hub: Dashboard["hub"], member: string): Person {
  return (
    hub?.people?.find((p) => p.member === member) ?? {
      member,
      name: member,
      color: 0,
    }
  );
}

// An allocated seat without reports has a quota but no known usage.
// Include it in both legends without treating it as a zero in the split.
export function waitingPeers(w: QuotaWindow, hub: Dashboard["hub"]) {
  if (!w.shared || !hub) return [];
  return w.members
    .filter((m) => m.member !== hub.member && m.lastSeen === null)
    .map((m) => ({ ...person(hub, m.member), cap: m.cap, used: null }));
}

export const estimateConflictLabel = "Separate estimates exceed the plan reading";

// A clipped local estimate does not prove everyone else spent zero.
export function clippedEstimate(w: QuotaWindow) {
  return !!(
    !w.split &&
    w.estimate?.unitsPerPoint &&
    w.total !== null &&
    w.weighted != null &&
    w.weighted / w.estimate.unitsPerPoint > w.total + 1e-9
  );
}

// Values here are percentage points of the whole subscription, never shares
// of tokens, a personal allocation, or a combination of two reset windows.
export function distribution({ w, now, hub }: Props) {
  const { total, asOf, end, mac, personalUsed } = w;
  const own = w.shared && hub ? w.members.find((m) => m.member === hub.member) : undefined;
  const peers =
    w.shared && hub
      ? w.members
          .filter((m) => m.member !== hub.member && m.lastSeen !== null)
          .map((m) => ({ ...m, ...person(hub, m.member) }))
          .sort((a, b) => a.color - b.color)
      : [];
  const localTokens =
    w.deviceShare !== 100 && own?.lastSeen != null ? Math.max(w.tokens, own.tokens) : w.tokens;
  const live = currentMeter(w, now);
  const priced = (p: Member, value: number | null | undefined) =>
    live && !hub?.error && aligned(w, now, p) && value != null && value >= 0 && value <= total!
      ? value
      : null;
  const missing = (note: string, me: number | null = null, current = true) => {
    const estimates = peers.map((p) => ({ ...p, used: current ? priced(p, p.used) : null }));
    // Even a subset of the usable prices can exceed the plan. Do not
    // replace them with activity projections while another price is absent.
    const sum = estimates.reduce((n, p) => n + (p.used ?? 0), me ?? 0);
    const conflict = live && total != null && sum > total + 1e-9;
    const known = me != null || estimates.some((p) => p.used != null);
    return {
      localTokens,
      me,
      peers: estimates,
      others: null as number | null,
      ...(known && current && { separateEstimates: true }),
      ...(conflict && { estimateConflict: true }),
      note: conflict ? estimateConflictLabel : note,
    };
  };
  if (live && own && hub && !hub.error && total != null && w.split === "waiting") {
    const publisher = hub.roster?.find((r) => r.pool === w.policy.pool)?.publisher;
    const anchor = w.members.find((m) => m.member === publisher);
    const hasAnchor = !!anchor && priced(anchor, anchor.independent) != null;
    const preview = (m: Member) => {
      // The last zero is still a valid historical report. It cannot
      // describe a seat where new activity has yet to be priced.
      const value = m.independent ?? (m === own ? null : m.used);
      if (value === 0 && (m.tokens > 0 || (m === own && (localTokens > 0 || w.remoteUsage?.tokens))))
        return null;
      return m.projected && !hasAnchor ? null : priced(m, value);
    };

    // An independently reported amount can arrive after the local meter
    // poll. Model pricing and remainder arithmetic still need that poll.
    if (w.modelEstimate && w.apps && aligned(w, now, own)) {
      // modelPanel can retain a prior poll's apps while refreshing the
      // member receipts. Prefer direct prices, never a Hub projection.
      const direct = own.projected ? null : preview(own);
      const appsTotal = w.apps.bb + w.apps.desktop + (w.apps.hermes ?? 0);
      const me = direct ?? appsTotal;
      const ownPartialEstimate = direct != null ? !!own.partialEstimate : !!w.partialLocal;
      const estimates = peers.map((m) => {
        // Local calibrated model rates exclude Hermes. A Hub projection
        // derived from the combined report may include the linked agent.
        const reported = m.projected ? null : preview(m);
        // Only apply local model rates to counters covered by this poll.
        const covered = m.lastSeen != null && m.lastSeen <= w.asOf!;
        const used = reported ?? (covered ? priced(m, peerEstimate(m, w)) : null);
        const assumedAstra =
          used != null &&
          (reported != null
            ? m.assumedAstra
            : m.models.some((r) => r.tokens > 0 && displayModel(w.provider, r.model) !== r.model));
        return { ...m, used, assumedAstra };
      });
      const rest = total - me - estimates.reduce((n, p) => n + (p.used ?? 0), 0);
      const conflict = rest < -1e-9;
      const missingPeer = estimates.some((p) => p.used == null && p.tokens > 0);
      const partial = ownPartialEstimate || estimates.some((p) => p.used != null && p.partialEstimate);
      const newer = Math.abs(me - appsTotal) >= 1e-8 ||
        estimates.some((p) => p.used != null && p.lastSeen != null && p.lastSeen > asOf!);
      return {
        localTokens,
        me: me <= total ? me : null,
        peers: estimates,
        others: conflict || missingPeer || partial || newer ? null : Math.max(0, rest),
        ...(missingPeer || partial || newer || conflict ? { separateEstimates: true, ownPartialEstimate } : {}),
        ...(conflict && { estimateConflict: true }),
        note:
          conflict
            ? estimateConflictLabel
            : partial
              ? "Separate estimates · partial coverage"
              : newer
                ? "Separate estimates"
                : missingPeer
                  ? "Waiting for matching usage reports"
                  : "Estimated from local model usage",
      };
    }
    // The legend splits Hermes out of the member total. A fresh scan
    // without a matching app breakdown prices only this device. Include
    // the aligned agent once here, never in the ledger or pause guard.
    const agent = w.apps ? 0 : (hermesEstimate({ w, now, hub }) ?? 0);
    const local = w.localEstimate == null ? null : w.localEstimate + agent;
    const localAvailable = local != null && local > 0 && local <= total && (!w.incomplete || w.partialLocal);
    // While alone, a current complete local reading already includes the
    // aligned apps. A stale echo of our own upload cannot supersede it.
    // A delayed receipt still establishes peer activity. Keep a fresh
    // direct price and leave the unpriced balance unattributed.
    // A completed scan can supersede an earlier partial self upload.
    // A complete Mac scan alone cannot resolve missing agent usage.
    const linked = hub.hermesQuota?.subscription === w.subscription && hub.hermesQuota.pool === w.policy.pool;
    const completeDevice = !linked && !w.remoteUsage && w.apps?.hermes == null &&
      (!w.mac || (w.mac.status === "ready" && !w.mac.skipped && w.mac.checkedAt === asOf)) &&
      !w.sessions.some((s) => s.last > asOf!);
    const partialLocal = !!w.partialLocal || (!!own.partialEstimate && !completeDevice);
    const localFirst = !peers.length && localAvailable && !partialLocal;
    const me = localFirst ? null : preview(own);
    const estimates = peers.map((p) => ({ ...p, used: preview(p) }));
    if (me != null || estimates.some((p) => p.used != null)) {
      const mine = me ?? (localAvailable ? local : null);
      const ownPartialEstimate = me != null ? !!own.partialEstimate : localAvailable && partialLocal;
      const sum = (mine ?? 0) + estimates.reduce((n, p) => n + (p.used ?? 0), 0);
      const conflict = sum > total + 1e-9;
      return {
        localTokens,
        me: mine,
        peers: estimates,
        others: null,
        separateEstimates: true,
        ownPartialEstimate,
        ...(conflict && { estimateConflict: true }),
        note:
          conflict
            ? estimateConflictLabel
            : ownPartialEstimate || estimates.some((p) => p.used != null && p.partialEstimate)
              ? "Separate estimates · partial coverage"
              : w.members.some((m) => m.projected && preview(m) != null)
                ? "Estimated from matching models"
                : "Separate estimates",
        ...(me != null && own.projected && { assumedAstra: !!own.assumedAstra }),
      };
    }
    if (localAvailable) {
      const missingPeer = peers.some((p) => p.tokens > 0);
      return {
        ...missing(
          partialLocal
            ? "Partial estimate from verified local steps"
            : "Local estimate · waiting for peer reports",
          local,
          false,
        ),
        others: partialLocal || missingPeer ? null : total - local,
        ...((partialLocal || missingPeer) && { separateEstimates: true, ownPartialEstimate: partialLocal }),
      };
    }
  }
  if (w.split === "waiting") return missing("Waiting for matching usage reports", null, false);
  if (w.split === "incompatible") return missing("Check plan and model weights on both devices", null, false);
  if (w.source === "budget" || (w.budget ?? w.policy.budget))
    return missing("Local budget only", null, false);
  if (
    w.stale ||
    !asOf ||
    asOf > now ||
    asOf < w.start ||
    now - asOf > 180_000 ||
    !end ||
    end <= now ||
    w.approximateStart ||
    w.sessions.some((s) => s.last > asOf)
  )
    return missing("Waiting for current readings");
  // Zero recorded tokens is not a measured zero. Peers keep their own readings.
  if (w.source === "unknown" && !w.tokens && !w.incomplete && total !== null)
    return missing("No activity from this device yet", null, true);
  if (
    total === null ||
    !Number.isFinite(total) ||
    total <= 0 ||
    total > 100 ||
    w.source === "unknown" ||
    w.incomplete ||
    personalUsed === null ||
    !Number.isFinite(personalUsed) ||
    personalUsed < 0 ||
    (w.used !== null && w.used > personalUsed)
  )
    return missing("Insufficient data");
  if (
    mac &&
    (!mac.checkedAt ||
      mac.checkedAt > now ||
      now - mac.checkedAt > 180_000 ||
      (mac.status !== "ready" && mac.status !== "partial"))
  )
    return missing("Checking Mac usage");
  if (personalUsed > total) return missing("Estimate exceeds reported usage");
  // The same capped figure drives auto-stop and the sidebar. Show it, but never
  // derive a remainder from it.
  if (clippedEstimate(w)) return missing("Estimate capped at reported usage", personalUsed, true);
  if (w.shared && !hub) return missing("Unknown Hub member");
  // lastSeen is the receipt of a cumulative snapshot, not the time of a
  // request. A heartbeat from our own device is not another source of spend.
  if (peers.length && (hub?.error || peers.some((p) => !aligned(w, now, p))))
    return missing("Waiting for a member update", personalUsed, true);
  if (peers.some((p) => p.used === null || !Number.isFinite(p.used) || p.used < 0))
    return missing("Member share unknown", personalUsed, true);
  const shared = peers.reduce((n, p) => n + p.used!, 0);
  const rest = total - personalUsed - shared;
  if (rest < -1e-9) return missing("Member share unknown", personalUsed);
  return {
    localTokens,
    me: personalUsed,
    peers,
    others: Math.abs(rest) < 1e-9 ? 0 : rest,
    note: w.split === "partial" ? "Partial shared data" : "",
  };
}

export function datedSplit({ w, now, hub }: Props) {
  const saved = w.savedSplit;
  if (
    !saved ||
    !hub ||
    !w.shared ||
    !w.end ||
    w.split === "incompatible" ||
    w.source === "budget" ||
    now >= w.end ||
    saved.at > now ||
    saved.at < w.start ||
    (w.total != null && w.total < saved.total)
  )
    return;
  const me = w.members.findIndex((m) => m.member === hub.member);
  if (me < 0 || saved.shares.length !== w.members.length) return;
  const others = saved.total - saved.shares.reduce((sum, n) => sum + n, 0);
  if (others < -1e-9) return;
  return { saved, me, others: Math.max(0, others) };
}

// History belongs only in dated labels. Never add it to a current total.
export function previousEstimates(props: Props) {
  const prior = datedSplit(props);
  if (!prior) return;
  const { saved, me } = prior;
  const { w } = props;
  const visible = (value: number | undefined, tokens: number) =>
    value === 0 && tokens > 0 ? undefined : value;
  const member = saved.shares[me];
  const apps = saved.apps;
  const agent = apps?.hermes != null && matchesApps(member, apps)
    ? apps.hermes : undefined;
  const localGrowth = Math.max(w.tokens, w.members[me].tokens) - (saved.counts?.[me] ?? 0);
  const agentGrowth = (w.remoteUsage?.tokens ?? 0) - (apps?.hermesTokens ?? 0);
  return {
    at: saved.at,
    me: visible(Math.max(0, member - (agent ?? 0)), agent == null ? Math.max(localGrowth, agentGrowth) : localGrowth),
    hermes: w.remoteUsage ? visible(agent, agentGrowth) : undefined,
    obsoleteComponent:
      agent != null && ((member === agent && localGrowth > 0) || (agent === 0 && agentGrowth > 0)),
    peer(id: string) {
      const i = w.members.findIndex((m) => m.member === id);
      return i < 0 ? undefined : visible(saved.shares[i], w.members[i].tokens - (saved.counts?.[i] ?? 0));
    },
  };
}

// The independent estimate is valid only alongside the partial Mac subtotal
// from the very same provider poll. An activity update alone cannot renew it.
function partialHermesEstimate({ w, now, hub }: Props, me: number | null) {
  const usage = w.remoteUsage;
  const preview = usage?.preview;
  const binding = hub?.hermesQuota;
  if (!preview || !usage.awaitingCalibration || usage.unpriced || !usage.tokens || usage.estimate != null) return;
  if (
    !hub?.admin || !hub.reportsEnabled || hub.hermesUnavailable || !hubCurrent({ now, error: null }, hub) ||
    binding?.subscription !== w.subscription || binding.pool !== w.policy.pool ||
    !hermesContact(hub.hermes?.find((h) => h.id === binding.id && h.pendingUntil == null), w.start, now) ||
    !aligned(w, now, w.members.find((m) => m.member === hub.member))
  )
    return;
  if (
    w.provider === "codex" && w.shared && w.split === "waiting" && !w.apps && w.partialLocal &&
    w.deviceShare === 100 && w.policy.shareCalibrated && w.policy.shareDesktop && currentMeter(w, now) &&
    w.start === preview.start && w.asOf === preview.at && w.total === preview.total &&
    w.mac?.checkedAt === preview.at && w.localEstimate === preview.local &&
    me != null && Math.abs(me - preview.local) < 1e-8 && preview.hermes > 0 && preview.hermes <= preview.total
  )
    return preview.hermes;
}

// A dated bar must use its own total and every share from the same poll.
export function panelUsage(props: Props) {
  const { w, now, hub } = props;
  const d = distribution(props);
  const partialHermes = partialHermesEstimate(props, d.me);
  if (partialHermes != null && d.me != null && w.total != null) {
    const sum = d.me + partialHermes + d.peers.reduce((n, m) => n + (m.used ?? 0), 0);
    return {
      d: {
        ...d,
        partialHermes,
        others: null,
        separateEstimates: true,
        ownPartialEstimate: true,
        ...(sum > w.total + 1e-9 && { estimateConflict: true, note: estimateConflictLabel }),
      },
    };
  }
  const prior = datedSplit(props);
  // On every split path a current percentage wins. Only fill individual
  // gaps with dated labels, without substituting an entire historical bar.
  const hasPrice = d.me != null || d.peers.some((p) => p.used != null);
  if (
    !prior ||
    !hub ||
    ("estimateConflict" in d && d.estimateConflict) ||
    (hasPrice && !hub.error) ||
    (d.me != null && d.others != null && w.localEstimate != null)
  )
    return { d };
  const { saved, me, others } = prior;
  // The local ledger can be ahead of the last upload, or vice versa.
  // Neither a late peer nor an older zero can erase this seat's activity.
  if (saved.apps?.hermes != null && previousEstimates(props)?.obsoleteComponent) return { d };
  if (saved.shares[me] === 0 &&
      (Math.max(d.localTokens, w.members[me].tokens) > (saved.counts?.[me] ?? 0) ||
        (w.remoteUsage?.tokens ?? 0) > (saved.apps?.hermesTokens ?? 0))) return { d };
  // A heartbeat alone cannot establish that the saved zero is obsolete.
  // Older snapshots lack counts. Require a newer, higher provider reading
  // before replacing those legacy zeros with a current estimate.
  const increased = w.members.map(
    (m, i) =>
      i !== me &&
      saved.shares[i] === 0 &&
      m.tokens > 0 &&
      m.lastSeen != null &&
      m.lastSeen > saved.at &&
      m.lastSeen <= now &&
      (saved.counts?.[i] == null
        ? w.asOf != null && w.asOf > saved.at && w.total != null && w.total > saved.total
        : m.tokens > saved.counts[i]),
  );
  if (!hub.error && increased.some(Boolean) && !tokenReportState(w, now) && currentMeter(w, now) && w.asOf! > saved.at)
    return { d };
  const peers = w.members
    .flatMap((m, i) =>
      i === me
        ? []
        : [
            {
              ...m,
              ...person(hub, m.member),
              used: saved.shares[i],
              ...(increased[i] && { newActivity: true }),
            },
          ],
    )
    .sort((a, b) => a.color - b.color);
  return {
    saved,
    d: { ...d, me: saved.shares[me], peers, others, note: "Last shared reading" },
  };
}
