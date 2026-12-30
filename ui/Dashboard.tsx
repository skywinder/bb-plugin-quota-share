import { version as pluginVersion } from "../package.json";
import { isVisible } from "../types.js";
import { Info } from "./Info.js";
import { useState, useEffect, type ReactNode } from "react";
import { HistoryPanel } from "./History.js";
import type { History } from "../history.js";
type Period = "7d" | "30d";
type ReadHistory = (subscription: string, period: Period) => Promise<History>;
import { HermesSettings, HermesUsage, remoteNote } from "./Hermes.js";
import { noReport } from "./presence.js";
import type { Action, Dashboard, QuotaWindow, EarlierUsage, InviteTarget, IssuedInvite } from "../types.js";
import { count, dateTime, percent, portionPercent, ratio } from "./format.js";
import {
  AppList,
  Glyph,
  IconButton,
  barBreakdown,
  separateHermes,
  UsageBar,
  remaining,
  readingStatus,
  grouped,
  priority,
  periodName,
  providerName,
  ActivityLegend,
} from "./Compact.js";
import { Distribution, hermesPlanShare } from "./Distribution.js";
import { activityReportState, hermesEstimate, panelUsage, person } from "../distribution.js";
import { Styles } from "./Styles.js";
import { Settings, HubStatus, RemoteUsage } from "./Settings.js";
import { Breakdown, PauseCard, type Act } from "./Usage.js";

type Props = {
  offer?: import("../types.js").Offer;
  placement?: ReactNode;
  inviteHermes?: (name: string) => Promise<IssuedInvite & { lastSync: number | null }>;
  revokeHermes?: (id: string) => Promise<void>;
  issueInvite?: (target: InviteTarget) => Promise<IssuedInvite>;
  loadHistory?: ReadHistory;
  preview?: (subscription: string, windowId: string) => Promise<EarlierUsage>;
  settings?: boolean;
  openSettings: () => void;
  detailId?: string;
  data: Dashboard;
  act: Act;
  openThread: (id: string) => void;
};

function Earlier({ w, read }: { w: QuotaWindow; read: NonNullable<Props["preview"]> }) {
  const [result, setResult] = useState<EarlierUsage>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flow box close">
      <div className="line">
        <div className="row">
          <strong>
            Before install · {providerName(w.provider)} · {w.label}
          </strong>
          <Info label="Earlier BB activity">
            This check covers up to eight days of saved BB steps. Earlier account details are unverified.{" "}
            {w.mac
              ? "The Mac total already includes confirmed steps."
              : "This preview has no effect on quotas or auto-stop."}
          </Info>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(false);
            try {
              setResult(await read(w.subscription, w.id));
            } catch {
              setFailed(true);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Reading…" : "Preview earlier steps"}
        </button>
      </div>

      {failed ? (
        <small className="warn">Couldn’t read BB events</small>
      ) : (
        result && (
          <>
            <div className="line">
              <small>
                {result.start < result.end
                  ? dateTime(result.start) + " — " + dateTime(result.end)
                  : "No earlier activity in this period"}
              </small>
            </div>
            <small>
              Threads · {result.threads} · Steps · {result.events}
              {result.truncated ? " · Partial history" : ""}
            </small>
            {result.models.map((m) => (
              <div className="line" key={m.model}>
                <span>{m.model}</span>
                <strong>
                  {percent(ratio(m.tokens, result.tokens))} <small>of earlier activity</small>
                </strong>
              </div>
            ))}
          </>
        )
      )}
    </div>
  );
}

