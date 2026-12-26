import { Info } from "./Info.js";
import { waitingPeers, type distribution } from "../distribution.js";
import { personClass } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { count, percent } from "./format.js";

type Props = { saved?: boolean; d: ReturnType<typeof distribution>; w: QuotaWindow; hub: Dashboard["hub"] };
const unassigned = "Others includes unassigned usage, rounding and any untracked work of your own.";

// Who spent what, in points of the whole subscription, next to each quota.
export function Distribution({ d, w, hub, saved }: Props) {
  const partial = w.mac?.status === "partial";
  const note = [partial && "Partial Mac data", d.note].filter(Boolean).join(" · ");
  const waiting = saved ? [] : waitingPeers(w, hub);
  const budget = w.source === "budget" && w.personalUsed !== null;
  const figure = (name: string, kind: string, value: string, cap?: number, hint?: string) => (
    <span key={kind + name} title={hint}>
      <i aria-hidden="true" className={"qs-dot " + kind} />
      {name} <strong>{value}</strong>
      {cap !== undefined && " of " + percent(cap)}
    </span>
  );
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        (hub?.selfName ?? "Me") + (!saved && w.localEstimate != null && d.me != null ? " (local)" : ""),
        "aq-me",
        budget ? percent(w.personalUsed) : percent(d.me, true),
        w.cap,
        saved ? undefined : count(d.localTokens) + " tokens",
      )}
      {budget && <span>of my token budget</span>}
      {d.peers.map((p) =>
        figure(
          p.name,
          personClass(p.color),
          percent(p.used, true),
          p.cap,
          saved ? undefined : count(p.tokens) + " tokens",
        ),
      )}
      {waiting.map((p) => figure(p.name, personClass(p.color), "—", p.cap, "No usage report yet"))}
      <span className="qs-rest">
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
      </span>
    </div>
  );
}
