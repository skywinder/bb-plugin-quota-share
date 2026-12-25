import { isVisible, waitingForUsage } from "../types.js";
import { Info } from "./Info.js";
import { useState, useEffect } from "react";
import { filterHistory, HistoryPanel } from "./History.js";
import type { History } from "../history.js";
type Period = "7d" | "30d";
type ReadHistory = (subscription: string, period: Period) => Promise<History>;
import type { Dashboard, QuotaWindow, EarlierUsage, InviteTarget, IssuedInvite } from "../types.js";
import { count, dateTime, percent, ratio } from "./format.js";
import {
  QuotaTrack,
  remaining,
  useBarScale,
  grouped,
  priority,
  periodName,
  providerName,
  IconButton,
} from "./Compact.js";
import { Distribution, clippedEstimate } from "./Distribution.js";
import { Styles } from "./Styles.js";
import { Calibration, Connection, PolicyForm } from "./Settings.js";
import { Breakdown, Meter, PauseCard, personalUsage, type Act } from "./Usage.js";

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

// Personal usage updates on each event, but the denominator only on a provider poll.
function providerShare(w: QuotaWindow, now: number, member?: string) {
  const { asOf, total, end, personalUsed } = w;
  if (
    (w.source !== "calibrated" && w.source !== "automatic") ||
    w.stale ||
    (w.mac && w.mac.status !== "ready") ||
    w.incomplete ||
    w.approximateStart ||
    asOf === null ||
    asOf < w.start ||
    asOf > now ||
    now - asOf > 180_000 ||
    end === null ||
    end <= now ||
    total === null ||
    total <= 0 ||
    total > 100 ||
    personalUsed === null ||
    personalUsed < 0 ||
    personalUsed > total ||
    (w.used !== null && w.used > personalUsed) ||
    w.sessions.some((s) => s.last > asOf) ||
    w.members.some(
      (m) =>
        (m.member !== member || w.deviceShare !== 100) &&
        m.tokens > 0 &&
        m.lastSeen !== null &&
        m.lastSeen > asOf,
    )
  )
    return null;
  return ratio(personalUsed, total);
}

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
          {busy ? "Reading…" : "Check BB history"}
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

function MacUsage({ w, willPause }: { w: QuotaWindow; willPause: boolean }) {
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
      <div className="line">
        <div className="row">
          <h2>This Mac</h2>
          <small>{willPause || w.blocked ? "BB-only auto-stop" : "Tracking only"}</small>
          <Info label="Mac usage">
            BB and Codex Desktop count toward the same limit. Only BB can pause requests. Codex Desktop
            can keep running.
          </Info>
          {w.policy.pool && w.policy.shareDesktop && (
            <>
              <small>Sharing totals</small>
              <Info label="Shared Mac totals">
                The Hub receives combined BB and Desktop totals by model for the entire period. The app
                breakdown stays on this Mac.
              </Info>
            </>
          )}
        </div>
        {mac.checkedAt !== null && <small>Codex log · {dateTime(mac.checkedAt)}</small>}
      </div>
      {mac.status !== "ready" && (
        <small role="status" className="warn">
          {mac.status === "pending"
            ? "Checking Codex · BB only"
            : mac.status === "unavailable"
              ? "Codex unavailable · BB only"
              : "Partial log · minimum usage shown"}
        </small>
      )}
      <table className="sources" aria-label="Usage by app">
        <thead className="note">
          <tr>
            <th scope="col">Source</th>
            <th scope="col">Tokens</th>
            <th scope="col">{approximate ? "% of plan" : "% of budget"}</th>
          </tr>
        </thead>
        <tbody>
          {row("BB", mac.bbTokens, mac.bbUsed)}
          {row("Codex Desktop", snapshot ? mac.desktopTokens : null, snapshot ? mac.desktopUsed : null)}
        </tbody>
        <tfoot>
          {row(
            "Mac total",
            snapshot ? w.tokens : null,
            snapshot && w.source !== "unknown" ? w.used : null,
          )}
        </tfoot>
      </table>
      {snapshot && (
        <div className="row">
          <span className="note">Log matching</span>
          {mac.skipped > 0 && <small className="warn">Skipped · {count(mac.skipped)}</small>}
          <Info label="Log matching">
            <span className="flow close">
              <span>{count(mac.matchedTokens)} tokens matched BB and count once in BB.</span>
              {mac.duplicates > 0 && <span>Duplicates skipped · {count(mac.duplicates)}</span>}
              {mac.beforeInstall > 0 && (
                <span>Includes {count(mac.beforeInstall)} tokens from before installation.</span>
              )}
              {mac.reviewTokens > 0 && (
                <span>Desktop includes {count(mac.reviewTokens)} auto-review tokens.</span>
              )}
              {mac.reviewTokens > 0 &&
                w.source === "automatic" &&
                !w.policy.modelWeights?.["codex-auto-review"] && (
                  <span>Set a codex-auto-review weight to include these tokens in the estimate.</span>
                )}
              {!!mac.counterGaps && (
                <span>
                  Counter gaps · {count(mac.counterGaps)}. Only the last confirmed step in each gap
                  counts.
                </span>
              )}
              {mac.skipped > 0 && (
                <span>
                  Unverified steps excluded
                  {mac.skippedTokens ? " · " + count(mac.skippedTokens) + " tokens" : ""}. Actual usage
                  may be higher.
                </span>
              )}
            </span>
          </Info>
        </div>
      )}
    </div>
  );
}

