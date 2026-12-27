import type { Dashboard, Member, Person, QuotaWindow } from "./types.js";
import { displayModel } from "./weights.js";

type Props = { w: QuotaWindow; now: number; hub: Dashboard["hub"] };

// Member counters accumulate until reset. They remain useful after their
// prices expire, but the legend should flag a late report in either view.
export function tokenReportState(w: QuotaWindow, now: number) {
  let delayed = false;
  for (const { tokens, lastSeen } of w.members) {
    if (!tokens) continue;
    if (lastSeen == null || lastSeen < w.start || lastSeen > now) return "invalid";
    if (now - lastSeen > 120_000) delayed = true;
  }
  return delayed ? "delayed" : undefined;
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
  return hub?.people?.find((p) => p.member === member) ?? { member, name: member, color: 0 };
}

// An allocated seat without reports has a quota but no known usage.
// Include it in both legends without treating it as a zero in the split.
export function waitingPeers(w: QuotaWindow, hub: Dashboard["hub"]) {
  if (!w.shared || !hub) return [];
  return w.members
    .filter((m) => m.member !== hub.member && m.lastSeen === null)
    .map((m) => ({ ...person(hub, m.member), cap: m.cap, used: null }));
}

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
  const known = (p: Member) =>
    p.used !== null &&
    Number.isFinite(p.used) &&
    p.used >= 0 &&
    p.lastSeen !== null &&
    p.lastSeen >= w.start &&
    p.lastSeen <= now &&
    now - p.lastSeen <= 120_000;
  // Each number stands on its own reading. Only the remainder needs them all.
  // A missing local percentage does not invalidate a fresh, independently
  // reported peer. A local budget and an expired period are different scales.
  const currentPeriod = !!end && end > now && !w.approximateStart;
  const missing = (note: string, me: number | null = null, current = currentPeriod) => ({
    localTokens,
    me,
    peers: peers.map((p) => ({ ...p, used: current && known(p) ? p.used : null })),
    others: null as number | null,
    note,
  });
  if (
    w.modelEstimate &&
    w.apps &&
    own &&
    hub &&
    !hub.error &&
    currentPeriod &&
    !w.stale &&
    total != null &&
    total > 0 &&
    asOf &&
    asOf <= now &&
    now - asOf <= 180_000
  ) {
    const me = w.apps.bb + w.apps.desktop + (w.apps.hermes ?? 0);
    const estimates = peers.map((m) => {
      const used = m.lastSeen && m.lastSeen >= w.start && m.lastSeen <= now ? peerEstimate(m, w) : null;
      const assumedAstra =
        used != null && m.models.some((r) => r.tokens > 0 && displayModel(w.provider, r.model) !== r.model);
      return { ...m, used, assumedAstra };
    });
    const rest = total - me - estimates.reduce((n, p) => n + (p.used ?? 0), 0);
    const outdated = estimates.some((p) => p.lastSeen != null && now - p.lastSeen > 120_000);
    return {
      localTokens,
      me,
      peers: estimates,
      others: rest < -1e-9 || outdated ? null : Math.max(0, rest),
      note:
        rest < -1e-9
          ? "Estimates exceed the plan reading"
          : outdated
            ? "Last reported member counts"
            : "Estimated from local model usage",
    };
  }
  if (w.split === "waiting") {
    // A model preview from the Hub is display-only. It can fill a gap in
    // the local counters but never establishes an authoritative remainder.
    if (
      own &&
      currentPeriod &&
      !hub?.error &&
      !w.stale &&
      total &&
      !w.budget &&
      asOf &&
      asOf >= w.start &&
      asOf <= now &&
      now - asOf <= 180_000 &&
      w.members.some((m) => m.projected)
    ) {
      const preview = (m: Member) =>
        m.independent != null &&
        m.independent <= total &&
        m.lastSeen != null &&
        m.lastSeen >= w.start &&
        m.lastSeen <= now &&
        now - m.lastSeen <= 120_000
          ? m.independent
          : null;
      const publisher = hub?.roster?.find((r) => r.pool === w.policy.pool)?.publisher;
      const anchor = w.members.find((m) => m.member === publisher);
      if (
        anchor &&
        preview(anchor) != null &&
        preview(own) != null &&
        w.members.some((m) => m.projected && preview(m) != null)
      )
        return {
          ...missing("Estimated from matching models", preview(own)),
          assumedAstra: !!own.assumedAstra,
          peers: peers.map((p) => ({ ...p, used: preview(p) })),
        };
    }
    const local = w.localEstimate;
    if (
      local != null &&
      local > 0 &&
      total != null &&
      local <= total &&
      total <= 100 &&
      hub &&
      w.shared &&
      currentPeriod &&
      !w.stale &&
      (!w.incomplete || w.partialLocal) &&
      asOf &&
      asOf >= w.start &&
      asOf <= now &&
      now - asOf <= 180_000 &&
      !peers.some(known)
    ) {
      return {
        ...missing(
          w.partialLocal
            ? "Partial estimate from verified local steps"
            : "Local estimate · waiting for peer reports",
          local,
          false,
        ),
        others: total - local,
      };
    }
    return missing("Waiting for matching usage reports", null, false);
  }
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
  if (
    peers.length &&
    (hub?.error ||
      peers.some(
        (p) =>
          p.lastSeen === null ||
          !Number.isFinite(p.lastSeen) ||
          p.lastSeen < w.start ||
          p.lastSeen > now ||
          now - p.lastSeen > 120_000 ||
          Math.abs(p.lastSeen - asOf) > 120_000,
      ))
  )
    return missing("Waiting for a member update", personalUsed, true);
  if (peers.some((p) => p.used === null || !Number.isFinite(p.used) || p.used < 0))
    return missing("Member share unknown", personalUsed, true);
  const shared = peers.reduce((n, p) => n + p.used!, 0);
  const rest = total - personalUsed - shared;
  if (rest < -1e-9) return missing("Estimates exceed reported usage", personalUsed, true);
  return {
    localTokens,
    me: personalUsed,
    peers,
    others: Math.abs(rest) < 1e-9 ? 0 : rest,
    note: w.split === "partial" ? "Partial shared data" : "",
  };
}

// A dated bar must use its own total and every share from the same poll.
// Never derive today's remainder by subtracting yesterday's estimates.
export function panelUsage(props: Props) {
  const { w, now, hub } = props;
  const d = distribution(props);
  const saved = w.savedSplit;
  if (
    !saved ||
    !hub ||
    !w.shared ||
    !w.end ||
    now >= w.end ||
    saved.at > now ||
    saved.at < w.start ||
    (w.total != null && w.total < saved.total) ||
    (d.me != null &&
      (d.others != null || w.members.some((m) => m.projected)) &&
      (w.localEstimate != null || !hub.error))
  )
    return { d };
  const me = w.members.findIndex((m) => m.member === hub.member);
  if (me < 0 || saved.shares.length !== w.members.length) return { d };
  const peers = w.members
    .flatMap((m, i) =>
      i === me
        ? []
        : [
            {
              ...m,
              ...person(hub, m.member),
              used: saved.shares[i],
            },
          ],
    )
    .sort((a, b) => a.color - b.color);
  const others = saved.total - saved.shares.reduce((sum, n) => sum + n, 0);
  if (others < -1e-9) return { d };
  return {
    saved,
    d: { ...d, me: saved.shares[me], peers, others: Math.max(0, others), note: "Last shared reading" },
  };
}
