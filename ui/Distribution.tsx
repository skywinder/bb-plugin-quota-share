import { Info } from "./Info.js";
import { hermesEstimate, previousEstimates, waitingPeers, type panelUsage } from "../distribution.js";
import { ColorDot, planComponents, separateHermes } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { dateTime, percent, portionPercent } from "./format.js";

type Props = {
  saved?: boolean;
  d: ReturnType<typeof panelUsage>["d"];
  w: QuotaWindow;
  hub: Dashboard["hub"];
  now: number;
};

function components(props: Props) {
  const { d, w, saved } = props;
  return planComponents(d.me, saved ? w.savedSplit?.apps : w.apps, saved ? undefined : hermesEstimate(props),
    !saved && "partialHermes" in d ? d.partialHermes : undefined);
}

export function hermesPlanShare(props: Props) {
  return components(props).hermes ?? undefined;
}

export function Distribution(props: Props) {
  const { d, w, hub, saved } = props;
  const partial = w.mac?.status === "partial";
  const note = [partial && "Partial Mac data", d.note].filter(Boolean).join(" · ");
  const waiting = saved ? [] : waitingPeers(w, hub);
  const budget = w.source === "budget" && w.personalUsed !== null;
  const separate = separateHermes(d.me, saved ? w.savedSplit?.apps : w.apps);
  const name = hub?.selfName ?? "Me";
  const ownPartial = !saved && "ownPartialEstimate" in d && d.ownPartialEstimate;
  const { local, hermes } = components(props);
  const projected = !saved && ("assumedAstra" in d || d.peers.some((p) => p.projected && p.used != null));
  const assumedAstra = !saved && "assumedAstra" in d && !!d.assumedAstra;
  const history = saved ? undefined : previousEstimates(props);
  const share = (value: number | null, previous?: number) =>
    value == null
      ? history && previous != null
        ? percent(previous, true) + " · Last reading " + dateTime(history.at)
        : "Pending"
      : w.modelEstimate || hermes != null
        ? portionPercent(value, true)
        : percent(value, true);
  const figure = (name: string, kind: string | number, value: string, cap?: number, assumed?: boolean) => (
    <span key={kind + name}>
      <ColorDot color={kind} />
      {name} <strong>{value}</strong>
      {cap !== undefined && (value.endsWith("%") ? " of " : " · cap ") + percent(cap)}
      {assumed && <small> · Astra assumed</small>}
    </span>
  );
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        name + (ownPartial
          ? " (partial)"
          : !saved && !projected && w.localEstimate != null && d.me != null ? " (local)" : ""),
        "aq-me",
        budget ? percent(w.personalUsed) : share(local, history?.me),
        separate ? undefined : (w.invitedCap ?? w.cap),
        assumedAstra,
      )}
      {budget && <span>of my token budget</span>}
      {(hermes != null || (!saved && w.remoteUsage)) &&
        figure("partialHermes" in d ? "Hermes (partial)" : "Hermes", "aq-source-2", share(hermes, history?.hermes))}
      {d.peers.map((p) =>
        figure(
          p.name + (!saved && p.used != null && p.partialEstimate ? " (partial)" : ""),
          p.color,
          "newActivity" in p && p.newActivity ? "New activity" : share(p.used, history?.peer(p.member)),
          separate ? undefined : p.cap,
          !saved && p.used != null && p.assumedAstra,
        ),
      )}
      {waiting.map((p) => {
        const previous = history?.peer(p.member);
        return figure(p.name, p.color, previous == null ? "Waiting" : share(null, previous) + " · Waiting", p.cap);
      })}
      <span className="qs-rest">
        {d.others != null && figure("Others", "aq-rest", share(d.others))}
        <Info label={note ? "Who used what · " + note : "Who used what"}>
          {note && <strong>{note}. </strong>}
          Plan estimates use the full subscription. Recorded activity shows each person’s share of reported
          tokens. Costs vary by model and cache use.
          {"partialHermes" in d
            ? " This Hermes estimate uses verified local intervals. It is separate from the Mac subtotal and does not control quotas."
            : hermes != null && " Hermes is listed separately and counts toward " + name + "’s quota."}
          {w.modelEstimate &&
            " Member estimates use this Mac’s average input, output and cache mix for each matching model. They do not control pauses."}{" "}
          {projected &&
            "The Hub uses the publisher’s average cost per token for matching models this period. Only reported tokens are included. Gaps can lower the estimate. These estimates never trigger a pause. "}
          {!saved &&
            (assumedAstra || d.peers.some((p) => p.used != null && p.assumedAstra)) &&
            "Unlabelled Codex tokens use the GPT-6.3 Astra rate for estimates. "}
          Others includes rounding, missing reports and work outside tracked apps. This remainder cannot
          identify a person or tell you whether they are online.
        </Info>
      </span>
    </div>
  );
}
