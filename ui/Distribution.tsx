import { Info } from "./Info.js";
import { person, type distribution } from "../distribution.js";
import { personClass } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { count, percent, shortCount } from "./format.js";

type Props = { d: ReturnType<typeof distribution>; w: QuotaWindow; hub: Dashboard["hub"] };
const unassigned = "Others includes unassigned usage, rounding and any untracked work of your own.";

// Who spent what, in points of the whole subscription, next to each quota.
export function Distribution({ d, w, hub }: Props) {
  const partial = w.mac?.status === "partial";
  const note = [partial && "Partial Mac data", d.note].filter(Boolean).join(" · ");
  const waiting =
    w.shared && hub ? w.members.filter((m) => m.member !== hub.member && m.lastSeen === null) : [];
  const budget = w.source === "budget" && w.personalUsed !== null;
  const figure = (name: string, kind: string, value: string, cap?: number, hint?: string) => (
    <span key={kind + name} title={hint}>
      <i aria-hidden="true" className={"qs-dot " + kind} />
      {name} <strong>{value}</strong>
      {cap !== undefined && (value.endsWith("tok") ? " · quota " : " of ") + percent(cap)}
    </span>
  );
  const show = (value: number | null, tokens: number) =>
    value === null ? shortCount(tokens) + " tok" : percent(value, true);
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        "Me",
        "aq-me",
        budget ? percent(w.personalUsed) : show(d.me, d.localTokens),
        w.cap,
        count(d.localTokens) + " tokens",
      )}
      {budget && <span>of my token budget</span>}
      {d.peers.map((p) =>
        figure(p.name, personClass(p.color), show(p.used, p.tokens), p.cap, count(p.tokens) + " tokens"),
      )}
      {waiting.map((p) => {
        const { name, color } = person(hub, p.member);
        return figure(name, personClass(color), "—", p.cap, "Waiting for first sync");
      })}
      {figure("Others", "aq-rest", percent(d.others, true))}
      {note && (
        <b className="warn" title={note} aria-label={note}>
          *
        </b>
      )}
      <Info label="Who used what">
        {note && <strong>{note}. </strong>}
        Shares are estimates against the full plan. {unassigned}
        {partial && " Missing Mac activity may count toward Others."}
      </Info>
    </div>
  );
}
