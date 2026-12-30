import { Info } from "./Info.js";
import { previousEstimates, waitingPeers, type panelUsage } from "../distribution.js";
import { ColorDot, planComponents, separateHermes, SavedMark } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { percent, portionPercent } from "./format.js";

type Props = {
  saved?: boolean;
  d: ReturnType<typeof panelUsage>["d"];
  w: QuotaWindow;
  hub: Dashboard["hub"];
  now: number;
};

function components(props: Props) {
  const { d } = props;
  return planComponents(d.me, d.apps, d.hermesEstimate);
}

export function hermesPlanShare(props: Props) {
  return components(props).hermes ?? props.d.partialHermes;
}

export function Distribution(props: Props) {
  const { d, w, hub, saved } = props;
  const partial = w.mac?.status === "partial";
  const note = [partial && "Partial Mac data", d.note].filter(Boolean).join(" · ");
  const waiting = saved ? [] : waitingPeers(w, hub);
  const budget = w.source === "budget" && w.personalUsed !== null;
  const hideCaps = d.scale < 1 || separateHermes(d.me, d.apps);
  const name = hub?.selfName ?? "Me";
  const ownPartial = !saved && "ownPartialEstimate" in d && d.ownPartialEstimate;
  const { local, hermes } = components(props);
  const projected = !saved && ("assumedAstra" in d || d.peers.some((p) => p.projected && p.used != null));
  const assumedAstra = !saved && "assumedAstra" in d && !!d.assumedAstra;
  const history = saved ? undefined : previousEstimates(props);
  const share = (value: number | null, previous?: number) =>
    value == null
      ? history && previous != null
        ? percent(previous, true)
        : "Pending"
      : d.scale === 1 && (w.modelEstimate || hermes != null)
        ? portionPercent(value, true)
        : percent(value, true);
  const figure = (name: string, kind: string | number, value: string, cap?: number, assumed?: boolean, dated?: boolean) => (
    <span key={kind + name}>
      <ColorDot color={kind} />
      {name} {dated && history && d.scale < 1 ? (
        <SavedMark at={history.at} value={value} />
      ) : (
        <>
          <strong>{value}</strong>
          {dated && history && <SavedMark at={history.at} />}
        </>
      )}
      {cap !== undefined && (value.endsWith("%") ? " of " : " · cap ") + percent(cap)}
      {assumed && <small> · Astra assumed</small>}
    </span>
  );
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        name + (d.scale < 1 ? "" : ownPartial
          ? " (partial)"
          : !saved && !projected && w.localEstimate != null && d.me != null ? " (local)" : ""),
        "aq-me",
        budget ? percent(w.personalUsed) : share(local, history?.me),
        hideCaps ? undefined : (w.invitedCap ?? w.cap),
        assumedAstra,
        local == null && history?.me != null,
      )}
      {budget && <span>of my token budget</span>}
      {(hermes != null || (!saved && w.remoteUsage && d.partialHermes == null)) && figure("Hermes", "aq-source-2", share(hermes, history?.hermes), undefined, false, hermes == null && history?.hermes != null)}
      {d.peers.map((p) =>
        figure(
          p.name + (d.scale === 1 && !saved && p.used != null && p.partialEstimate ? " (partial)" : ""),
          p.color,
          "newActivity" in p && p.newActivity ? "New activity" : share(p.used, history?.peer(p.member)),
          hideCaps ? undefined : p.cap,
          !saved && p.used != null && p.assumedAstra,
          p.used == null && history?.peer(p.member) != null,
        ),
      )}
      {waiting.map((p) => {
        const previous = history?.peer(p.member);
        return figure(p.name, p.color, previous == null ? "Waiting" : share(null, previous) + " · Waiting", p.cap, false, previous != null);
      })}
      <span className="qs-rest">
        {d.others != null && figure("Others", "aq-rest", share(d.others))}
        <Info label={note ? "Who used what · " + note : "Who used what"}>
          {note && <strong>{note}. </strong>}
          Percentages use the full subscription. If estimates exceed the total, each is reduced by the same
          factor. A clock marks a saved value. Hover over it for the time.
          {hermes != null && " Hermes is listed separately and counts toward " + name + "’s quota."}
          {w.modelEstimate &&
            " Local app estimates use this Mac’s input, output and cache mix. Peer estimates come from the Hub."}{" "}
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
