import { Info } from "./Info.js";
import { overMeterNotice, type panelUsage } from "../distribution.js";
import { ColorDot, separateHermes, SavedMark, savedTitle } from "./Compact.js";
import type { Dashboard, QuotaWindow } from "../types.js";
import { dateTime, percent, portionPercent } from "./format.js";

type Panel = ReturnType<typeof panelUsage>;
type Props = {
  panel: Panel;
  unassigned?: number;
  w: QuotaWindow;
  hub: Dashboard["hub"];
};

export function hermesPlanShare(panel: Panel) {
  return panel.hermes ?? panel.d.partialHermes;
}

export function Distribution({ panel, w, hub, unassigned = 0 }: Props) {
  const { d, saved, local, hermes, reading } = panel;
  const { previous: history, ownPartialEstimate: ownPartial } = reading;
  const partial = w.mac?.status === "partial";
  const note = [partial && "Verified Mac activity", d.note].filter(Boolean).join(" · ");
  const budget = w.source === "budget" && w.personalUsed !== null;
  const hideCaps = d.scale < 1 || separateHermes(d.me, d.apps);
  const name = hub?.selfName ?? "Me";
  const projected = !saved && ("ownProjected" in d || d.peers.some((p) => p.projected && p.used != null));
  const share = (value: number | null, previous?: number) =>
    value == null
      ? previous != null
        ? percent(previous, true)
        : "—"
      : d.scale === 1 && (w.modelEstimate || hermes != null)
        ? portionPercent(value, true)
        : percent(value, true);
  const figure = (name: string, kind: string | number, value: string, cap?: number, dated?: number, hint?: string) => (
    <span
      key={kind + name}
      className={value === "—" ? "qs-no-estimate" : undefined}
      title={[dated && savedTitle(dated), hint ?? (value === "—" ? "No current usage estimate" : undefined)]
        .filter(Boolean).join(" · ") || undefined}
    >
      <ColorDot color={kind} />
      {name} {dated && d.scale < 1 ? (
        <SavedMark at={dated} value={value} />
      ) : (
        <>
          <strong>{value}</strong>
          {!!dated && <SavedMark at={dated} />}
        </>
      )}
      {cap !== undefined && (value.endsWith("%") ? " of " : " · cap ") + percent(cap)}
      {!!dated && d.scale === 1 && <small> · {dateTime(dated)}</small>}
    </span>
  );
  const others = d.others != null && figure("Others", "aq-rest", share(d.others));
  return (
    <div className="qs-stats" role="group" aria-label="Subscription usage by member">
      {figure(
        d.scale === 1 && !ownPartial && !saved && !projected && w.localEstimate != null && d.me != null
          ? name + " (local)" : name,
        "aq-me",
        budget ? percent(w.personalUsed) : share(local, history?.me),
        hideCaps && local != null ? undefined : (w.invitedCap ?? w.cap),
        local == null && history?.me != null ? history.at : undefined,
        reading.selfHint,
      )}
      {budget && <span>of my token budget</span>}
      {(hermes != null || (!saved && w.remoteUsage && d.partialHermes == null)) && figure("Hermes", "aq-source-2", share(hermes, history?.hermes), undefined, hermes == null && history?.hermes != null ? history.at : undefined)}
      {reading.peers?.map((p) => {
        const dated = p.previousUsed == null ? undefined : p.previousAt ?? history?.at;
        const value = share(p.used, p.previousUsed);
        return figure(
          p.name,
          p.color,
          p.newActivity ? "New activity" : p.reported ? value : dated ? value + " · Waiting" : "Waiting",
          hideCaps && p.used != null && !p.newActivity ? undefined : p.cap,
          dated,
          p.hint,
        );
      })}
      {unassigned > 0 && others}
      <span className="qs-rest">
        {unassigned > 0 ? figure("Unassigned", "aq-unknown", share(unassigned)) : others}
        <Info label={note ? "Who used what · " + note : "Who used what"}>
          {note && <strong>{note}. </strong>}
          {!saved && d.overMeter && <strong>{overMeterNotice} </strong>}
          {unassigned > 0 && (
            <>
              <ColorDot color="aq-unknown" />Unassigned is plan usage we can’t yet match to a person or app.
              It can include usage since the last report.{" "}
            </>
          )}
          A dash means no current estimate. A measured zero appears as 0%.{" "}
          Percentages use the full subscription. If estimates exceed the total, each is reduced by the same
          factor. A clock marks a saved value. Hover over it for the time.
          {hermes != null && " Hermes is listed separately and counts toward " + name + "’s quota."}
          {w.activityEstimate && (
            <>The starting estimate divides plan usage by recorded model activity. Later changes follow
              activity between matching readings. Missing work can skew shares. Estimates never trigger pauses.{" "}
              {w.activityEstimate.proxy && "Some devices use the publisher’s average for matching models. "}
            </>
          )}
          {w.modelEstimate &&
            " Local app estimates use this Mac’s input, output and cache mix. Peer estimates come from the Hub."}{" "}
          {projected &&
            "The Hub uses the publisher’s average cost per token for matching models this period. Only reported tokens are included. Gaps can lower the estimate. These estimates never trigger a pause. "}
          {d.others != null && (
            <>
              <ColorDot color="aq-rest" />Others can include rounding, missing reports and work outside
              tracked apps. This remainder cannot identify a person or tell you whether they are online.
            </>
          )}
        </Info>
      </span>
    </div>
  );
}
