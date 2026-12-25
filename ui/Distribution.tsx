import { Info } from "./Info.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { count, percent, shortCount } from "./format.js";

type Props = { w: QuotaWindow; now: number; hub: Dashboard["hub"] };
const unassigned = "Others includes unassigned usage, rounding and any untracked work of your own.";

// A clipped local estimate does not prove everyone else spent zero.
export function clippedEstimate(w: QuotaWindow) {
  return !!(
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
    w.shared && hub ? w.members.filter((m) => m.member !== hub.member && m.lastSeen !== null) : [];
  const localTokens =
    w.deviceShare !== 100 && own?.lastSeen != null ? Math.max(w.tokens, own.tokens) : w.tokens;
  const tokens = peers.reduce((n, m) => n + m.tokens, 0);
  const missing = (note: string, me: number | null = null) => ({
    localTokens,
    peers,
    tokens,
    me,
    friend: null,
    others: null,
    note,
  });
  if (w.source === "budget" || (w.budget ?? w.policy.budget)) return missing("Local budget only");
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
  if (clippedEstimate(w) || personalUsed > total) return missing("Estimate exceeds reported usage");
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
    return missing("Waiting for a member update", personalUsed);
  if (peers.some((p) => p.used === null || !Number.isFinite(p.used) || p.used < 0))
    return missing("Member share unknown", personalUsed);
  const friend = peers.reduce((n, p) => n + p.used!, 0);
  const rest = total - personalUsed - friend;
  if (rest < -1e-9) return missing("Estimates exceed reported usage");
  return {
    localTokens,
    peers,
    tokens,
    me: personalUsed,
    friend,
    others: Math.abs(rest) < 1e-9 ? 0 : rest,
    note: "",
  };
}

export function Distribution(props: Props) {
  const { w } = props;
  const d = distribution(props);
  const partial = w.mac?.status === "partial";
  const note = [partial && "Partial Mac data", d.note].filter(Boolean).join(" · ");
  const waiting =
    w.shared &&
    !d.peers.length &&
    w.members.some((m) => m.member !== props.hub?.member && m.lastSeen === null);
  function figure(name: string, value: number | null, tokens: number | null, hint = "") {
    return (
      <span title={[hint, tokens === null ? "" : count(tokens) + " tokens"].filter(Boolean).join(" · ")}>
        {name}{" "}
        <strong>
          {value === null && tokens !== null ? shortCount(tokens) + " tok" : percent(value, true)}
        </strong>
      </span>
    );
  }
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure("Me", d.me, d.localTokens)}
      {d.peers.length > 0
        ? figure(
            d.peers.length > 1 ? "Friends" : "Friend",
            d.friend,
            d.tokens,
            d.peers.map((m) => m.member).join(", "),
          )
        : waiting && figure("Friend", null, null, "Waiting for first sync")}
      {figure("Others", d.others, null)}
      {note && (
        <b className="warn" title={note} aria-label={note}>
          *
        </b>
      )}
      <Info label="Usage details">
        {note && <strong>{note}. </strong>}
        Plan {percent(w.total)} · My cap {percent(w.cap)} · {count(d.localTokens)} tokens.
        {w.mac?.checkedAt
          ? " BB " + count(w.mac.bbTokens) + " · Desktop " + count(w.mac.desktopTokens) + "."
          : ""}
        {waiting && " Waiting for the first friend sync."} Shares are estimates against the full plan
        limit.
        {d.peers.length > 0 && " Friend usage comes from the Hub."} {unassigned}
        {partial && " Missing Mac activity may count toward Others."}
        {d.others === null && " Token counts alone don’t determine percentages."}
      </Info>
    </div>
  );
}
