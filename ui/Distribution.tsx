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
  const parts = [
    { name: "Me", value: d.me, color: "var(--brand)", tokens: d.localTokens, hint: "" },
    ...(d.peers.length
      ? [
          {
            name: d.peers.length > 1 ? "Friends" : "Friend",
            value: d.friend,
            color: "color-mix(in oklch,#7784ef 78%,var(--ink))",
            tokens: d.tokens,
            hint: d.peers.map((m) => m.member).join(", "),
          },
        ]
      : []),
    { name: "Others", value: d.others, color: "var(--soft)", tokens: null, hint: "" },
  ];
  return (
    <section
      className="flow close"
      aria-label="Subscription usage by member"
      style={{ padding: "0 4px" }}
    >
      <div className="row" style={{ fontSize: 12, columnGap: 14, rowGap: 3 }}>
        <span className="note">Subscription {percent(w.total)}</span>
        {parts.map(({ name, value, color, tokens, hint }) => (
          <span
            key={name}
            title={[hint, tokens === null ? "" : count(tokens) + " tokens"].filter(Boolean).join(" · ")}
          >
            <span
              aria-hidden
              style={{
                display: "inline-block",
                background: color,
                width: 7,
                height: 7,
                borderRadius: "50%",
                marginRight: 5,
              }}
            />
            {name} <strong>{percent(value, true)}</strong>
            {d.others === null && tokens !== null && (
              <small>{" · " + shortCount(tokens) + " tokens"}</small>
            )}
          </span>
        ))}
        <Info label="Usage details">
          Shares are estimates against the full plan limit.
          {d.peers.length > 0 && " Friend usage comes from the Hub."} {unassigned}
          {partial && " Missing Mac activity may count toward Others."}
          {d.others === null &&
            " A dash means the readings can’t be compared. Token counts alone don’t determine percentages."}
        </Info>
      </div>
      {d.others !== null && (
        <div className="track" aria-hidden style={{ height: 5 }}>
          {parts.map(
            ({ name, value, color }) =>
              value !== null &&
              value > 0 && <span key={name} style={{ width: value + "%", background: color }} />,
          )}
        </div>
      )}
      {(d.note || partial) && (
        <small className="warn">
          {[partial && "Partial Mac data", d.note].filter(Boolean).join(" · ")}
        </small>
      )}
    </section>
  );
}
