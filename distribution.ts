import type { AppShares, CompactWindow, Dashboard, Member, Person, QuotaWindow } from "./types.js";
import { hermesContact, hubCurrent } from "./types.js";

export const overMeterNotice = "A model estimate exceeded plan usage and was excluded.";

type Props = { w: QuotaWindow; now: number; hub: Dashboard["hub"] };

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

// Describe this seat only. Another participant's rejected estimate must
// never become the explanation for every dash in the legend.
export function memberHint({ w, hub, now }: Props, m: Member, used: number | null) {
  if (used != null && !w.activityEstimate) {
    if (m.projected && m.partialEstimate)
      return "Only models with matching rates are included. Unpriced activity remains unassigned.";
    if (m.partialEstimate) return "Only the verified part of this report is included.";
    if (m.projected) return "Estimated from matching models on the publisher’s device.";
    return;
  }
  const active = m.models.filter((r) => r.tokens > 0);
  const named = active.filter((r) => !/^(unknown|default|auto|inherit)$/i.test(r.model.trim()));
  const unknown = named.length < active.length;
  const astra = named.length === 1 && named[0].model === "gpt-6.3-astra";
  if (used != null && w.activityEstimate) {
    const source = w.activityEstimate.proxy
      ? astra ? "Uses the publisher’s average Astra cost." : "Some models use the publisher’s average cost."
      : "Uses reported model weights.";
    return "Provisional share of plan usage based on recorded activity. " + source +
      (unknown ? " Activity with an unknown model was excluded." : "");
  }
  if (!w.end || now >= w.end) return "Waiting for the new usage period.";
  if (hub?.error) return "The Hub could not refresh the usage reports.";
  if (w.split === "incompatible") return "The plan or model weights differ between devices.";
  if (w.source === "budget" || w.budget) return "A local budget does not measure shared plan usage.";
  if (m.lastSeen == null) return "No report from this member for this period.";
  if (!currentMeter(w, now)) return "Waiting for a current plan reading.";
  if (!aligned(w, now, m)) return "The member’s report and the plan reading are too far apart.";
  if (m.assumedAstra) return "The report assumes Astra for activity with no verified model.";
  if (m.overMeter) {
    return (astra ? "The Astra estimate exceeds total plan usage." : overMeterNotice) +
      (unknown ? " Activity with an unknown model was excluded." : "");
  }
  if (unknown && !named.length) return "The report contains activity but no verified model.";
  if (unknown) return "Some models are unknown. The known models have no matching cost estimate yet.";
  if (m.projected) return "Waiting for a matching report from the plan publisher.";
  if (!m.tokens) return "No confirmed usage reading for this member yet.";
  return "Activity was reported without a comparable cost estimate for this period.";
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

export function planComponents(me: number | null, apps?: AppShares, hermesEstimate?: number) {
  const linked = separateHermes(me, apps);
  if (linked) return linked;
  // The member price may be newer than both parts of a cached app split.
  if (me != null && apps && !matchesApps(me, apps)) return { local: me, hermes: null };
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
export function tokenReportState(w: QuotaWindow, now: number): CompactWindow["tokenReportState"] {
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
export function activityReportState({ w, now, hub }: Props): CompactWindow["tokenReportState"] {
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
function waitingPeers(w: QuotaWindow, hub: Dashboard["hub"]) {
  if (!w.shared || !hub) return [];
  return w.members
    .filter((m) => m.member !== hub.member && m.lastSeen === null)
    .map((m) => ({ ...m, ...person(hub, m.member), used: null }));
}

// Only the display is rescaled. A missing price stays missing and unused
// capacity is never assigned to a participant. The Hub and guard use raw reports.
export function planScale(total: number | null | undefined, prices: (number | null)[]) {
  const sum = prices.reduce<number>((n, price) => n + (price ?? 0), 0);
  return total != null && total > 0 && sum > total + 1e-9 ? total / sum : 1;
}

function scaledApps(apps: AppShares | undefined, scale: number) {
  if (!apps || scale === 1) return apps;
  return {
    ...apps,
    bb: apps.bb * scale,
    desktop: apps.desktop * scale,
    ...(apps.hermes != null && { hermes: apps.hermes * scale }),
  };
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

// A preview always uses one completed poll. During the short wait for
// the next Hub read it may be shown with its original time, provided
// the same window, meter and verified subtotal still apply.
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
    w.start === preview.start && w.asOf != null && w.asOf >= preview.at && w.total === preview.total &&
    preview.at >= w.start && now - preview.at <= 120_000 &&
    w.mac?.checkedAt === w.asOf && w.localEstimate != null && Math.abs(w.localEstimate - preview.local) < 1e-8 &&
    me != null && Math.abs(me - preview.local) < 1e-8 && preview.hermes > 0 && preview.hermes <= preview.total
  )
    return preview;
}

// Values here are percentage points of the whole subscription, never shares
// of tokens, a personal allocation, or a combination of two reset windows.
export function distribution(props: Props) {
  const d = estimates(props);
  const { w } = props;
  const agent = hermesEstimate(props);
  // Match the original subtotal before scaling. A local preview never
  // changes the shared bar or the relative prices seen by other clients.
  const preview = partialHermesEstimate(props, d.me);
  const conflict = preview && preview.local + preview.hermes +
    d.peers.reduce((sum, p) => sum + (p.used ?? 0), 0) > preview.total + 1e-8;
  const overMeter = w.shared && w.split === "waiting" && props.hub && !props.hub.error &&
    currentMeter(w, props.now) && w.members.some((m) =>
      m.overMeter && aligned(w, props.now, m) &&
      (m.member === props.hub?.member ? d.me == null : d.peers.some(p => p.member === m.member && p.used == null)));
  // A linked agent is already included in the member price. If that
  // price is missing, its independent estimate can stand alone.
  const scale = w.shared && currentMeter(w, props.now)
    ? planScale(w.total, [d.me ?? agent ?? null, ...d.peers.map((p) => p.used)])
    : 1;
  return {
    ...d,
    scale,
    ...(preview && { partialHermes: preview.hermes }),
    ...(preview?.byPlan && { hermesByPlan: true }),
    ...(conflict && { hermesConflict: true }),
    ...(overMeter && { overMeter: true }),
    ...(preview && preview.at !== w.asOf && { partialHermesAt: preview.at }),
    me: d.me == null ? null : d.me * scale,
    peers: d.peers.map((p) => ({ ...p, used: p.used == null ? null : p.used * scale })),
    apps: scaledApps(w.apps, scale),
    hermesEstimate: agent == null ? undefined : agent * scale,
  };
}

export function ownPartial(d: ReturnType<typeof distribution>) {
  return d.me != null && "ownPartialEstimate" in d && !!d.ownPartialEstimate;
}

function estimates({ w, now, hub }: Props) {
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
    const known = me != null || estimates.some((p) => p.used != null);
    return {
      localTokens,
      me,
      peers: estimates,
      others: null as number | null,
      ...(known && current && { separateEstimates: true }),
      note,
    };
  };
  if (live && own && hub && !hub.error && total != null && w.split === "waiting") {
    const publisher = hub.roster?.find((r) => r.pool === w.policy.pool)?.publisher;
    const anchor = w.members.find((m) => m.member === publisher);
    const hasAnchor = !!anchor && !anchor.projected && priced(anchor, anchor.independent) != null;
    const preview = (m: Member) => {
      // The last zero is still a valid historical report. It cannot
      // describe a seat where new activity has yet to be priced.
      const value = m.independent ?? (m === own ? null : m.used);
      if (value === 0 && (m.tokens > 0 || (m === own && (localTokens > 0 || w.remoteUsage?.tokens))))
        return null;
      // Older Hubs can project unlabelled activity using an assumed model.
      // That projection cannot establish this participant's percentage.
      return m.assumedAstra || (m.projected && !hasAnchor) ? null : priced(m, value);
    };

    // A peer's price comes from the Hub. Computing a second price with
    // this device's model rates makes the two viewers disagree.
    const estimates = peers.map((p) => ({ ...p, used: preview(p) }));
    if (w.modelEstimate && w.apps && aligned(w, now, own)) {
      const direct = preview(own);
      const appsTotal = w.apps.bb + w.apps.desktop + (w.apps.hermes ?? 0);
      const me = direct ?? appsTotal;
      const ownPartialEstimate = direct != null ? !!own.partialEstimate : !!w.partialLocal;
      const rest = total - me - estimates.reduce((n, p) => n + (p.used ?? 0), 0);
      const conflict = rest < -1e-9;
      const missingPeer = estimates.some((p) => p.used == null && p.tokens > 0);
      const partial = ownPartialEstimate || estimates.some((p) => p.used != null && p.partialEstimate);
      const newer = Math.abs(me - appsTotal) >= 1e-8 ||
        estimates.some((p) => p.used != null && p.lastSeen != null && p.lastSeen > asOf!);
      return {
        localTokens,
        me: me <= total ? me : null,
        ...(direct != null && own.projected && { ownProjected: true }),
        peers: estimates,
        others: conflict || missingPeer || partial || newer ? null : Math.max(0, rest),
        ...(missingPeer || partial || newer || conflict ? { separateEstimates: true, ownPartialEstimate } : {}),
        note: partial ? "Estimated from recorded activity"
          : missingPeer ? "Waiting for matching usage reports"
          : newer || conflict ? "" : "Estimated from local model usage",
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
    if (me != null || estimates.some((p) => p.used != null)) {
      const mine = me ?? (localAvailable ? local : null);
      const ownPartialEstimate = me != null ? !!own.partialEstimate : localAvailable && partialLocal;
      return {
        localTokens,
        me: mine,
        peers: estimates,
        others: null,
        separateEstimates: true,
        ownPartialEstimate,
        note: ownPartialEstimate || estimates.some((p) => p.used != null && p.partialEstimate)
          ? "Estimated from recorded activity"
          : w.members.some((m) => m.projected && preview(m) != null) ? "Estimated from matching models" : "",
        ...(me != null && own.projected && { ownProjected: true }),
      };
    }
    if (localAvailable) {
      const missingPeer = peers.some((p) => p.tokens > 0);
      return {
        ...missing(
          partialLocal
            ? "Estimated from verified local steps"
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
    note: w.split === "partial" ? "Reported activity" : "",
  };
}

function datedSplit({ w, now, hub }: Props) {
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
function previousEstimates(w: QuotaWindow, prior: ReturnType<typeof datedSplit>) {
  if (!prior) return;
  const { saved, me } = prior;
  const visible = (value: number | undefined, tokens: number) =>
    value === 0 && tokens > 0 ? undefined : value;
  const member = saved.shares[me];
  const apps = saved.apps;
  const agent = apps?.hermes != null && matchesApps(member, apps)
    ? apps.hermes : saved.activity?.hermes;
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

function lastEstimate({ w, now, hub }: Props, m: Member) {
  const last = m.lastEstimate;
  if (m.member === hub?.member && (w.remoteUsage || !last?.used ||
      (hub.hermesQuota?.subscription === w.subscription && hub.hermesQuota.pool === w.policy.pool))) return;
  if (last && w.shared && hub && hub.reportsEnabled !== false &&
      w.deviceShare === 100 && w.policy.automatic !== false && !w.budget && !w.inactive && !w.calibrating &&
      w.source !== "budget" && w.split !== "incompatible" && w.end && now < w.end &&
      last.at >= w.start && last.at <= now && last.at > (w.savedSplit?.at ?? 0) &&
      last.used >= 0 && last.used <= last.total && (last.used > 0 || !m.tokens) &&
      (w.total == null || w.total >= last.total)) return last;
}

// A dated bar must use its own total and every share from the same poll.
function selectReading(props: Props) {
  const { w, now, hub } = props;
  const d = distribution(props);
  const prior = datedSplit(props);
  const current = { d, saved: undefined, history: previousEstimates(w, prior) };
  // On every split path a current percentage wins. Only fill individual
  // gaps with dated labels, without substituting an entire historical bar.
  const hasPrice = d.me != null || d.peers.some((p) => p.used != null);
  if (
    !prior ||
    !hub ||
    w.members.some((m) => lastEstimate(props, m)) ||
    d.scale < 1 ||
    (hasPrice && !hub.error) ||
    (d.me != null && d.others != null && w.localEstimate != null)
  )
    return current;
  const { saved, me, others } = prior;
  // The local ledger can be ahead of the last upload, or vice versa.
  // Neither a late peer nor an older zero can erase this seat's activity.
  if (saved.apps?.hermes != null && current.history?.obsoleteComponent) return current;
  if (saved.shares[me] === 0 &&
      (Math.max(d.localTokens, w.members[me].tokens) > (saved.counts?.[me] ?? 0) ||
        (w.remoteUsage?.tokens ?? 0) > (saved.apps?.hermesTokens ?? 0))) return current;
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
    return current;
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
    history: undefined,
    d: { ...d, me: saved.shares[me], peers, others: saved.activity ? null : others, apps: saved.apps,
      hermesEstimate: saved.activity?.hermes, note: saved.activity ? "Saved activity estimate" : "" },
  };
}

// The dashboard and the compact RPC use the same selected price, timestamp
// and reason for each missing share. Only the allowlisted reading crosses
// the compact RPC boundary. Member IDs, counters and models stay local.
export function panelUsage(props: Props) {
  const { w, hub } = props;
  const { d, saved, history } = selectReading(props);
  const { local, hermes } = planComponents(d.me, d.apps, d.hermesEstimate);
  const self = w.members.find((m) => m.member === hub?.member);
  const selfHint = !saved && self && local == null ? memberHint(props, self, null) : undefined;
  const lastMe = !saved && local == null && self ? lastEstimate(props, self) : undefined;
  const previousMe = local == null ? lastMe?.used ?? history?.me : undefined;
  const previousAt = lastMe?.at ?? history?.at;
  const previousHermes = hermes == null && d.partialHermes == null ? history?.hermes : undefined;
  const peers: NonNullable<CompactWindow["peers"]> = [];
  function addPeer(p: Member & Person & { newActivity?: boolean }, reported: boolean) {
    const last = !saved && p.used == null ? lastEstimate(props, p) : undefined;
    const previousUsed = p.used == null ? last?.used ?? history?.peer(p.member) : undefined;
    // A newer self estimate must not redate a peer from an older split.
    const peerAt = last?.at ?? (lastMe && previousUsed != null ? history?.at : undefined);
    const hint = saved ? undefined : memberHint(props, p, p.used);
    peers.push({
      name: p.name,
      color: p.color,
      cap: p.cap,
      used: p.used,
      ...(reported && { reported: true }),
      ...(!saved && p.partialEstimate && p.used != null && { partialEstimate: true }),
      ...(previousUsed != null && { previousUsed }),
      ...(peerAt != null && { previousAt: peerAt }),
      ...(last?.partial && { previousPartial: true }),
      ...(hint && { hint }),
      ...(p.newActivity && { newActivity: true }),
    });
  }
  for (const p of d.peers) addPeer(p, true);
  if (!saved) for (const p of waitingPeers(w, hub)) addPeer(p, false);
  const { apps, me, others, hermesEstimate, partialHermes } = d;
  const reportState = !saved && activityReportState(props);
  const latestTotal = saved && w.total != null && w.total > saved.total ? w.total : w.latestTotal;
  const reading = {
    source: w.source,
    ...(w.modelEstimate != null && { modelEstimate: w.modelEstimate }),
    total: saved?.total ?? w.total,
    me,
    others,
    ...(saved && { savedAt: saved.at }),
    ...(!w.stale && latestTotal != null && { latestTotal }),
    ...(reportState && { tokenReportState: reportState }),
    ...(d.scale < 1 && { normalized: true }),
    ...(hub?.selfName && hub.selfName !== "Me" && { selfName: hub.selfName }),
    ...(hermesEstimate != null && { hermesEstimate }),
    ...(partialHermes != null && { partialHermes }),
    ...(d.hermesByPlan && { hermesByPlan: true }),
    ...(d.hermesConflict && { hermesConflict: true }),
    ...(!saved && d.overMeter && { overMeter: true }),
    ...(d.partialHermesAt != null && { partialHermesAt: d.partialHermesAt }),
    ...(apps && me != null && {
      apps: { bb: apps.bb, desktop: apps.desktop, ...(apps.hermes != null && { hermes: apps.hermes }) },
    }),
    ...(selfHint && { selfHint }),
    ...(!saved && d.scale === 1 && ownPartial(d) && { ownPartialEstimate: true }),
    ...(peers.length && { peers }),
    ...(previousAt != null && (previousMe != null || previousHermes != null || peers.some((p) => p.previousUsed != null && p.previousAt == null)) && {
      previous: {
        at: previousAt,
        ...(previousMe != null && { me: previousMe }),
        ...(previousHermes != null && { hermes: previousHermes }),
      },
    }),
  };
  return { d, saved, local, hermes, reading };
}
