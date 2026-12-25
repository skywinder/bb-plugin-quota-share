import { modelWeights } from "../weights.js";
import { useEffect, useRef, useState } from "react";
import type { Dashboard, InviteTarget, IssuedInvite, Policy, QuotaWindow } from "../types.js";
import type { Act } from "./Usage.js";
import { providerName } from "./Compact.js";
import { Info } from "./Info.js";
import { dateTime, percent } from "./format.js";

type Controls = { act: Act; busy: boolean };
type Hub = Dashboard["hub"];

type IssueInvite = (target: InviteTarget) => Promise<IssuedInvite>;
const seat = (target: InviteTarget) => target.member + " · " + target.device;

function InviteCode({ value, close }: { value: IssuedInvite; close: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  async function copyCode() {
    if (Date.now() >= value.expiresAt) return close();
    try {
      await navigator.clipboard.writeText(value.code);
      setCopy("copied");
    } catch {
      input.current?.focus();
      input.current?.select();
      setCopy("manual");
    }
  }
  return (
    <div className="flow close">
      <input
        ref={input}
        aria-label="Invite code"
        readOnly
        autoComplete="off"
        spellCheck={false}
        value={value.code}
        onFocus={(e) => e.currentTarget.select()}
        style={{ fontFamily: "monospace" }}
      />
      <div className="row">
        <button type="button" className="primary" onClick={copyCode}>
          {copy === "copied" ? "Copied" : "Copy code"}
        </button>
        <button type="button" onClick={close}>
          Close
        </button>
        <small>One use · Expires {dateTime(value.expiresAt)}</small>
        {copy === "manual" && <small role="status">Copy the selected code manually.</small>}
      </div>
    </div>
  );
}

function Invitations({
  targets,
  issue,
  busy,
}: {
  targets: InviteTarget[];
  issue: IssueInvite;
  busy: boolean;
}) {
  const [selected, setSelected] = useState("");
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState<InviteTarget>();
  const [issued, setIssued] = useState<IssuedInvite>();
  // Keep the expiry only until the next roster refresh. A cleared expiry means the code was used.
  const [local, setLocal] = useState<{ target: InviteTarget; until: number }>();
  const target = targets.find((t) => seat(t) === selected) ?? targets[0];
  const name = seat(target);
  const until = local?.target === target ? local.until : target.pendingUntil;
  const confirmed =
    confirm &&
    seat(confirm) === name &&
    confirm.paired === target.paired &&
    confirm.pendingUntil === until;
  useEffect(() => {
    if (!issued) return;
    if (issued.expiresAt !== until) {
      setIssued(undefined);
      return;
    }
    const timer = setTimeout(() => setIssued(undefined), Math.max(0, issued.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [issued, until]);

  async function create() {
    if (busy || working) return;
    setFailed(false);
    const pendingUntil = until && until > Date.now() ? until : null;
    if ((target.paired || pendingUntil) && !confirmed) {
      setConfirm({ ...target, pendingUntil: until });
      return;
    }
    setWorking(true);
    setConfirm(undefined);
    try {
      const value = await issue({ ...target, pendingUntil });
      if (value.expiresAt <= Date.now()) throw Error();
      setLocal({ target, until: value.expiresAt });
      setIssued(value);
    } catch {
      setFailed(true);
    } finally {
      setWorking(false);
    }
  }

  if (issued && issued.expiresAt === until)
    return (
      <div className="flow close" style={{ flex: "1 1 100%" }}>
        <strong>{name}</strong>
        <InviteCode value={issued} close={() => setIssued(undefined)} />
      </div>
    );
  if (confirmed)
    return (
      <div className="row">
        <span>
          {target.paired ? (
            <>
              Reinvite <strong>{name}</strong>? The current device stays connected until the code is
              used.
              {until && until > Date.now() ? " This replaces the active code." : ""}
            </>
          ) : (
            <>Replace the active code for {name}?</>
          )}
        </span>
        <button type="button" disabled={busy} onClick={create}>
          {target.paired ? "Create replacement" : "Replace code"}
        </button>
        <button type="button" onClick={() => setConfirm(undefined)}>
          Cancel
        </button>
      </div>
    );
  return (
    <>
      {targets.length > 1 && (
        <select
          aria-label="Invite target"
          value={name}
          disabled={busy || working}
          style={{ width: "auto", marginTop: 0 }}
          onChange={(e) => {
            setSelected(e.currentTarget.value);
            setFailed(false);
          }}
        >
          {targets.map((t) => (
            <option key={seat(t)}>{seat(t)}</option>
          ))}
        </select>
      )}
      <button type="button" className="primary" title={name} disabled={busy || working} onClick={create}>
        {working ? "Creating…" : target.paired ? "Reinvite friend" : "Invite friend"}
      </button>
      {target.paired && targets.length === 1 && <small>{name}</small>}
      {failed && (
        <small className="warn" role="alert">
          Invite unavailable. Refresh and try again.
        </small>
      )}
    </>
  );
}

export function Connection({
  hub,
  act,
  busy,
  issueInvite,
}: Controls & { hub: Hub; issueInvite?: IssueInvite }) {
  const [confirm, setConfirm] = useState(false);
  const [url, setUrl] = useState("");
  const [invite, setInvite] = useState("");
  return (
    <div className="flow box">
      <div className="line">
        <div className="row">
          <h2>Hub sync</h2>
          <Info label="About Hub sync">
            Connect a device once, then choose a pool for each subscription. The Hub receives per-model
            totals and reset times. Messages, thread titles and provider keys stay on this device.
          </Info>
        </div>
        <span className="note">{hub ? "Every 30 seconds" : "Optional"}</span>
      </div>
      {hub ? (
        <>
          <div className="flow close">
            <div className="line">
              <strong>
                {hub.member} · {hub.device}
              </strong>
              <span>{hub.url}</span>
            </div>
            <div className="note">Last sync · {dateTime(hub.lastSync)}</div>
            {hub.error && <span className="warn">{hub.error}</span>}
          </div>
          {confirm ? (
            <div className="row">
              <span>Disconnect this device? The Hub keeps previously shared totals.</span>
              <button disabled={busy} type="button" onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                disabled={busy}
                className="danger"
                type="button"
                onClick={() => {
                  setConfirm(false);
                  void act({ type: "disconnect" });
                }}
              >
                Disconnect
              </button>
            </div>
          ) : (
            <div className="row">
              {issueInvite &&
                hub.inviteTargets &&
                (hub.inviteTargets.length ? (
                  <Invitations
                    key={JSON.stringify([
                      hub.url,
                      hub.member,
                      hub.device,
                      hub.inviteTargets.map((t) => [seat(t), t.paired]),
                    ])}
                    targets={hub.inviteTargets}
                    issue={issueInvite}
                    busy={busy}
                  />
                ) : (
                  <small>No open invite slots</small>
                ))}
              <button type="button" disabled={busy} onClick={() => setConfirm(true)}>
                Disconnect device
              </button>
            </div>
          )}
        </>
      ) : (
        <details>
          <summary style={{ cursor: "pointer" }}>Connect a device</summary>
          <form
            className="flow"
            style={{ marginTop: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !invite.trim()) return;
              setInvite("");
              void act({ type: "join", url: url.trim(), invite: invite.trim() });
            }}
          >
            <div className="columns">
              <label>
                Hub URL
                <input
                  type="url"
                  autoComplete="off"
                  required
                  pattern="https://.+"
                  placeholder="https://quota.example.org"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <label>
                One-time invite
                <input
                  type="password"
                  autoComplete="off"
                  required
                  value={invite}
                  onChange={(e) => setInvite(e.target.value)}
                />
              </label>
            </div>
            <div>
              <button type="submit" className="primary" disabled={busy || !invite.trim()}>
                Connect Hub
              </button>
            </div>
          </form>
        </details>
      )}
    </div>
  );
}

const weightLabels = [
  ["input", "Uncached input"],
  ["output", "Output"],
  ["cacheRead", "Cache read"],
  ["cacheWrite", "Cache write"],
] as const;

// Preserve overrides for periods temporarily absent from a provider response.
export function periodBudgets(saved: Policy["budgets"], edits: Record<string, string>) {
  const result = { ...saved };
  for (const [key, draft] of Object.entries(edits)) {
    if (draft === "") delete result[key];
    else result[key] = +draft;
  }
  return result;
}

// A consent belongs to one pool. Removing it must never switch off local accounting.
export function desktopPolicy(
  saved: Policy,
  includeDesktop: boolean,
  pool: string,
  approvedPool: string,
) {
  if (saved.pool && includeDesktop !== !!saved.includeDesktop) return null;
  const shareDesktop = includeDesktop && !!pool.trim();
  if (shareDesktop && pool.trim() !== approvedPool) return null;
  return { includeDesktop, shareDesktop };
}

export function PolicyForm({
  w,
  windows,
  act,
  busy,
  hub,
}: Controls & { w: QuotaWindow; windows: QuotaWindow[]; hub: Hub }) {
  const [personal, setPersonal] = useState(String(w.policy.personal));
  const [device, setDevice] = useState(String(w.policy.device));
  const [budget, setBudget] = useState(String(w.policy.budget ?? ""));
  const [unit, setUnit] = useState(w.policy.unit ?? "tokens");
  const unitChanged = unit !== (w.policy.unit ?? "tokens");
  const [action, setAction] = useState(w.policy.action ?? "wait");
  const [modelRates, setModelRates] = useState(w.policy.modelWeights ?? {});
  const ratesChanged = JSON.stringify(modelRates) !== JSON.stringify(w.policy.modelWeights ?? {});
  const models = [
    ...new Set([
      ...windows.flatMap((x) => x.models.map((m) => m.model.trim().toLowerCase())),
      ...Object.keys(modelRates),
    ]),
  ].filter(
    (x) =>
      /^[a-z0-9][a-z0-9._:/-]{0,95}$/.test(x) &&
      !["constructor", "prototype", "unknown", "auto", "default"].includes(x),
  );
  const [edits, setEdits] = useState<Record<string, string>>({});
  const periods = new Map(
    windows.flatMap((item) => (item.budgetKey ? [[item.budgetKey, item.label] as const] : [])),
  );
  const budgets = periodBudgets(w.policy.budgets, edits);
  const budgetsChanged = Object.keys(edits).some((key) => budgets[key] !== w.policy.budgets?.[key]);
  const [weights, setWeights] = useState(() => ({
    input: String(w.policy.weights?.input ?? 1),
    output: String(w.policy.weights?.output ?? 1),
    cacheRead: String(w.policy.weights?.cacheRead ?? 1),
    cacheWrite: String(w.policy.weights?.cacheWrite ?? 1),
  }));
  const [restoreWeights, setRestoreWeights] = useState(false);
  const weightsChanged =
    restoreWeights || weightLabels.some(([key]) => +weights[key] !== (w.policy.weights?.[key] ?? 1));
  // Turning Share off drafts an unlink, without forgetting the ID if the user changes their mind.
  const [sharing, setSharing] = useState(!!w.policy.pool);
  const [poolId, setPoolId] = useState(w.policy.pool);
  const pool = sharing ? poolId.trim() : "";
  const activePool = sharing && w.shared && pool === w.policy.pool;
  const customDevice = +device !== 100 || (activePool && w.deviceShare !== 100);
  const validPool = !sharing || (!!hub && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(poolId));
  const [includeDesktop, setDesktop] = useState(w.policy.includeDesktop ?? false);
  const [approvedPool, approvePool] = useState(
    w.policy.includeDesktop && w.policy.shareDesktop ? w.policy.pool : "",
  );
  const codex = w.provider === "codex";
  const mac = codex && includeDesktop;
  const desktop = codex ? desktopPolicy(w.policy, mac, pool, approvedPool) : {};
  const consent = mac && !!pool && pool === approvedPool;
  const alreadyShared = consent && w.policy.shareDesktop && pool === w.policy.pool;
  const disclosure =
    "Members see token totals by model and available quota percentages, including tokens already used this period. Messages, thread titles and app breakdowns stay on this Mac.";
  const [enabled, setEnabled] = useState(w.policy.enabled);
  const [automatic, setAutomatic] = useState(w.policy.automatic ?? true);
  const [autoPause, setAutoPause] = useState(w.policy.autoPause ?? "observed");
  const [warnAt, setWarnAt] = useState(String(w.policy.warnAt ?? 80));
  const [stopGrace, setStopGrace] = useState(String(w.policy.stopGrace ?? 0));
  const [allowCompact, setAllowCompact] = useState(w.policy.allowCompact ?? true);
  const [stopActive, setStopActive] = useState(w.policy.stopActive ?? true);
  const weighted = unit === "weighted";
  const hasSavedBudget = !!w.policy.budget || Object.keys(w.policy.budgets ?? {}).length > 0;
  const changed =
    unitChanged ||
    ratesChanged ||
    action !== (w.policy.action ?? "wait") ||
    +personal !== w.policy.personal ||
    +device !== w.policy.device ||
    (budget === "" ? null : +budget) !== w.policy.budget ||
    budgetsChanged ||
    weightsChanged ||
    sharing !== !!w.policy.pool ||
    pool !== w.policy.pool ||
    mac !== !!w.policy.includeDesktop ||
    consent !== !!w.policy.shareDesktop ||
    enabled !== w.policy.enabled ||
    automatic !== (w.policy.automatic ?? true) ||
    autoPause !== (w.policy.autoPause ?? "observed") ||
    +warnAt !== (w.policy.warnAt ?? 80) ||
    +stopGrace !== (w.policy.stopGrace ?? 0) ||
    allowCompact !== (w.policy.allowCompact ?? true) ||
    stopActive !== (w.policy.stopActive ?? true);
  const canSave = !busy && changed && validPool && !!desktop;
  return (
    <form
      className="flow box"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSave) return;
        const { weights: savedWeights, ...existing } = w.policy;
        void act({
          type: "save",
          subscription: w.subscription,
          policy: {
            ...existing,
            ...(!restoreWeights && savedWeights && { weights: savedWeights }),
            unit,
            action,
            ...(ratesChanged && { modelWeights: modelRates }),
            enabled,
            automatic,
            autoPause,
            warnAt: +warnAt,
            stopActive,
            stopGrace: +stopGrace,
            allowCompact,
            personal: +personal,
            device: +device,
            budget: budget === "" ? null : +budget,
            ...(budgetsChanged && { budgets }),
            ...(weightsChanged &&
              !restoreWeights && {
                weights: {
                  input: +weights.input,
                  output: +weights.output,
                  cacheRead: +weights.cacheRead,
                  cacheWrite: +weights.cacheWrite,
                },
              }),
            pool,
            ...desktop,
          },
        });
      }}
    >
      <div className="line">
        <div className="row">
          <h2>{providerName(w.provider)} · All periods</h2>
          <Info label="How quotas work">
            Set your share of the full subscription. The Hub plan takes priority while connected.
          </Info>
        </div>
        <div className="row">
          <label className="row">
            <input
              type="checkbox"
              checked={sharing}
              disabled={!hub && !sharing}
              onChange={(e) => setSharing(e.target.checked)}
            />
            Share
          </label>
          {hub ? (
            <Info label="Pool details">
              Share this subscription with the Hub. Use the same pool ID, units and budget on each
              device. Turn off Share and save to stop syncing. The Hub keeps past totals.
            </Info>
          ) : (
            <small>Connect in Hub sync ↓</small>
          )}
          <label className="row">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Auto-stop
          </label>
        </div>
      </div>
      {sharing && (
        <div className="flow close">
          <label>
            Hub pool ID
            <input
              type="text"
              required
              value={poolId}
              onChange={(e) => {
                setPoolId(e.target.value);
                approvePool("");
              }}
              pattern={"[A-Za-z0-9][A-Za-z0-9._\\-]{0,63}"}
              maxLength={64}
              placeholder="Required"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          {poolId && !validPool && <small className="warn">Invalid pool ID</small>}
          {mac && validPool && (
            <>
              <div className="row">
                <label className="row">
                  <input
                    type="checkbox"
                    required
                    checked={consent}
                    onChange={(e) => {
                      approvePool(e.target.checked ? pool : "");
                      if (!e.target.checked && w.policy.shareDesktop && pool === w.policy.pool)
                        setSharing(false);
                    }}
                  />
                  Share combined BB and Codex Desktop usage with the Hub
                </label>
                {alreadyShared && <Info label="Shared data">{disclosure}</Info>}
              </div>
              {!alreadyShared && <small>{disclosure}</small>}
              {!consent && (
                <small className="warn" role="status">
                  Confirm sharing or turn off Share. Desktop tracking stays on.
                </small>
              )}
            </>
          )}
        </div>
      )}
      <div className="line">
        <div className="row">
          <label className="row">
            My share (%)
            <input
              type="number"
              step="0.01"
              min="1"
              max="100"
              required
              style={{ width: 84, marginTop: 0 }}
              value={personal}
              onChange={(e) => setPersonal(e.target.value)}
            />
          </label>
          {activePool && <small>Hub · {percent(w.cap)}</small>}
        </div>
        {codex && (
          <div className="row">
            <label className="row">
              <input
                type="checkbox"
                checked={includeDesktop}
                disabled={!!w.policy.pool}
                onChange={(e) => {
                  setDesktop(e.target.checked);
                  approvePool("");
                }}
              />
              Include Codex Desktop on this Mac
            </label>
            <Info label="Codex Desktop details">
              Quota Share checks BB and Codex Desktop usage every minute. The combined total counts
              toward your quota. Auto-stop only affects BB. Manual calibration is unavailable in this
              mode.
              {w.policy.pool &&
                " To change sources, turn off Share and save first. The Hub keeps past totals."}
            </Info>
          </div>
        )}
      </div>
      {codex && w.policy.includeDesktop && !mac && (
        <small className="warn">Saving will delete the local Desktop snapshot.</small>
      )}
      <details>
        <summary style={{ cursor: "pointer" }}>
          Advanced · Devices{customDevice && <small> · Custom</small>}
        </summary>
        <div className="row" style={{ marginTop: 8 }}>
          <label className="row">
            Device share (%)
            <input
              type="number"
              step="0.01"
              min="1"
              max="100"
              required
              style={{ width: 84, marginTop: 0 }}
              value={device}
              onChange={(e) => setDevice(e.target.value)}
            />
          </label>
          <Info label="Device share">
            Split your share across your computers. Use 100% for one computer.
            {activePool && " The Hub sets the device split while connected."}
          </Info>
          <small>Local cap · {percent((+personal * +device) / 100)}</small>
          {activePool && <small>Hub device share · {percent(w.deviceShare)}</small>}
        </div>
      </details>
      <div className="flow close divide">
        <div className="line">
          <div className="row">
            <h2>Limits &amp; alerts</h2>
            <Info label="Limit actions">
              {action === "reject"
                ? "BB won’t queue rejected messages. You’ll need to resend them."
                : action === "notify"
                  ? "Alerts appear in this panel. BB keeps running."
                  : "BB pauses new messages at the limit. You can allow one message through."}
              {action !== "notify" &&
                automatic &&
                autoPause === "always" &&
                " A rough estimate can trigger auto-stop early."}
            </Info>
          </div>
          <div className="row">
            <label className="row">
              <input
                type="checkbox"
                checked={automatic}
                onChange={(e) => setAutomatic(e.target.checked)}
              />
              Automatic estimates
            </label>
            <Info label="About automatic estimates">
              Estimates only affect auto-stop for new BB messages.
              {sharing
                ? " In a pool, estimates require your entire share to be assigned to this device. Group usage doesn’t affect the estimate."
                : " By default, auto-stop needs at least three consistent readings covering a rise of three percentage points or more."}
            </Info>
          </div>
        </div>
        <div className="columns">
          <label>
            At the limit
            <select value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
              <option value="wait">Pause and allow one retry</option>
              <option value="reject">Reject new messages</option>
              <option value="notify">Warn only</option>
            </select>
          </label>
          <label>
            Warn at (% of my quota)
            <input
              type="number"
              min="1"
              max="100"
              step="1"
              required
              value={warnAt}
              onChange={(e) => setWarnAt(e.target.value)}
            />
          </label>
          <label>
            Stop on estimates
            <select
              disabled={!enabled || !automatic || action === "notify"}
              value={autoPause}
              onChange={(e) => setAutoPause(e.target.value as typeof autoPause)}
            >
              <option value="observed">After consistent readings</option>
              <option value="never">Never</option>
              <option value="always">Even with low confidence</option>
            </select>
          </label>
        </div>
        <details>
          <summary style={{ cursor: "pointer" }}>Active turns &amp; /compact</summary>
          <div className="flow close" style={{ marginTop: 8 }}>
            <div className="row">
              <label className="row">
                <input
                  type="checkbox"
                  checked={stopActive}
                  disabled={!enabled || action === "notify"}
                  onChange={(e) => setStopActive(e.target.checked)}
                />
                {mac ? "Stop active BB turns at the budget limit" : "Stop active BB turns at the limit"}
              </label>
              <Info label="When active turns stop">
                {mac
                  ? "Only a fixed budget can stop an active turn."
                  : "An active turn can stop only with a fixed budget or manual calibration."}{" "}
                Grace allows the turn to run past your quota by the specified number of percentage
                points.
              </Info>
            </div>
            {enabled && action !== "notify" && stopActive && (
              <label>
                Grace (percentage points of the full limit)
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  required
                  value={stopGrace}
                  onChange={(e) => setStopGrace(e.target.value)}
                />
              </label>
            )}
            <label className="row">
              <input
                type="checkbox"
                disabled={!enabled}
                checked={allowCompact}
                onChange={(e) => setAllowCompact(e.target.checked)}
              />
              Allow /compact while paused
            </label>
          </div>
        </details>
      </div>
      <details className="divide">
        <summary style={{ cursor: "pointer" }}>
          Budgets &amp; units{hasSavedBudget && " · Custom"}
        </summary>
        <div className="flow close" style={{ marginTop: 8 }}>
          <div className="row">
            <strong>Fixed budget</strong>
            <Info label="Budget details">
              A fixed budget takes priority over estimates and manual calibration. Weighted units account
              for the model, input, output and cache. In token mode, each token counts equally. Leave a
              period blank to use the default budget.
            </Info>
          </div>
          <div className="columns">
            <label>
              {weighted ? "Default budget (weighted units)" : "Default budget (tokens)"}
              <input
                type="number"
                min="1"
                max="1000000000000"
                step="1"
                placeholder="No fixed budget"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
            <label>
              Budget and calibration units
              <select
                value={unit}
                disabled={hasSavedBudget}
                onChange={(e) => setUnit(e.target.value as typeof unit)}
              >
                <option value="tokens">Tokens</option>
                <option value="weighted">Weighted units</option>
              </select>
            </label>
          </div>
          {hasSavedBudget && <small>Clear all budgets and save before changing units.</small>}
          {hasSavedBudget && (
            <button
              type="button"
              onClick={() => {
                setBudget("");
                setEdits(
                  Object.fromEntries(
                    Object.keys({ ...w.policy.budgets, ...edits }).map((key) => [key, ""]),
                  ),
                );
              }}
            >
              Clear all budgets
            </button>
          )}
          {periods.size > 0 && (
            <details>
              <summary style={{ cursor: "pointer" }}>
                Budgets by period
                {Object.keys(budgets).length > 0 && " · " + Object.keys(budgets).length}
              </summary>
              <div className="flow close" style={{ marginTop: 8 }}>
                <div className="columns">
                  {[...periods].map(([key, label]) => (
                    <label key={key}>
                      {label} · {weighted ? "weighted units" : "tokens"}
                      <input
                        type="number"
                        min="1"
                        max="1000000000000"
                        step="1"
                        placeholder={budget || (mac ? "No budget" : "Use calibration")}
                        value={edits[key] ?? String(w.policy.budgets?.[key] ?? "")}
                        onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
              </div>
            </details>
          )}
        </div>
      </details>
      <details>
        <summary style={{ cursor: "pointer" }}>
          Token weights
          {!restoreWeights && (w.policy.weights || weightsChanged) && " · Custom"}
        </summary>
        <div className="flow close" style={{ marginTop: 8 }}>
          <div className="row">
            <strong>Category multipliers</strong>
            <Info label="Token weight details">
              These multipliers override the standard ratios for models without custom rates. They affect
              estimates, weighted budgets and manual calibration. Raw token budgets stay the same.
            </Info>
          </div>
          <div className="columns">
            {weightLabels.map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min="0.001"
                  max="1000"
                  step="any"
                  required
                  value={weights[key]}
                  onChange={(e) => {
                    setRestoreWeights(false);
                    setWeights({ ...weights, [key]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
          {w.policy.weights && !restoreWeights && (
            <button
              type="button"
              onClick={() => {
                setWeights({ input: "1", output: "1", cacheRead: "1", cacheWrite: "1" });
                setRestoreWeights(true);
              }}
            >
              Restore default weights
            </button>
          )}
        </div>
      </details>
      {models.length > 0 && (
        <details>
          <summary style={{ cursor: "pointer" }}>Model rates</summary>
          <div className="flow" style={{ marginTop: 8 }}>
            <div className="row">
              <strong>Units per million tokens</strong>
              <Info label="Model rate details">
                Custom rates override category multipliers for estimates and weighted budgets. Enter
                input and cache reads separately.
              </Info>
            </div>
            {models.map((model) => {
              const custom = Object.hasOwn(modelRates, model) ? modelRates[model] : null;
              const base = modelWeights(model);
              return (
                <div key={model} className="divide flow close">
                  <div className="line">
                    <strong>{model}</strong>
                    <button
                      type="button"
                      className="compact"
                      disabled={!custom && Object.keys(modelRates).length >= 64}
                      onClick={() => {
                        const next = { ...modelRates };
                        if (custom) delete next[model];
                        else next[model] = base ?? { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
                        setModelRates(next);
                      }}
                    >
                      {custom ? "Reset" : "Edit rates"}
                    </button>
                  </div>
                  {custom ? (
                    <div className="columns">
                      {weightLabels.map(([key, label]) => (
                        <label key={key}>
                          {label}
                          <input
                            type="number"
                            required
                            min={key === "input" || key === "output" ? 0.001 : 0}
                            max="1000"
                            step="any"
                            defaultValue={custom[key]}
                            onChange={(e) =>
                              setModelRates({
                                ...modelRates,
                                [model]: { ...custom, [key]: e.target.valueAsNumber },
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                  ) : (
                    <small>
                      {mac && model === "codex-auto-review"
                        ? "Set rates to include automatic reviews in estimates."
                        : base
                          ? weightLabels.map(([key, label]) => label + " " + base[key]).join(" · ")
                          : "No default rate"}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}
      {(weightsChanged || unitChanged || ratesChanged) && (
        <small className="warn">
          Saving these changes resets calibration for all periods on this subscription.
        </small>
      )}
      <div className="row">
        <button type="submit" disabled={!canSave} className="primary">
          Save
        </button>
        {changed && <small>Unsaved changes</small>}
        {sharing && validPool && pool !== w.policy.pool && !mac && (
          <small>Saving shares BB totals for the current period with the Hub.</small>
        )}
        {!sharing && w.policy.pool && (
          <small>Saving stops sync for this subscription. The Hub keeps past totals.</small>
        )}
      </div>
    </form>
  );
}

export function Calibration({ w, act, busy }: Controls & { w: QuotaWindow }) {
  const [confirmed, setConfirmed] = useState(false);
  const mode = w.calibrating ? "finish" : "start";
  const disabled =
    !!(w.budget ?? w.policy.budget) || busy || !confirmed || w.stale || w.total === null || !w.end;
  return (
    <details className="box" open={w.calibrating || undefined}>
      <summary style={{ cursor: "pointer" }}>
        Manual calibration · {w.label}
        {w.calibrating && <span className="tag warn">In progress</span>}
      </summary>
      <div className="flow close" style={{ marginTop: 8 }}>
        <div className="row">
          <strong>Exclusive use</strong>
          <Info label="How to calibrate">
            Start calibration, use one model until the provider percentage changes, then refresh usage
            and finish. Cancel if anyone else used this subscription during the measurement.
          </Info>
        </div>
        {(w.budget ?? w.policy.budget) && (
          <small className="warn">Clear this period’s budget before calibrating.</small>
        )}
        {w.calibrating && (
          <small>Refresh usage before finishing. Cancel if anyone else used the subscription.</small>
        )}
        <label className="row">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          {w.calibrating
            ? "I used one model with no other users active"
            : "I’ll use one model with no other users active"}
        </label>
        <div className="row">
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setConfirmed(false);
              void act({ type: "calibrate", id: w.id, mode });
            }}
          >
            {w.calibrating ? "Finish calibration" : "Start calibration"}
          </button>
          {w.calibrating && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act({ type: "calibrate", id: w.id, mode: "cancel" })}
            >
              Cancel calibration
            </button>
          )}
          {(w.stale || w.total === null || !w.end) && (
            <small>Refresh usage to check the current limit and reset time.</small>
          )}
        </div>
      </div>
    </details>
  );
}
