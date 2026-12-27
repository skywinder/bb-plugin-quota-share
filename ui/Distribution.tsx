import { Info } from "./Info.js";
import { waitingPeers, type distribution } from "../distribution.js";
import { personClass, separateHermes } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { count, percent, dateTime, portionPercent, shortCount } from "./format.js";

type Props = {
  byTokens?: boolean;
  saved?: boolean;
  d: ReturnType<typeof distribution>;
  w: QuotaWindow;
  hub: Dashboard["hub"];
  now: number;
};

export function Distribution({ d, w, hub, saved, now, byTokens }: Props) {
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
    !w.members.some((m) => m.projected) &&
    d.me == null;
  const hermes =
    separate?.hermes ?? (standalone && recent(own?.lastSeen) ? w.remoteUsage?.estimate : undefined);
  // Independent member reports include their linked agent once.
  const independent = standalone && recent(own?.lastSeen) ? own?.independent : undefined;
  const local = independent != null && independent >= (hermes ?? 0) ? independent - (hermes ?? 0) : null;
  const mine = separate?.local ?? d.me ?? local;
  const projected = !saved && "assumedAstra" in d;
  const assumedAstra = projected && d.assumedAstra;
  const share = (value: number | null) =>
    w.modelEstimate || separate ? portionPercent(value, true) : percent(value, true);
  const figure = (
    name: string,
    kind: string,
    value: string,
    cap?: number,
    report?: number | string,
    at?: number,
    assumed?: boolean,
  ) => (
    <span key={kind + name} title={typeof report === "number" ? count(report) + " tokens" : report}>
      <i aria-hidden="true" className={"qs-dot " + kind} />
      {name}{" "}
      {byTokens && typeof report === "number" && !value.endsWith(" tok") ? (
        <>
          <strong>{shortCount(report)} tok</strong>
          {value !== "—" && " · " + value}
        </>
      ) : (
        <strong>{value}</strong>
      )}
      {cap !== undefined && (value.endsWith(" tok") ? " · cap " : " of ") + percent(cap)}
      {assumed && <small> · Astra assumed</small>}
      {at != null && <small> · {dateTime(at)}</small>}
    </span>
  );
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        name + (!saved && !projected && w.localEstimate != null && d.me != null ? " (local)" : ""),
        "aq-me",
        budget ? percent(w.personalUsed) : mine == null ? shortCount(d.localTokens) + " tok" : share(mine),
        separate ? undefined : (w.invitedCap ?? w.cap),
        saved ? undefined : d.localTokens,
        undefined,
        assumedAstra,
      )}
      {budget && <span>of my token budget</span>}
      {(hermes != null || (!saved && w.remoteUsage)) &&
        figure(
          "Hermes",
          "aq-source-2",
          portionPercent(hermes ?? null, true),
          undefined,
          saved ? undefined : w.remoteUsage?.tokens,
        )}
      {d.peers.map((p) =>
        figure(
          p.name,
          personClass(p.color),
          p.used == null && !(standalone && recent(p.lastSeen) && p.independent != null)
            ? shortCount(p.tokens) + " tok"
            : share(p.used ?? p.independent ?? null),
          separate ? undefined : p.cap,
          saved ? undefined : p.tokens,
          !saved && p.used != null && p.lastSeen && !recent(p.lastSeen) ? p.lastSeen : undefined,
          !saved && p.used != null && p.assumedAstra,
        ),
      )}
      {waiting.map((p) => figure(p.name, personClass(p.color), "—", p.cap, "No usage report yet"))}
      <span className="qs-rest">
        {!byTokens && d.others != null && figure("Others", "aq-rest", share(d.others))}
        <Info label={note ? "Who used what · " + note : "Who used what"}>
          {note && <strong>{note}. </strong>}
          {byTokens &&
            "Bar length shows plan usage. Colors compare reported tokens for this period. Costs vary by model and cache use. "}
          Each percentage is a share of the full subscription.
          {separate && " Hermes is listed separately and counts toward " + name + "’s quota."}
          {w.modelEstimate &&
            " Member estimates use this Mac’s average input, output and cache mix for each matching model. They do not control pauses."}{" "}
          {projected &&
            "The Hub uses the publisher’s average cost per token for matching models this period. Only reported tokens are included. Gaps can lower the estimate. These estimates never trigger a pause. "}
          {!saved &&
            (assumedAstra || d.peers.some((p) => p.used != null && p.assumedAstra)) &&
            "Unlabelled Codex tokens use the GPT-6.3 Astra rate for estimates. "}
          Others includes unassigned usage, rounding and untracked work.
        </Info>
      </span>
    </div>
  );
}