function WindowBreakdown({ w, openThread }: { w: QuotaWindow; openThread: Props["openThread"] }) {
  const [selected, select] = useState("All");
  const showSources = w.mac && w.mac.checkedAt !== null;
  const source = showSources ? selected : "All";
  const sessions =
    source === "All"
      ? w.sessions
      : w.sessions.filter((row) =>
          source === "BB" ? row.origin !== "desktop" : row.origin === "desktop",
        );
  const models = source === "All" ? w.models : filterHistory(sessions, "").models;
  return (
    <div className="box flow">
      {showSources && (
        <div className="line">
          <strong>Source</strong>
          <div className="switch" role="group" aria-label="Usage source">
            {["All", "BB", "Codex Desktop"].map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={source === name}
                onClick={() => select(name)}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      )}
      <Breakdown
        portionLabel={w.source === "budget" ? "budget" : "limit"}
        sessions={sessions}
        models={models}
        openThread={openThread}
      />
    </div>
  );
}

function Overview({ w, now, member }: { w: QuotaWindow; now: number; member?: string }) {
  const approximate = w.source !== "budget";
  const personal = personalUsage(w);
  const deviceUsed = w.source === "unknown" ? null : w.used;
  const groupTokens = w.members.reduce((total, m) => total + m.tokens, 0);
  const left = personal === null ? null : Math.max(0, w.cap - personal);
  const deviceLeft = deviceUsed === null ? null : Math.max(0, w.allowance - deviceUsed);
  const denominator = w.source === "budget" ? "budget" : "plan";
  const scope = w.mac ? (w.mac.checkedAt === null ? "BB only" : "This Mac") : "My BB";
  const clipped = clippedEstimate(w);
  const share = clipped ? null : providerShare(w, now, member);
  const budget = w.budget ?? w.policy.budget;
  const auto = w.estimate;
  const willPause =
    w.policy.enabled &&
    w.policy.action !== "notify" &&
    (w.source !== "unknown" || w.blocked) &&
    (!auto || w.policy.autoPause === "always" || (w.policy.autoPause !== "never" && auto.reliable));
  const pace = !w.stale && w.end && w.end > now ? w.forecast : undefined;
  const risk = pace?.exhaustion != null;
  const localPace = !w.stale && w.end && w.end > now ? w.personalForecast : undefined;
  const weightedBudget = w.policy.unit === "weighted";
  const reject = w.policy.action === "reject";
  const cacheRead = w.models.reduce((n, m) => n + m.cacheRead, 0);
  const units = (v: number) =>
    Number(v.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
  // Provider balance and local limits are comparable only in the same unit
  // and with time-aligned readings. Never cap a raw-token target this way.
  const sharedLeft =
    (share !== null || (w.mac && clipped && !w.stale)) && w.total !== null
      ? Math.max(0, 100 - w.total)
      : null;
  const tighter =
    sharedLeft !== null &&
    left !== null &&
    deviceLeft !== null &&
    sharedLeft < Math.min(left, deviceLeft);
  return (
    <div className="box flow">
      <div className="line">
        <div className="row">
          {w.shared && <span className="tag">Hub · {w.policy.pool}</span>}
          <span className={"tag " + (w.blocked ? "danger" : "")}>
            {w.blocked
              ? reject
                ? "Blocked"
                : "Paused"
              : willPause
                ? reject
                  ? "Reject at limit"
                  : "Auto-stop"
                : "Tracking only"}
          </span>
          {w.calibrating && <span className="tag warn">Calibrating</span>}
        </div>
        <small>
          {w.approximateStart && "Start ≈ "}
          {dateTime(w.start)} — {w.end ? dateTime(w.end) : "reset unknown"}
        </small>
      </div>
      <div className="line note">
        <span title={w.account || undefined}>
          {w.account ? "Account · " + w.account.slice(0, 8) : "No linked account"} · {w.host}
        </span>
        <span className={w.stale ? "warn" : ""}>
          {!w.asOf ? "No reading" : (w.stale ? "Stale" : "Checked") + " · " + dateTime(w.asOf)} · every
          minute
        </span>
      </div>
      {w.warning && !w.blocked && (
        <div className="warn" role="status">
          Warning · {w.policy.warnAt ?? 80}% of personal or device quota reached
        </div>
      )}
      {w.incomplete && (
        <small className="warn">Incomplete data · remaining quota may be overstated</small>
      )}
      <div className="columns">
        <div className="flow close">
          <small>Subscription</small>
          <div className="num">{percent(w.total)}</div>
          <Meter value={w.total} label="Subscription usage" />
          <small>
            {w.total === null
              ? "No provider reading"
              : "Available · " + percent(Math.max(0, 100 - w.total))}
          </small>
        </div>
        <div className="flow close">
          <small>
            {w.shared && w.deviceShare !== 100
              ? "My devices · " + denominator
              : w.mac || auto
                ? scope + " · " + denominator
                : "Me · " + denominator}
          </small>
          <div>
            <span className="num">{percent(personal, approximate)}</span> of {percent(w.cap)}
          </div>
          <Meter value={ratio(personal, w.cap)} estimate={approximate} label="My quota" marker />
          <small>
            {left === null
              ? "Insufficient data"
              : percent(ratio(personal, w.cap), approximate) +
                " of quota · " +
                percent(left, approximate) +
                " " +
                denominator +
                " left"}
          </small>
        </div>
        {(!w.mac || w.deviceShare !== 100) && (
          <div className="flow close">
            <small>{w.mac ? "Device limit" : "This BB · " + count(w.tokens) + " tokens"}</small>
            <div>
              <span className="num">{percent(deviceUsed, approximate)}</span> of {percent(w.allowance)}
            </div>
            <Meter value={ratio(deviceUsed, w.allowance)} estimate={approximate} label="Device limit" />
            <small>
              {deviceLeft === null
                ? percent(w.deviceShare) + " of my quota"
                : "Left · " + percent(deviceLeft, approximate) + " " + denominator}
            </small>
          </div>
        )}
      </div>
      {w.mac && <MacUsage w={w} willPause={willPause} />}
      {w.mac && clipped && (
        <small className="warn">
          App shares scaled to provider total{" "}
          <Info label="Adjusted app shares">
            The estimate exceeded reported usage. Each app’s share was reduced proportionally.
          </Info>
        </small>
      )}
      {tighter && (
        <div className="warn" role="status">
          Only {percent(sharedLeft)} left for everyone
        </div>
      )}
      <div className="line divide note">
        {w.source === "budget" ? (
          <span>
            100% budget = {budget == null ? "—" : count(budget)}{" "}
            {weightedBudget ? "weighted units" : "tokens"}
            <Info label="Budget details">
              The budget is a local target. Your share of the provider’s reported usage is unknown.
            </Info>
          </span>
        ) : w.source === "calibrated" || auto ? (
          <>
            <span>
              {share === null ? "Share unknown" : "My share of usage · " + percent(share, true)}
            </span>
            <span>
              {auto
                ? auto.method === "plan"
                  ? "≈ Model and plan"
                  : "≈ Observed usage"
                : "≈ Calibrated"}
            </span>
          </>
        ) : (
          <span>
            Personal share unknown
            <Info label="Personal share">
              {w.mac ? "Set a budget in Quotas & Hub." : "Set a budget or calibrate in Quotas & Hub."}
            </Info>
          </span>
        )}
      </div>
      {(auto || (w.tokens > 0 && w.weighted != null)) && (
        <div className="row">
          {auto && (
            <>
              <span className={"tag " + (auto.reliable ? "good" : "warn")}>
                {auto.reliable ? "Consistent readings" : "Low confidence"}
              </span>
              <Info label="Estimate details">
                <span className="flow close">
                  <span>
                    Samples · {auto.samples} · Change · {Number(auto.points.toFixed(2))} percentage
                    points
                  </span>
                  <span>
                    {auto.method === "plan"
                      ? "The assumed plan limit is an estimate. The provider doesn’t report it in these units."
                      : "Auto-stop based on observed usage needs consistent readings for all models. Other clients can affect the estimate."}
                  </span>
                  {w.policy.pool && <span>Group usage doesn’t train the estimate.</span>}
                  {!w.mac && <span>Only this BB instance counts.</span>}
                  <span>
                    {willPause
                      ? reject
                        ? "BB rejects new requests at the limit."
                        : w.blocked
                          ? "Limit reached. Confirm the next request in BB."
                          : "BB asks for confirmation at the limit."
                      : "This estimate won’t block requests."}
                  </span>
                </span>
              </Info>
            </>
          )}
          {w.tokens > 0 && w.weighted != null && (
            <span className="note">
              {units(w.weighted)} weighted units · Cache {percent(ratio(cacheRead, w.tokens))}
              <Info label="Model weights">
                <span className="flow close">
                  {w.models.map((m) => (
                    <span className="line" key={m.model}>
                      <span>{m.model}</span>
                      <span>
                        {count(m.tokens)} tokens ·{" "}
                        {m.weighted == null ? "—" : units(m.weighted) + " units"}
                      </span>
                    </span>
                  ))}
                  {auto?.unitsPerPoint && (
                    <strong>
                      {units(w.weighted)} / {units(100 * auto.unitsPerPoint)} units{" "}
                      {auto.method === "plan" ? "by plan" : "by observation"} · {percent(w.used, true)}
                    </strong>
                  )}
                  {!w.mac && clipped && <span>Estimate capped at reported subscription usage.</span>}
                  <span>
                    Weights compare input, cache reads and writes, and output across models. Output
                    includes reasoning.
                  </span>
                  {w.provider.toLowerCase() === "codex" && (
                    <span>
                      {!w.mac && "Codex Desktop and other apps are excluded. "}Known models use Standard
                      rate ratios. Actual speed and subscription charges may differ.
                    </span>
                  )}
                </span>
              </Info>
            </span>
          )}
        </div>
      )}
      {localPace && (
        <div className="line divide">
          <strong>
            {w.mac ? "Mac" : "BB"} forecast
            <Info label="Personal forecast">
              Average change while tracking this period · {units(localPace.perHour)} percentage points
              per hour.
            </Info>
          </strong>
          <span className={localPace.exhaustion ? "warn" : ""}>
            {localPace.exhaustion
              ? "Limit at " + dateTime(localPace.exhaustion)
              : percent(ratio(localPace.projected, Math.min(w.cap, w.allowance)), true) +
                " of quota by reset"}
          </span>
        </div>
      )}
      {pace && (
        <div className="line divide">
          <strong>
            Subscription forecast
            <Info label="Subscription forecast">
              Average change since the period began · {Number(pace.perHour.toFixed(2))} percentage points
              per hour.{" "}
              {risk ? "At this rate the limit will be reached before reset." : "Assumes the same pace."}
            </Info>
          </strong>
          <strong className={risk ? "warn" : "good"}>
            {w.total === 100
              ? "Limit reached"
              : pace.exhaustion !== null
                ? "100% at " + dateTime(pace.exhaustion)
                : percent(pace.projected, true) + " by reset"}
          </strong>
        </div>
      )}
      {w.policy.pool && !w.shared && (
        <span className="warn">
          {waitingForUsage(w)
            ? "Hub waiting for usage and reset time"
            : w.end
              ? "Hub shares pending"
              : "Hub waiting for reset time"}
        </span>
      )}
      {w.members.length > 0 && (
        <div className="flow divide">
          <h2>
            Members ·{" "}
            {w.source === "budget"
              ? weightedBudget
                ? "weighted budget"
                : "token budget"
              : "Hub estimates"}
          </h2>
          {w.members.map((m) => (
            <div className="flow close" key={m.member}>
              <div className="line">
                <strong>{m.member === member ? "Me · " + m.member : m.member}</strong>
                <span>
                  {percent(m.used, approximate)} of {percent(m.cap)}
                  {m.used !== null && " · left " + percent(Math.max(0, m.cap - m.used), approximate)}
                </span>
              </div>
              <Meter value={ratio(m.used, m.cap)} estimate={approximate} label={"Quota · " + m.member} />
              <div className="line note">
                <span>
                  {count(m.tokens)} tokens
                  {groupTokens > 0 &&
                    " · " + percent(ratio(m.tokens, groupTokens)) + " of group tokens"}{" "}
                  · {dateTime(m.lastSeen)}
                </span>
                {m.models.length > 0 && (
                  <Info label={"Models · " + m.member}>
                    {m.models.map((x) => x.model + " " + count(x.tokens)).join(" · ")}
                  </Info>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Subscriptions({
  data,
  selected,
  select,
  act,
  busy,
}: {
  data: Dashboard;
  selected: QuotaWindow;
  select: (id: string) => void;
  act: Act;
  busy: boolean;
}) {
  const sharedOnly = !!data.display?.sharedOnly;
  return (
    <section className="aq-picker" aria-label="Subscriptions">
      <div className="line">
        <div className="row">
          <strong>Subscriptions</strong>
          <Info label="Display and sharing">
            Show controls the usage bars on this computer. It never changes tracking, auto-stop or Hub
            sync. Shared only keeps subscriptions with a saved pool, including those waiting for a
            reading. Select a subscription to change Share, then save.
          </Info>
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={sharedOnly}
            disabled={busy}
            onChange={(e) => void act({ type: "sharedOnly", enabled: e.currentTarget.checked })}
          />
          Shared only
        </label>
      </div>
      {grouped(data.windows).map((group) => {
        const sub = data.windows.find((row) => row.subscription === group.id)!;
        const name = [group.name, group.hint].filter(Boolean).join(" · ");
        const chosen = group.id === selected.subscription;
        const pooled = !!sub.policy.pool;
        const filtered = sharedOnly && !pooled;
        const synced = group.rows.some((row) => row.shared);
        return (
          <div key={group.id} className={"aq-option" + (chosen ? " selected" : "")}>
            <button
              type="button"
              aria-pressed={chosen}
              title={name}
              onClick={() => select(chosen ? selected.id : sub.id)}
            >
              <span className="clip">{name}</span>
              <small className={pooled ? (synced ? "good" : "warn") : ""}>
                {pooled ? (synced ? "Shared" : "Pending") : "Local"}
              </small>
            </button>
            <label className="row" title={filtered ? "Shared only" : undefined}>
              <input
                type="checkbox"
                aria-label={"Show " + name}
                checked={isVisible(sub, data.display)}
                disabled={busy || filtered}
                onChange={(e) =>
                  void act({
                    type: "visibility",
                    subscription: group.id,
                    visible: e.currentTarget.checked,
                  })
                }
              />
              Show
            </label>
          </div>
        );
      })}
    </section>
  );
}

function periodLabel(w: Parameters<typeof periodName>[0]) {
  const { family, period } = periodName(w);
  return [family, period].filter(Boolean).join(" ");
}

function SubscriptionRows({
  rows,
  data,
  mine,
  open,
  picks,
  select,
}: {
  rows: QuotaWindow[];
  data: Dashboard;
  mine: boolean;
  open?: string;
  picks: Record<string, string>;
  select: (subscription: string, id: string, expanded: boolean) => void;
}) {
  const { now, hub } = data;
  return (
    <div className="qs-rows">
      {grouped(rows).map(({ id, name, hint, rows: options }) => {
        // Periods can overlap. Always use the very same window for the meter and attribution.
        const windows = rows.filter((x) => x.subscription === id);
        const w =
          windows.find((x) => x.id === open) ??
          windows.find((x) => x.id === picks[id] && (!x.end || x.end > now)) ??
          priority(windows, now) ??
          windows[0];
        const expanded = open === w.id;
        const title = hint ? name + " · " + hint : name;
        const stale =
          (!!w.asOf && (w.stale || now - w.asOf > 180000)) || (w.end !== null && w.end <= now);
        const value = stale ? null : mine ? ratio(personalUsage(w), w.cap) : w.total;
        const blocked = windows.find((x) => x.blocked && (!x.end || x.end > now));
        const tone =
          blocked || (value ?? 0) >= 100 ? "danger" : w.warning || (value ?? 0) >= 85 ? "warn" : "good";
        const reset = !w.asOf && w.label === "UTC month" ? "UTC month ends" : "Reset";
        function choose(windowId: string, showDetails: boolean) {
          select(id, windowId, showDetails);
        }
        return (
          <section key={id} className="qs-sub" aria-label={title}>
            <div className="qs-who">
              <strong title={title}>
                {name}
                {hint && <small> · {hint}</small>}
              </strong>
              {options.length > 1 ? (
                <select
                  aria-label={"Period · " + title}
                  value={w.id}
                  onChange={(e) => choose(e.currentTarget.value, expanded)}
                >
                  {options.map((x) => (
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
            <div
              className="qs-bar"
              title={
                mine
                  ? "My quota · " + percent(w.cap)
                  : w.source === "budget"
                    ? "Plan"
                    : "Plan · My cap " + percent(w.cap)
              }
            >
              <QuotaTrack
                value={value}
                mine={mine}
                cap={w.source === "budget" ? null : w.cap}
                tone={tone}
                stale={stale}
                label={title + " · " + periodLabel(w)}
              />
              <strong className={tone === "good" ? "" : tone}>
                {percent(value, mine && w.source !== "budget")}
              </strong>
            </div>
            <small className="qs-time" title={reset + " · " + dateTime(w.end)}>
              {w.end && w.end > now && "↻ "}
              {remaining(w.end, now)}
            </small>
            <Distribution w={w} now={now} hub={hub} />
            <button
              className="link qs-more"
              type="button"
              aria-label={"Details · " + title}
              aria-expanded={expanded}
              onClick={() => choose(w.id, !expanded)}
            >
              {expanded ? "Collapse" : "Details"}
            </button>
          </section>
        );
      })}
    </div>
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
  const [chosen, setChosen] = useState<string | null>(
    () => detailId ?? priority(data.windows, data.now)?.id ?? null,
  );
  const [expanded, expand] = useState(!!detailId);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [view, setView] = useState<"current" | "history" | "settings">(
    startSettings ? "settings" : "current",
  );
  const settings = view === "settings";
  const [period, setPeriod] = useState<Period>("7d");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [mine, setMine] = useBarScale();
  const rows =
    view === "current" ? data.windows.filter((row) => isVisible(row, data.display)) : data.windows;
  const w = rows.find((it) => it.id === chosen) ?? priority(rows, data.now) ?? rows[0];
  const periods = w ? data.windows.filter((item) => item.subscription === w.subscription) : [];
  const hub = data.hub;
  const execute: Act = async (action) => {
    if (busy) return;
    setFailure("");
    setBusy(true);
    try {
      await act(action);
    } catch (e) {
      setFailure(
        action.type === "join"
          ? "Connection failed. Check the HTTPS address and invite."
          : e instanceof Error
            ? e.message
            : "Action failed",
      );
    } finally {
      setBusy(false);
    }
  };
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
            <button type="button" aria-pressed={view === "current"} onClick={() => setView("current")}>
              Usage
            </button>
            {loadHistory && (
              <button type="button" aria-pressed={view === "history"} onClick={() => setView("history")}>
                History
              </button>
            )}
            <button type="button" aria-pressed={settings} onClick={() => setView("settings")}>
              Quotas &amp; Hub
            </button>
          </div>
          {view === "current" && data.windows.length > 0 && (
            <div className="row aq-scale">
              <div className="aq-mode" role="group" aria-label="Bar scale">
                <button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>
                  Plan
                </button>
                <button type="button" aria-pressed={mine} onClick={() => setMine(true)}>
                  Mine
                </button>
              </div>
              {(hub || data.display?.sharedOnly) && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={!!data.display?.sharedOnly}
                    disabled={busy}
                    onChange={(e) =>
                      void execute({ type: "sharedOnly", enabled: e.currentTarget.checked })
                    }
                  />
                  Shared only
                </label>
              )}
            </div>
          )}
          <div className="row">
            {hub && (
              <span className={"tag " + (hub.error ? "warn" : "good")}>
                {hub.error ? "Check Hub" : hub.member}
                <Info label="Hub sync">
                  {hub.device} · Syncs every 30 seconds. Last sync · {dateTime(hub.lastSync)}
                </Info>
              </span>
            )}
            <small title="Checked">
              {w?.asOf
                ? new Date(w.asOf).toLocaleTimeString("en-US", {
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                  })
                : ""}
            </small>
            <IconButton
              icon="refresh"
              label={busy ? "Working…" : "Refresh"}
              busy={busy}
              run={() => void execute({ type: "refresh" })}
            />
          </div>
        </div>

        {hub?.error && !settings && (
          <small className="warn" role="status">
            {hub.error}
          </small>
        )}
        {(failure || data.error) && (
          <div className="notice" role="alert">
            {failure || data.error}
          </div>
        )}
        {data.unassigned > 0 && (
          <span className="warn">
            {count(data.unassigned)} unassigned tokens{" "}
            <Info label="Unassigned tokens">The subscription or model could not be identified.</Info>
          </span>
        )}
        {data.paused.map((p) => (
          <PauseCard key={p.threadId} pause={p} busy={busy} act={execute} openThread={openThread} />
        ))}
        {w && view === "history" && loadHistory ? (
          <>
            <div className="line">
              <label>
                Subscription
                <select
                  aria-label="History subscription"
                  value={w.subscription}
                  onChange={(e) =>
                    setChosen(data.windows.find((x) => x.subscription === e.target.value)?.id ?? null)
                  }
                >
                  {[...new Map(data.windows.map((x) => [x.subscription, x])).values()].map((x) => (
                    <option key={x.subscription} value={x.subscription}>
                      {x.provider} · {x.account?.slice(0, 8) ?? "no ID"} · {x.host}
                    </option>
                  ))}
                </select>
              </label>
              <div className="switch">
                {(["7d", "30d"] as const).map((value) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={period === value}
                    onClick={() => setPeriod(value)}
                  >
                    {value === "7d" ? "7 days" : "30 days"}
                  </button>
                ))}
              </div>
            </div>
            <small>
              BB since install{" "}
              <Info label="History coverage">
                History includes BB activity since installation. See Usage for the current subscription
                period.
              </Info>
            </small>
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
        ) : w ? (
          <>
            {settings ? (
              <Subscriptions data={data} selected={w} select={setChosen} act={execute} busy={busy} />
            ) : (
              <SubscriptionRows
                rows={rows}
                data={data}
                mine={mine}
                open={expanded ? w.id : undefined}
                picks={picks}
                select={(subscription, id, show) => {
                  setPicks((prev) => ({ ...prev, [subscription]: id }));
                  setChosen(id);
                  expand(show);
                }}
              />
            )}
            {settings ? (
              <>
                <PolicyForm
                  key={JSON.stringify([w.subscription, w.policy, hub?.url, hub?.member, hub?.device])}
                  w={w}
                  windows={periods}
                  hub={hub}
                  busy={busy}
                  act={execute}
                />
                {!w.policy.includeDesktop && periods.length > 1 && (
                  <label>
                    Calibration period
                    <select value={w.id} onChange={(e) => setChosen(e.currentTarget.value)}>
                      {periods.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!w.policy.includeDesktop && <Calibration key={w.id} w={w} busy={busy} act={execute} />}
              </>
            ) : expanded ? (
              <div className="aq-detail flow">
                <div className="line">
                  <strong>
                    {providerName(w.provider)} · {periodLabel(w)}
                  </strong>
                  <small>{count(w.tokens)} tokens</small>
                </div>
                <details className="qs-advanced" key={w.id}>
                  <summary>Advanced · Charts &amp; devices</summary>
                  <Overview w={w} now={data.now} member={hub?.member} />
                </details>
                {!w.mac && data.since && data.since > w.start && (
                  <small>
                    Tracking since {dateTime(data.since)}{" "}
                    <Info label="Tracking start">Earlier activity is excluded from your quota.</Info>
                  </small>
                )}
                {!w.mac && preview && data.since != null && data.since > w.start && (
                  <Earlier key={w.id} w={w} read={preview} />
                )}
                <WindowBreakdown key={w.id} w={w} openThread={openThread} />
                <div className="line divide">
                  <small>{w.end ? "Reset · " + dateTime(w.end) : "Reset unknown"}</small>
                  <button type="button" className="link" onClick={() => expand(false)}>
                    Collapse
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : data.windows.length ? (
          <div className="box line">
            <span>No visible subscriptions</span>
            <button type="button" className="link" onClick={() => setView("settings")}>
              Manage subscriptions
            </button>
          </div>
        ) : (
          <div className="box flow close">
            <h2>No subscription data</h2>
            <small>
              Connect a provider in BB and send a message.{" "}
              <Info label="First reading">Usage updates every minute.</Info>
            </small>
          </div>
        )}
        {settings && <Connection hub={hub} busy={busy} act={execute} issueInvite={issueInvite} />}
      </div>
    </div>
  );
}
