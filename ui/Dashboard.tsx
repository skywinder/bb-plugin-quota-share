import { isVisible } from "../types.js";
import { Info } from "./Info.js";
import { useState, useEffect, type ReactNode } from "react";
import { HistoryPanel } from "./History.js";
import type { History } from "../history.js";
type Period = "7d" | "30d";
type ReadHistory = (subscription: string, period: Period) => Promise<History>;
import type { Dashboard, QuotaWindow, EarlierUsage, InviteTarget, IssuedInvite } from "../types.js";
import { count, dateTime, percent } from "./format.js";
import { UsageBar, remaining, grouped, priority, periodName, providerName, IconButton } from "./Compact.js";
import { Distribution } from "./Distribution.js";
import { distribution, person } from "../distribution.js";
import { Styles } from "./Styles.js";
import { Settings, HubStatus, RemoteUsage } from "./Settings.js";
import { Breakdown, PauseCard, type Act } from "./Usage.js";

type Props = {
  issueInvite?: (target: InviteTarget) => Promise<IssuedInvite>;
  loadHistory?: ReadHistory;
  preview?: (subscription: string, windowId: string) => Promise<EarlierUsage>;
  startSettings?: boolean;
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
              <strong>{count(result.tokens)} tokens</strong>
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
                <span>{count(m.tokens)}</span>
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
        History unavailable. Try Refresh.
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
  const row = (label: string, tokens: number | null, value: number | null) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{tokens === null ? "—" : count(tokens)}</td>
      <td>{percent(value, approximate)}</td>
    </tr>
  );
  return (
    <div className="flow close divide">
      <table className="sources" aria-label="Usage by app">
        <tbody>
          {row("BB", mac.bbTokens, mac.bbUsed)}
          {row("Codex outside BB", snapshot ? mac.desktopTokens : null, snapshot ? mac.desktopUsed : null)}
        </tbody>
      </table>
      {mac.status !== "ready" && (
        <small role="status" className="warn">
          {mac.status === "pending"
            ? "Checking Codex · BB only"
            : mac.status === "unavailable"
              ? "Codex unavailable · BB only"
              : "Partial Codex log · minimum usage shown"}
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
  const pace = !w.stale && w.end && w.end > data.now ? w.forecast : undefined;
  const reports = w.shared && data.hub ? w.members : [];
  return (
    <div className="qs-detail flow">
      {w.incomplete && <small className="warn">Incomplete data · actual usage may be higher</small>}
      <div className="line note">
        <span>Resets {dateTime(w.end)}</span>
        {pace && (
          <span className={pace.exhaustion !== null ? "warn" : ""}>
            {w.total === 100
              ? "Limit reached"
              : pace.exhaustion !== null
                ? "At this pace the plan runs out " + dateTime(pace.exhaustion)
                : "At this pace " + percent(pace.projected, true) + " by reset"}
          </span>
        )}
      </div>
      {!!reports.length && (
        <div className="flow close" aria-label="Last reports for this period">
          <h2>Last reports · {w.policy.pool}</h2>
          {reports.map((m) => (
            <div className="line note" key={m.member}>
              <span>
                {m.member === data.hub?.member ? "Me" : person(data.hub, m.member).name} · quota{" "}
                {percent(m.cap)}
              </span>
              {m.lastSeen === null ? (
                <small className="warn">No report this period</small>
              ) : (
                <span>
                  {m.independent != null && (
                    <small>Separate estimate {percent(m.independent, true)} · excluded from split · </small>
                  )}
                  {m.previousShare != null && (
                    <small>Previous share {percent(m.previousShare, true)} · </small>
                  )}
                  {m.used !== null && (
                    <strong>
                      {percent(m.used, w.source !== "budget")}
                      {w.source === "budget" ? " of budget" : ""} ·{" "}
                    </strong>
                  )}
                  {count(m.tokens)} tokens · {dateTime(m.lastSeen)}
                </span>
              )}
            </div>
          ))}
        </div>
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
          <MacUsage w={w} />
          <div className="flow divide">
            <Breakdown
              key={w.id}
              portionLabel={w.source === "budget" ? "of budget" : "of plan"}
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
  select,
  children,
}: {
  windows: QuotaWindow[];
  name: string;
  hint?: string;
  data: Dashboard;
  open: boolean;
  pick?: string;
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
  const total = stale ? null : w.total;
  const d = distribution({ w, now, hub });
  const blocked = windows.find((x) => x.blocked && (!x.end || x.end > now));
  const tone = blocked || (total ?? 0) >= 100 ? "danger" : w.warning || (total ?? 0) >= 85 ? "warn" : "good";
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
          {blocked && (
            <b className="danger">
              {blocked.policy.action === "reject" ? "Blocked" : "Paused"}
              {blocked !== w && " · " + periodLabel(blocked)}
            </b>
          )}
          {stale && <b className="warn">Stale</b>}
        </div>
        <div className="row">
          <small title={reset + " · " + dateTime(w.end)}>
            {w.end && w.end > now && "↻ "}
            {remaining(w.end, now)}
          </small>
          <strong className={"qs-total " + (tone === "good" ? "" : tone)}>{percent(total)}</strong>
        </div>
      </div>
      <UsageBar
        total={total}
        parts={[{ value: d.me }, ...d.peers.map((p) => ({ value: p.used, person: p }))]}
        attributed={d.others !== null}
        cap={w.source === "budget" ? null : w.cap}
        tone={tone}
        label={title + " · " + periodLabel(w) + " · Plan used"}
      />
      <div className="line">
        <Distribution d={d} w={w} hub={hub} />
        <button
          className="link"
          type="button"
          aria-label={"Details · " + title}
          aria-expanded={open}
          onClick={() => select(w.id, !open)}
        >
          {open ? "Hide" : "Details"}
        </button>
      </div>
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
  preview,
  startSettings = false,
  detailId,
}: Props) {
  const linked = data.windows.find((w) => w.id === detailId);
  const [open, setOpen] = useState(linked?.subscription);
  const [picks, setPicks] = useState<Record<string, string>>(
    linked ? { [linked.subscription]: linked.id } : {},
  );
  const [settings, showSettings] = useState(startSettings);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const rows = data.windows.filter((row) => isVisible(row, data.display));
  const hub = data.hub;
  const remote = hub?.remote?.filter((r) => r.end > data.now) ?? [];
  const execute: Act = async (action) => {
    if (busy) return;
    setFailure("");
    setBusy(true);
    try {
      await act(action);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };
  const checked = Math.max(0, ...rows.map((w) => w.asOf ?? 0));
  return (
    <div
      className="aqs aq-main"
      lang="en"
      style={{ height: "100%", minHeight: 0, flex: 1, overflowY: "auto" }}
    >
      <Styles />
      <div className="pad flow">
        <div className="line">
          <div className="switch">
            <button type="button" aria-pressed={!settings} onClick={() => showSettings(false)}>
              Usage
            </button>
            <button type="button" aria-pressed={settings} onClick={() => showSettings(true)}>
              Settings
            </button>
          </div>
          <div className="row">
            {checked > 0 && <small title="Checked">{dateTime(checked).split(", ").at(-1)}</small>}
            <IconButton
              icon="refresh"
              label={busy ? "Working…" : "Refresh"}
              busy={busy}
              run={() => void execute({ type: "refresh" })}
            />
          </div>
        </div>
        {hub && (
          <HubStatus
            data={data}
            hub={hub}
            busy={busy}
            act={execute}
            settings={settings}
            openSettings={() => showSettings(true)}
          />
        )}
        {(failure || data.error) && (
          <div className="notice" role="alert">
            {failure || data.error}
          </div>
        )}
        {!settings && data.unassigned > 0 && (
          <small className="warn">
            {count(data.unassigned)} tokens without a known subscription or model
          </small>
        )}
        {data.paused.map((p) => (
          <PauseCard key={p.threadId} pause={p} busy={busy} act={execute} openThread={openThread} />
        ))}
        {settings ? (
          <Settings data={data} busy={busy} act={execute} issueInvite={issueInvite} />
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
            <button type="button" className="link" onClick={() => showSettings(true)}>
              Choose what to show
            </button>
          </div>
        ) : remote.length ? null : (
          <div className="box flow close">
            <h2>No subscription data</h2>
            <small>Connect a provider in BB and send a message. Usage updates every minute.</small>
          </div>
        )}
        {!settings && hub && remote.length > 0 && <RemoteUsage rows={remote} hub={hub} data={data} />}
      </div>
    </div>
  );
}
