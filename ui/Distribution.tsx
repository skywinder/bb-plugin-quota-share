import { Info } from "./Info.js";
import { waitingPeers, type distribution } from "../distribution.js";
import { personClass, separateHermes } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { count, percent, dateTime, portionPercent } from "./format.js";

type Props = {
  saved?: boolean;
  d: ReturnType<typeof distribution>;
  w: QuotaWindow;
  hub: Dashboard["hub"];
  now: number;
};

export function Distribution({ d, w, hub, saved, now }: Props) {
  const partial = w.mac?.status === "partial";
  const note = [partial && "Partial Mac data", d.note].filter(Boolean).join(" · ");
  const waiting = saved ? [] : waitingPeers(w, hub);
  const budget = w.source === "budget" && w.personalUsed !== null;
  const apps = saved ? w.savedSplit?.apps : w.apps;
  const separate = separateHermes(d.me, apps);
  const name = hub?.selfName ?? "Me";
  const recent = (at?: number | null) => at != null && at >= w.start && at <= now && now - at <= 120000;
  const own = w.members.find((m) => m.member === hub?.member);
  const standalone =
    !saved &&
    !w.stale &&
    !hub?.error &&
    w.end &&
    w.end > now &&
    !w.approximateStart &&
    w.split === "waiting" &&
    d.me == null;
  const hermes =
    separate?.hermes ?? (standalone && recent(own?.lastSeen) ? w.remoteUsage?.estimate : undefined);
  // Independent member reports include their linked agent once.
  const independent = standalone && recent(own?.lastSeen) ? own?.independent : undefined;
  const local = independent != null && independent >= (hermes ?? 0) ? independent - (hermes ?? 0) : null;
  const mine = separate?.local ?? d.me ?? local;
  const share = (value: number | null) =>
    w.modelEstimate || separate ? portionPercent(value, true) : percent(value, true);
  const figure = (name: string, kind: string, value: string, cap?: number, hint?: string, at?: number) => (
    <span key={kind + name} title={hint}>
      <i aria-hidden="true" className={"qs-dot " + kind} />
      {name} <strong>{value}</strong>
      {cap !== undefined && " of " + percent(cap)}
      {at != null && <small> · {dateTime(at)}</small>}
    </span>
  );
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        name + (!saved && w.localEstimate != null && d.me != null ? " (local)" : ""),
        "aq-me",
        budget ? percent(w.personalUsed) : share(mine),
        separate ? undefined : w.cap,
        saved ? undefined : count(d.localTokens) + " tokens",
      )}
      {budget && <span>of my token budget</span>}
      {(hermes != null || (!saved && w.remoteUsage)) &&
        figure(
          "Hermes",
          "aq-source-2",
          portionPercent(hermes ?? null, true),
          undefined,
          !saved && w.remoteUsage ? count(w.remoteUsage.tokens) + " tokens" : undefined,
        )}
      {d.peers.map((p) =>
        figure(
          p.name,
          personClass(p.color),
          share(p.used ?? (standalone && recent(p.lastSeen) ? (p.independent ?? null) : null)),
          separate ? undefined : p.cap,
          saved ? undefined : count(p.tokens) + " tokens",
          !saved && p.used != null && p.lastSeen && !recent(p.lastSeen) ? p.lastSeen : undefined,
        ),
      )}
      {waiting.map((p) => figure(p.name, personClass(p.color), "—", p.cap, "No usage report yet"))}
      <span className="qs-rest">
        {figure("Others", "aq-rest", share(d.others))}
        {note && (
          <b className="warn" title={note} aria-label={note}>
            *
          </b>
        )}
        <Info label="Who used what">
          {note && <strong>{note}. </strong>}
          Each percentage is a share of the full subscription.
          {separate && " Hermes is listed separately and counts toward " + name + "’s quota."}
          {w.modelEstimate &&
            " Member estimates use this Mac’s average input, output and cache mix for each matching model. They do not control pauses."}{" "}
          Others includes unassigned usage, rounding and untracked work.
        </Info>
      </span>
    </div>
  );
}