function HistoryView({
  subscription,
  period,
  load,
  openThread,
  now,
}: {
  subscription: string;
  period: Period;
  load: ReadHistory;
  openThread: Props["openThread"];
  now: number;
}) {
  const [data, setData] = useState<History>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    load(subscription, period).then(
      (value) => {
        if (current) {
          setData(value);
          setFailed(false);
        }
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [subscription, period, load, now]);
  if (failed)
    return (
      <div role="alert" className="notice">
        History unavailable. Try again later.
      </div>
    );
  return data ? (
    <HistoryPanel data={data} openThread={openThread} />
  ) : (
    <small role="status">Loading history…</small>
  );
}

function MacUsage({ w }: { w: QuotaWindow }) {
  const mac = w.mac;
  if (!mac) return null;
  const approximate = w.source !== "budget";
  const snapshot = mac.checkedAt !== null && (mac.status === "ready" || mac.status === "partial");
  const row = (label: string, value: number | null) => (
    <tr>
      <th scope="row">{label}</th>
      <td>
        <strong>{portionPercent(value, approximate)}</strong>
      </td>
    </tr>
  );
  return (
    <div className="flow close divide">
      <table className="sources" aria-label="Usage by app">
        <tbody>
          {row("BB", mac.bbUsed)}
          {row("Codex outside BB", snapshot ? mac.desktopUsed : null)}
        </tbody>
      </table>
      {(mac.status === "pending" || mac.status === "unavailable") && (
        <small role="status" className="warn">
          {mac.status === "pending" ? "Checking Codex · BB only" : "Codex unavailable · BB only"}
        </small>
      )}
    </div>
  );
}

function periodLabel(w: QuotaWindow) {
  const { family, period } = periodName(w);
  return [family, period].filter(Boolean).join(" ");
}

function Details({
  w,
  data,
  loadHistory,
  preview,
  openThread,
}: { w: QuotaWindow } & Pick<Props, "data" | "loadHistory" | "preview" | "openThread">) {
  const [period, setPeriod] = useState<Period>();
  const reports = w.shared && data.hub ? w.members : [];
  // Match the current bar. A saved split belongs to an earlier set of rows.
  const budget = w.source === "budget";
  const { d, saved } = panelUsage({ w, now: data.now, hub: data.hub });
  const personalUsed = budget ? w.personalUsed : saved ? null : d.me;
  const apps = saved ? saved.apps : w.apps;
  const linked = separateHermes(d.me, apps);
  return (
    <div className="qs-detail flow">
      {linked && (
        <>
          <small>
            {data.hub?.selfName ?? "Me"} + Hermes · {portionPercent(d.me, true)} of {percent(w.cap)}
            {d.peers.map(
              (p) =>
                " · " +
                p.name +
                ("newActivity" in p && p.newActivity
                  ? " New activity · cap "
                  : p.used == null
                    ? " · cap "
                    : " " + portionPercent(p.used, true) + " of ") +
                percent(p.cap),
            )}
          </small>
          <AppList apps={apps} me={d.me} />
        </>
      )}
      {w.incomplete && (
        <small className="row">
          <Info label="Partial data">
            {w.gapCount
              ? count(w.gapCount) +
                (w.gapCount === 1 ? " gap" : " gaps") +
                " in BB counters this period. Only verified tokens are included."
              : "Some models could not be matched to this quota or priced."}
          </Info>
        </small>
      )}
      {!!reports.length && (
        <details className="flow close">
          <summary>Last reports{w.end && <small> · Resets {dateTime(w.end)}</small>}</summary>
          {reports.map((m) => (
            <div className="line note" key={m.member}>
              <span>
                {m.member === data.hub?.member
                  ? (data.hub.selfName ?? "Me")
                  : person(data.hub, m.member).name}{" "}
                · quota {percent(m.cap)}
              </span>
              {m.lastSeen === null ? (
                <small className="warn">
                  {w.end && w.end <= data.now
                    ? "No report this period"
                    : noReport(data, m.member, w.policy.pool)}
                </small>
              ) : (
                <span>
                  {m.independent != null && (
                    <small>
                      {m.partialEstimate ? "Partial estimate " : "Separate estimate "}
                      {percent(m.independent, true)} ·
                    </small>
                  )}
                  {m.previousShare != null && (
                    <small>Previous share {percent(m.previousShare, true)} · </small>
                  )}
                  {m.used === null && m.independent == null && m.previousShare == null && (
                    <small>Pending · </small>
                  )}
                  {m.used !== null && (
                    <strong>
                      {percent(m.used, w.source !== "budget")}
                      {w.source === "budget" ? " of budget" : ""} ·{" "}
                    </strong>
                  )}
                  <small>{dateTime(m.lastSeen)}</small>
                </span>
              )}
            </div>
          ))}
        </details>
      )}
      {loadHistory && (
        <div className="line">
          <div className="switch" role="group" aria-label="Usage range">
            <button type="button" aria-pressed={!period} onClick={() => setPeriod(undefined)}>
              Current period
            </button>
            <button type="button" aria-pressed={!!period} onClick={() => setPeriod(period ?? "7d")}>
              History
            </button>
          </div>
          {period && (
            <div className="switch">
              {(["7d", "30d"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={value === period}
                  onClick={() => setPeriod(value)}
                >
                  {value === "7d" ? "7 days" : "30 days"}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {period && loadHistory ? (
        <>
          <HistoryView
            key={w.subscription + period}
            subscription={w.subscription}
            period={period}
            openThread={openThread}
            load={loadHistory}
            now={data.now}
          />
          {preview && <Earlier key={w.id} w={w} read={preview} />}
        </>
      ) : (
        <>
          {!apps && <MacUsage w={w} />}
          {data.hub?.hermes && data.hub.hermesQuota?.subscription === w.subscription && (
            <HermesUsage
              data={data}
              instances={data.hub.hermes.filter((h) => h.id === data.hub?.hermesQuota?.id)}
              share={hermesPlanShare({ d, w, hub: data.hub, now: data.now, saved: !!saved })}
            />
          )}
          <div className="flow divide">
            <Breakdown
              key={w.id}
              provider={w.provider}
              policy={w.policy}
              personalUsed={personalUsed}
              budget={budget}
              sessions={w.sessions}
              models={w.models}
              openThread={openThread}
            />
          </div>
          {!w.mac && data.since != null && data.since > w.start && (
            <small>Tracking since {dateTime(data.since)}. Earlier activity counts toward Others.</small>
          )}
        </>
      )}
    </div>
  );
}

function SubscriptionRow({
  windows,
  name,
  hint,
  data,
  open,
  pick,
  checked,
  select,
  children,
}: {
  windows: QuotaWindow[];
  name: string;
  hint?: string;
  data: Dashboard;
  open: boolean;
  pick?: string;
  checked: number;
  select: (id: string, expanded: boolean) => void;
  children: (w: QuotaWindow) => ReactNode;
}) {
  const { now, hub } = data;
  // Periods can overlap. Always use the very same window for the bar and attribution.
  const w =
    windows.find((x) => x.id === pick && (open || !x.end || x.end > now)) ??
    priority(windows, now) ??
    windows[0];
  const title = hint ? name + " · " + hint : name;
  const stale = (!!w.asOf && (w.stale || now - w.asOf > 180000)) || (w.end !== null && w.end <= now);
  const { d, saved } = panelUsage({ w, now, hub });
  const apps = saved ? saved.apps : w.apps;
  const total = saved?.total ?? (stale ? null : w.total);
  const latestTotal =
    !stale && saved && w.total != null && w.total > saved.total
      ? w.total
      : !stale
        ? w.latestTotal
        : undefined;
  const current = latestTotal ?? total;
  const reportState = activityReportState({ w, now, hub });
  const bar = barBreakdown(w, now, {
    me: d.me,
    selfName: hub?.selfName,
    peers: d.peers,
    apps,
    savedAt: saved?.at,
    memberTokens: d.localTokens,
    tokenReportState: reportState,
    estimateConflict: !saved && "estimateConflict" in d && d.estimateConflict,
    hermesTokens: w.remoteUsage?.tokens,
    hermesEstimate: saved ? undefined : hermesEstimate({ w, now, hub }),
    partialHermes: "partialHermes" in d ? d.partialHermes : undefined,
  });
  const note = (w.modelEstimate && d.others == null) || d.note.includes("exceed") ? d.note : undefined;
  const delayed = reportState === "delayed" && !stale;
  const status = delayed
    ? [note, "Reports delayed"].filter(Boolean).join(" · ")
    : note ?? readingStatus(w, now, !!w.policy.pool && d.me == null, checked);
  const reading =
    (saved || status) &&
    [
      saved && "Last reading · " + dateTime(saved.at),
      latestTotal != null && "Plan now " + percent(latestTotal),
      hub?.error ? "Sync unavailable" : status,
    ]
      .filter(Boolean)
      .join(" · ");
  const blocked = windows.find((x) => x.blocked && (!x.end || x.end > now));
  const tone =
    blocked || (current ?? 0) >= 100 ? "danger" : w.warning || (current ?? 0) >= 85 ? "warn" : "good";
  const reset = !w.asOf && w.label === "UTC month" ? "UTC month ends" : "Reset";
  return (
    <section className="qs-sub" aria-label={title}>
      <div className="line">
        <div className="qs-who">
          <strong title={title}>
            {name}
            {hint && <small> · {hint}</small>}
          </strong>
          {windows.length > 1 ? (
            <select
              aria-label={"Period · " + title}
              value={w.id}
              onChange={(e) => select(e.currentTarget.value, open)}
            >
              {windows.map((x) => (
                <option value={x.id} key={x.id}>
                  {periodLabel(x)}
                </option>
              ))}
            </select>
          ) : (
            <small>{periodLabel(w)}</small>
          )}
          {hub && (
            <span className={"qs-sharing" + (w.policy.pool ? " good" : "")}>
              {w.policy.pool ? (w.shared ? "Shared" : "Sync pending") : "Local only"}
            </span>
          )}
          {d.me != null && w.members.some((m) => m.projected) && <small>Partial</small>}
          {w.incomplete && !stale && !reading && (
            <Info label="Partial data">BB counters have gaps. Only verified tokens are included.</Info>
          )}
          {blocked && (
            <b className="danger">
              {blocked.policy.action === "reject" ? "Blocked" : "Paused"}
              {blocked !== w && " · " + periodLabel(blocked)}
            </b>
          )}
          {stale && !saved && <b className="warn">Stale</b>}
          {reading && (
            <span className="qs-reading" role="status">
              <small>{reading}</small>
              {!saved && <Info label="Reading status">{reading}</Info>}
            </span>
          )}
        </div>
        <div className="row">
          <small className="qs-checked" title={reset + " · " + dateTime(w.end)}>
            {w.end && w.end > now && <Glyph icon="clock" />}
            {remaining(w.end, now)}
          </small>
          <strong className={"qs-total " + (tone === "good" ? "" : tone)}>{percent(current)}</strong>
        </div>
      </div>
      <UsageBar
        total={total}
        latestTotal={latestTotal}
        selfName={hub?.selfName}
        {...bar}
        attributed={!bar.activity && d.others !== null}
        cap={w.source === "budget" ? null : (w.invitedCap ?? w.cap)}
        tone={tone}
        label={title + " · " + periodLabel(w) + " · Plan used"}
      />
      {bar.activity && (
        <>
          <ActivityLegend activity={bar.activity} />
          <small>Plan estimates</small>
        </>
      )}
      <div className="line">
        <Distribution d={d} w={w} hub={hub} saved={!!saved} now={now} />
        <button
          className="link"
          type="button"
          aria-label={"Details · " + title}
          aria-expanded={open}
          onClick={() => select(w.id, !open)}
        >
          {open ? "Hide" : "Details"}
          <Glyph icon={open ? "up" : "down"} />
        </button>
      </div>
      {!separateHermes(d.me, apps) && <AppList apps={apps} me={d.me} />}
      {"partialHermes" in d
        ? <small>Hermes · Estimated from verified local intervals</small>
        : remoteNote(w.remoteUsage) && <small>Hermes · {remoteNote(w.remoteUsage)}</small>}
      {open && children(w)}
    </section>
  );
}

export function DashboardView({
  data,
  act,
  openThread,
  loadHistory,
  issueInvite,
  inviteHermes,
  revokeHermes,
  preview,
  placement,
  offer,
  settings = false,
  openSettings,
  detailId,
}: Props) {
  const linked = data.windows.find((w) => w.id === detailId);
  const [open, setOpen] = useState(linked?.subscription);
  const [picks, setPicks] = useState<Record<string, string>>(
    linked ? { [linked.subscription]: linked.id } : {},
  );
  const [pending, setPending] = useState<Action["type"]>();
  const busy = pending !== undefined;
  const [failure, setFailure] = useState("");
  const rows = data.windows.filter((row) => isVisible(row, data.display));
  const hub = data.hub;
  const remote = hub?.remote?.filter((r) => r.end > data.now) ?? [];
  const execute: Act = async (action) => {
    if (busy) return;
    setFailure("");
    setPending(action.type);
    try {
      await act(action);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Action failed");
    } finally {
      setPending(undefined);
    }
  };
  const checked = Math.max(0, ...rows.map((w) => w.asOf ?? 0));
  return (
    <div className={settings ? "aqs qs-settings" : "aqs aq-main"} lang="en">
      <Styles />
      <div className="pad flow">
        {!settings && (
          <div className="line qs-toolbar">
            <div className="row">
              <h2>
                <Glyph icon="usage" />
                Usage
              </h2>
              <small title="Quota Share version">v{pluginVersion}</small>
            </div>
            <div className="row">
              {checked > 0 && (
                <small className="qs-checked" title={"Last checked " + dateTime(checked)}>
                  <Glyph icon="clock" />
                  {dateTime(checked).split(", ").at(-1)}
                </small>
              )}
              <IconButton
                icon="refresh"
                label="Refresh"
                busy={pending === "refresh"}
                disabled={busy}
                run={() => void execute({ type: "refresh" })}
              />
              <button type="button" onClick={openSettings}>
                <Glyph icon="settings" />
                Settings
              </button>
            </div>
          </div>
        )}
        {hub && (
          <HubStatus
            data={data}
            hub={hub}
            busy={busy}
            act={execute}
            settings={settings}
            openSettings={openSettings}
          />
        )}
        {(failure || data.error) && (
          <div className="notice" role="alert">
            {failure || data.error}
          </div>
        )}
        {!settings &&
          data.paused.map((p) => (
            <PauseCard key={p.threadId} pause={p} busy={busy} act={execute} openThread={openThread} />
          ))}
        {settings ? (
          <>
            <Settings data={data} busy={busy} act={execute} issueInvite={issueInvite} offer={offer} />
            {hub?.hermes && inviteHermes && revokeHermes && (
              <HermesSettings
                key={hub.url}
                hub={hub}
                data={data}
                bind={(id, subscription) => execute({ type: "hermesQuota", id, subscription })}
                disabled={busy}
                issue={inviteHermes}
                revoke={revokeHermes}
              />
            )}
            {placement}
          </>
        ) : rows.length ? (
          <div className="qs-rows">
            {grouped(rows).map(({ id, name, hint, rows: windows }) => (
              <SubscriptionRow
                key={id}
                windows={windows as QuotaWindow[]}
                name={name}
                hint={hint}
                data={data}
                open={open === id}
                pick={picks[id]}
                checked={checked}
                select={(windowId, expanded) => {
                  setPicks((prev) => ({ ...prev, [id]: windowId }));
                  setOpen(expanded ? id : open === id ? undefined : open);
                }}
              >
                {(w) => (
                  <Details
                    w={w}
                    data={data}
                    loadHistory={loadHistory}
                    preview={preview}
                    openThread={openThread}
                  />
                )}
              </SubscriptionRow>
            ))}
          </div>
        ) : data.windows.length ? (
          <div className="box line">
            <span>All subscriptions are hidden</span>
            <button type="button" className="link" onClick={openSettings}>
              Choose what to show
            </button>
          </div>
        ) : remote.length || hub?.hermes?.some((instance) => instance.pendingUntil === null) ? null : (
          <div className="box flow close">
            <h2>No subscription data</h2>
            <small>Connect a provider in BB and send a message. Usage updates every minute.</small>
          </div>
        )}
        {!settings && hub?.hermes && (
          <HermesUsage
            data={data}
            separate
            instances={hub.hermes.filter((h) => h.id !== hub.hermesQuota?.id)}
          />
        )}
        {!settings && hub && remote.length > 0 && <RemoteUsage rows={remote} hub={hub} data={data} />}
        {data.unassigned > 0 && (
          <details className="qs-diagnostics">
            <summary>Unassigned activity</summary>
            <small>
              BB could not verify the account or counter change for some activity since installation. This
              activity is excluded from quotas and sharing.
            </small>
          </details>
        )}
      </div>
    </div>
  );
}
