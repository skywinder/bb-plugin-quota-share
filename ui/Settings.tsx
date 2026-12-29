import { useEffect, useRef, useState, type ReactNode } from "react";
import { defaultPool, inviteLink, invitation, code } from "../invite.js";
import {
  waitingForUsage,
  type Dashboard,
  type Offer,
  type UploadIssue,
  type InviteTarget,
  type IssuedInvite,
  type Person,
  type Policy,
  type QuotaWindow,
} from "../types.js";
import type { Act } from "./Usage.js";
import { ColorDot, Glyph, grouped, providerName } from "./Compact.js";
import { person, recordedActivityShares } from "../distribution.js";
import { dateTime, percent, portionPercent } from "./format.js";

type Controls = { act: Act; busy: boolean; offer?: Offer };
type Hub = NonNullable<Dashboard["hub"]>;
type IssueInvite = (target: InviteTarget) => Promise<IssuedInvite>;
const seat = (target: InviteTarget) => target.member + " · " + target.device;
const disclosure = (desktop: boolean, extended = true) =>
  "Others will see " +
  (desktop ? "combined BB and other Codex" : "BB") +
  " tokens by model, your share of the plan and reset times, including this period. " +
  (extended
    ? "This Hub receives the weighted estimate, compatibility ID, meter and reading time. Members can see why an upload is empty. "
    : "Enable weighted estimates separately for shared percentages. ") +
  "Messages and thread titles stay here.";

// The simple editor has no fields for these saved rules. They still apply, so
// name them and offer one explicit way back instead of changing them silently.
export function customRules(p: Policy, calibrated = false) {
  return [
    (p.budget || Object.keys(p.budgets ?? {}).length > 0) && "token budget",
    (p.weights || Object.keys(p.modelWeights ?? {}).length > 0 || p.unit === "weighted") && "model weights",
    calibrated && "manual calibration",
    p.device !== 100 && "device share " + percent(p.device),
    p.action === "reject" && "rejects messages at the quota",
    p.automatic === false || p.autoPause === "never"
      ? "never pauses on estimates"
      : p.autoPause === "always" && "pauses on rough estimates",
    (p.warnAt ?? 80) !== 80 && "warns at " + p.warnAt + "%",
    (p.stopActive === false || !!p.stopGrace) && "active turns may finish",
    p.allowCompact === false && "holds /compact",
  ].filter((x): x is string => !!x);
}

const pausing = (p: Policy) => p.enabled && p.action !== "notify";
export function simplePolicy(p: Policy): Policy {
  return {
    pool: p.pool,
    personal: p.personal,
    device: 100,
    enabled: pausing(p),
    budget: null,
    unit: "tokens",
    action: "wait",
    automatic: true,
    autoPause: "observed",
    ...(p.includeDesktop && { includeDesktop: true }),
    ...(p.shareDesktop && { shareDesktop: true }),
  };
}

const validQuota = (s: string, min: number) =>
  s.trim() !== "" && +s >= min && +s <= 100 && Math.abs(+s * 100 - Math.round(+s * 100)) < 1e-8;

const validPool = (s: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s);

function SubscriptionForm({
  windows,
  name,
  data,
  taken,
  offer,
  act,
  busy,
}: Controls & {
  windows: QuotaWindow[];
  name: string;
  data: Dashboard;
  taken: Set<string>;
}) {
  const w = windows[0];
  const { policy } = w;
  const { hub } = data;
  const wasShared = !!policy.pool && (!policy.includeDesktop || !!policy.shareDesktop);
  const savedPool = policy.pool || defaultPool(w.provider, hub?.pools, w.subscription);
  const [sharing, setSharing] = useState(wasShared);
  const [selected, setPool] = useState<string>();
  const choices = hub?.roster
    ?.filter((r) => !r.provider || r.provider === w.provider)
    .map((r) => r.pool)
    .filter((p) => p === policy.pool || !taken.has(p));
  const ambiguous =
    !policy.pool && (choices?.length ?? 0) > 1 && !hub?.pools?.[w.provider] && !hub?.pools?.[w.subscription];
  const published = hub?.roster?.find((r) => r.pool === policy.pool);
  const incoming = hub?.roster?.some(
    (r) => r.publisher && r.publisher !== hub.member && choices?.includes(r.pool),
  );
  const pool = selected ?? (ambiguous || (!wasShared && incoming) ? "" : savedPool);
  const localEmail = data.emails?.[w.subscription];
  const [mine, setMine] = useState(String(policy.personal));
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [paused, setPaused] = useState(pausing(policy));
  const [desktop, setDesktop] = useState(!!policy.includeDesktop);
  const [calibrated, setCalibrated] = useState(!!policy.shareCalibrated);
  const [simple, setSimple] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [rough, setRough] = useState(false);

  // The Hub decides shared quotas. Without its permission they are read-only.
  const plan = sharing ? hub?.quotas?.find((q) => q.pool === pool) : undefined;
  const members = Object.keys(plan?.caps ?? {}).sort(
    (a, b) => Number(b === hub?.member) - Number(a === hub?.member),
  );
  const quota = (m: string) => edits[m] ?? String(plan!.caps[m]);
  // The Hub allows a member without a share. Keep an existing zero valid.
  const least = (m: string) => (m === hub?.member && plan!.caps[m] >= 1 ? 1 : 0);
  const sum = members.reduce((n, m) => n + +quota(m), 0);
  const capsChanged = members.some((m) => +quota(m) !== plan!.caps[m]);
  const shared = windows.filter((x) => x.shared);
  const waiting =
    wasShared && windows.filter((x) => !x.shared && x.end !== null && !waitingForUsage(x)).length > 0;
  const idle = wasShared && !windows.some((x) => x.end !== null && !waitingForUsage(x));
  const clash = sharing && pool !== policy.pool && taken.has(pool);
  // Pool names stay out of the way until the Hub can’t match one on its own.
  const unmatched = !!choices && !choices.includes(pool);
  const askPool =
    sharing &&
    (ambiguous ||
      (!wasShared && incoming) ||
      unmatched ||
      (!!choices && !choices.includes(savedPool)) ||
      clash ||
      pool !== savedPool ||
      (waiting && !shared.length && !!hub?.lastSync));

  const pauseChanged = paused !== pausing(policy);
  const linkOnly = sharing && hub?.catalogV1 && !choices?.length && !wasShared;
  const localChanged =
    simple ||
    rough ||
    pauseChanged ||
    calibrated !== !!policy.shareCalibrated ||
    desktop !== !!policy.includeDesktop ||
    (!wasShared && +mine !== policy.personal);
  const changed =
    localChanged ||
    sharing !== wasShared ||
    (sharing ? capsChanged || pool !== savedPool : +mine !== policy.personal);
  const valid =
    (linkOnly || !clash) &&
    (sharing && !linkOnly
      ? !unmatched &&
        validPool(pool) &&
        members.every((m) => validQuota(quota(m), least(m))) &&
        sum <= 100 + 1e-9
      : validQuota(mine, 1));
  const rules = customRules(
    policy,
    windows.some((x) => x.source === "calibrated"),
  );
  const caps = [...new Set(shared.map((x) => x.cap))];
  const earlier = shared.filter((x) =>
    x.members.some((m) => plan && m.member in plan.caps && plan.caps[m.member] !== m.cap),
  );
  const unsure =
    paused &&
    !rough &&
    !simple &&
    (policy.autoPause ?? "observed") === "observed" &&
    policy.automatic !== false &&
    windows.some((x) => x.source === "automatic" && x.estimate?.reliable === false);
  const visible = !data.display?.hidden.includes(w.subscription);

  function reset() {
    setSharing(wasShared);
    setPool(undefined);
    setMine(String(policy.personal));
    setEdits({});
    setPaused(pausing(policy));
    setDesktop(!!policy.includeDesktop);
    setCalibrated(!!policy.shareCalibrated);
    setSimple(false);
    setRough(false);
  }
  const field = (
    id: string,
    label: string,
    value: string,
    min: number,
    set: (v: string) => void,
    color: string | number,
  ) => (
    <label key={id} className="qs-allocation">
      <ColorDot color={color} />
      {label}
      <span className="qs-percent">
        <input
          type="number"
          step="any"
          min={min}
          max="100"
          required
          value={value}
          onChange={(e) => set(e.currentTarget.value)}
        />
        %
      </span>
    </label>
  );
  return (
    <form
      className="qs-set"
      data-dirty={changed}
      aria-label={name}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !changed || !valid) return;
        const share = sharing && !!hub && !linkOnly;
        void act({
          type: "save",
          subscription: w.subscription,
          policy: {
            ...(simple ? simplePolicy(policy) : policy),
            ...(pauseChanged && {
              enabled: paused,
              ...(policy.action === "notify" && { action: "wait" as const }),
            }),
            ...(rough && { autoPause: "always" as const }),
            // Without a connection the Hub's number for me applies locally.
            personal: !share
              ? +mine
              : plan && hub && !wasShared
                ? Math.max(1, +quota(hub.member))
                : policy.personal,
            pool: share ? pool : "",
            ...(w.provider === "codex" && {
              includeDesktop: desktop,
              shareDesktop: desktop && share,
              ...(wasShared && desktop && share && { shareCalibrated: calibrated }),
            }),
          },
          ...(simple && { simple }),
          ...(share &&
            plan &&
            capsChanged && {
              caps: Object.fromEntries(members.map((m) => [m, +quota(m)])),
            }),
        });
      }}
    >
      <div className="qs-identity">
        <strong className="qs-set-name">{name}</strong>
        {rules.length > 0 && !simple && (
          <button
            type="button"
            className="link"
            aria-label={"Rules · " + name}
            title={rules.join(", ")}
            aria-expanded={showRules}
            onClick={() => setShowRules(!showRules)}
          >
            Rules
            <Glyph icon={showRules ? "up" : "down"} />
          </button>
        )}
        {localEmail && <small>{localEmail}</small>}
      </div>
      <div className="qs-quotas">
        {!sharing ? (
          field("local", "My quota", mine, 1, setMine, "aq-me")
        ) : plan ? (
          members.map((m) =>
            field(
              "hub:" + m,
              m === hub?.member ? "My quota" : person(hub, m).name,
              quota(m),
              least(m),
              (value) => setEdits((prev) => ({ ...prev, [m]: value })),
              m === hub?.member ? "aq-me" : person(hub, m).color,
            ),
          )
        ) : (
          <span>
            My quota{" "}
            {caps.length > 0 && (
              <strong>
                {caps.length === 1
                  ? percent(caps[0])
                  : shared.map((x) => x.label + " " + percent(x.cap)).join(", ")}{" "}
              </strong>
            )}
            <small>
              {caps.length
                ? "set on Hub"
                : "comes from the Hub · " + percent(policy.personal) + " until it syncs"}
            </small>
          </span>
        )}
      </div>
      <div className="qs-toggles">
        <label className="row" title={hub ? "Share " + name : "Connect with an invite link first"}>
          <input
            type="checkbox"
            checked={sharing}
            disabled={!hub && !sharing}
            onChange={(e) => setSharing(e.currentTarget.checked)}
          />
          <span className="qs-inline-label">Share</span>
        </label>
        <label className="row">
          <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.currentTarget.checked)} />
          <span>
            {policy.action === "reject" && !simple ? "Reject" : "Pause"}
            <span className="qs-inline-label"> at quota</span>
          </span>
        </label>
        <label className="row">
          <input
            type="checkbox"
            role="switch"
            title={"Show " + name + " in Usage"}
            aria-label={"Show " + name}
            checked={visible}
            disabled={busy}
            onChange={(e) =>
              void act({
                type: "visibility",
                subscription: w.subscription,
                visible: e.currentTarget.checked,
              })
            }
          />
          <span className="qs-inline-label">Show</span>
        </label>
      </div>
      <div className="qs-set-notes">
        {w.provider === "codex" && (
          <label className="row" title={policy.pool ? "Stop sharing to change" : "App, terminal and VS Code"}>
            <input
              type="checkbox"
              checked={desktop}
              disabled={!!policy.pool || !w.account}
              onChange={(e) => setDesktop(e.currentTarget.checked)}
            />
            Count Codex outside BB on this Mac
          </label>
        )}
        {unsure && (
          <span className="row">
            <small>
              The estimate is still rough, so BB won’t {policy.action === "reject" ? "reject" : "pause"} yet
            </small>
            <button type="button" className="link" onClick={() => setRough(true)}>
              {policy.action === "reject" ? "Reject anyway" : "Pause anyway"}
            </button>
          </span>
        )}
        {wasShared && sharing && published?.publisher && published.publisher !== hub?.member && (
          <small>Shared by {accountName(hub!, pool)}</small>
        )}
        {wasShared && sharing && localEmail && hub?.catalogV1 && published?.publisher === hub.member && (
          <label className="row">
            <input
              type="checkbox"
              checked={published.email === localEmail}
              disabled={busy}
              onChange={(e) =>
                void act({
                  type: "email",
                  subscription: w.subscription,
                  email: e.currentTarget.checked ? localEmail : null,
                })
              }
            />
            Show my email to members of this subscription
          </label>
        )}
        {sharing && !askPool && !published?.publisher && pool !== w.provider && <small>Pool · {pool}</small>}
        {!published?.pendingFor && (waiting || idle) && (
          <small className="warn">
            {idle
              ? "Waiting for a reset time. Refresh provider usage in BB after a turn."
              : "Some periods haven’t synced with the Hub"}
          </small>
        )}
        {askPool && !published?.pendingFor && (!hub?.catalogV1 || !!choices?.length) && (
          <label className="row">
            {hub?.catalogV1 ? "Shared account" : "Hub pool"}
            {choices?.length ? (
              <select
                className="qs-pool"
                value={unmatched ? "" : pool}
                onChange={(e) => {
                  setPool(e.currentTarget.value);
                  setEdits({});
                }}
              >
                <option value="" disabled>
                  Choose a pool
                </option>
                {choices.map((p) => (
                  <option key={p} value={p}>
                    {hub ? accountName(hub, p) : p}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="qs-pool"
                value={pool}
                maxLength={64}
                onChange={(e) => {
                  setPool(e.currentTarget.value.trim());
                  setEdits({});
                }}
              />
            )}
            <small className={clash ? "warn" : ""}>
              {clash
                ? "Another subscription already uses this pool"
                : choices?.length
                  ? "Select the pool named by the sender"
                  : "Ask the Hub owner for its name"}
            </small>
          </label>
        )}
        {!capsChanged &&
          earlier.map((x) => (
            <small key={x.id}>
              {x.label} until {dateTime(x.end)} ·{" "}
              {x.members
                .map(
                  (m) =>
                    (m.member === hub?.member ? (hub.selfName ?? "Me") : person(hub, m.member).name) +
                    " " +
                    percent(m.cap),
                )
                .join(", ")}
            </small>
          ))}
        {windows
          .filter((x) => x.calibrating)
          .map((x) => (
            <span className="row" key={x.id}>
              <small className="warn">Manual calibration in progress · {x.label}</small>
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => void act({ type: "calibrate", id: x.id, mode: "cancel" })}
              >
                Cancel it
              </button>
            </span>
          ))}
        {rules.length > 0 && (showRules || simple) && (
          <span className="row">
            <small>
              {simple && "Saving clears · "}
              {rules.join(", ")}
            </small>
            {!simple && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setSimple(true);
                  setRough(false);
                }}
              >
                Use simple quota
              </button>
            )}
          </span>
        )}
        {sharing && wasShared && desktop && hub?.reportsEnabled && hub.weightedV1 && (
          <label
            className="row"
            title="Send calibrated estimates, including verified token and percentage subtotals by model during gaps. Step logs stay on this Mac."
          >
            <input
              type="checkbox"
              disabled={busy}
              checked={calibrated}
              onChange={(e) => setCalibrated(e.currentTarget.checked)}
            />
            Share calibrated percentage
            <small>Includes verified totals by model during gaps.</small>
          </label>
        )}
        {sharing && !wasShared && <small>{disclosure(desktop, !!hub?.reportsEnabled)}</small>}
        {!sharing && !!policy.pool && <small>Sync stops. Totals already sent stay on the Hub.</small>}
        {sharing &&
          hub?.catalogV1 &&
          !!hub.contacts?.length &&
          offer &&
          (!wasShared || published?.pendingFor) && (
            <OfferLink
              key={JSON.stringify([hub.url, w.subscription, w.policy.pool, localEmail])}
              hub={hub}
              offer={offer}
              w={w}
              email={localEmail}
              pending={published?.pendingFor}
              disabled={busy || desktop !== !!policy.includeDesktop}
              direct={!choices?.length || !!published?.pendingFor}
            />
          )}
        {changed && (!linkOnly || localChanged) && (
          <div className="row">
            <button type="submit" className="primary" disabled={busy || !valid}>
              {linkOnly ? "Save locally" : sharing && !wasShared ? "Save and share" : "Save"}
            </button>
            <button type="button" disabled={busy} onClick={reset}>
              Cancel
            </button>
            {members.length > 1 && sum > 100 + 1e-9 && (
              <small role="alert" className="warn">
                Quotas add up to {Number(sum.toFixed(2))}%
              </small>
            )}
          </div>
        )}
      </div>
    </form>
  );
}

// Only pools this person has a quota in. Others would never match on the Hub.
// Two pools of one provider can't be told apart on the other side, so those
// and pools the Hub hasn't confirmed are listed as missing instead of guessed.
export function poolsFor(data: Dashboard, member: string) {
  const found = new Map<string, Map<string, boolean>>();
  for (const w of data.windows) {
    const { pool } = w.policy;
    if (!pool) continue;
    const plan = data.hub?.quotas?.find((q) => q.pool === pool);
    const roster = data.hub?.roster?.find((r) => r.pool === pool);
    if (
      (plan && !Object.hasOwn(plan.caps, member)) ||
      (roster && !roster.members.some((m) => m.member === member))
    )
      continue;
    const pools = found.get(w.provider) ?? new Map<string, boolean>();
    pools.set(pool, pools.get(pool) || !!plan || !!roster || w.members.some((m) => m.member === member));
    found.set(w.provider, pools);
  }
  const pools: Record<string, string> = {};
  const missing: string[] = [];
  for (const [provider, options] of found) {
    const [[pool, confirmed]] = options;
    if (options.size === 1 && confirmed) pools[provider] = pool;
    else missing.push(provider);
  }
  return { pools, missing };
}

export const inviteMessage = (link: string) =>
  "In BB open Quota Share → Settings → Join a Hub. Paste this entire message and choose Connect and share. " +
  "Private invitation · single use · expires in 15 minutes.\n\n" +
  link;

function InviteLink({
  link,
  member,
  includes,
  missing,
  until,
  close,
}: {
  link: string;
  member: string;
  includes: string[];
  missing: string[];
  until: number;
  close: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"" | "copied" | "code" | "manual" | "failed">("");
  const message = inviteMessage(link);
  const oneTime = new URLSearchParams(new URL(link).hash.slice(1)).get("invite")!;
  const [manual, setManual] = useState("");
  useEffect(() => {
    if (manual) {
      input.current?.focus();
      input.current?.select();
    }
  }, [manual]);
  async function copy(onlyCode = false) {
    if (Date.now() >= until) return close();
    try {
      await navigator.clipboard.writeText(onlyCode ? oneTime : message);
      setState(onlyCode ? "code" : "copied");
    } catch {
      setManual(onlyCode ? oneTime : link);
      setState("manual");
    }
  }
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <div className="flow close">
      <strong>
        Invite {member} · {new URL(link).host}
      </strong>
      <small>
        Send the full invite privately. Your friend pastes it into Quota Share → Settings → Join a Hub.
      </small>
      <input
        type={state === "manual" ? "text" : "password"}
        ref={input}
        aria-label="Invite link"
        readOnly
        autoComplete="off"
        spellCheck={false}
        value={state === "manual" ? manual : link}
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="row">
        {canShare && (
          <button
            type="button"
            className="primary"
            onClick={() =>
              void navigator.share({ text: message }).catch((e) => {
                // Dismissing the system sheet is not an error.
                if (e?.name !== "AbortError") setState("failed");
              })
            }
          >
            Send…
          </button>
        )}
        <button type="button" className={canShare ? "" : "primary"} onClick={() => void copy()}>
          {state === "copied" ? "Copied" : "Copy invite"}
        </button>
        <button type="button" onClick={() => void copy(true)}>
          {state === "code" ? "Code copied" : "Copy code"}
        </button>
        <button type="button" onClick={close}>
          Done
        </button>
        <small role="status">
          {state === "manual"
            ? "Copy the selected text"
            : state === "failed"
              ? "Sending isn’t available here. Use Copy invite."
              : "Single use · expires " + dateTime(until)}
        </small>
      </div>
      <small>Code only? Send the Hub address too · {new URL(link).origin}</small>
      <small>
        {includes.length ? "Offers sharing for " + includes.map(providerName).join(", ") : "Connects only"}
        {missing.length > 0 && " · Not in the link " + missing.map(providerName).join(", ")}
      </small>
    </div>
  );
}

function Invitation({
  target,
  name,
  label,
  children,
  data,
  issue,
  busy,
}: {
  target: InviteTarget;
  name: string;
  label: ReactNode;
  children?: ReactNode;
  data: Dashboard;
  issue: IssueInvite;
  busy: boolean;
}) {
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [issued, setIssued] = useState<IssuedInvite>();
  // Keep the expiry until the roster refreshes. A cleared expiry means the link was used.
  const [local, setLocal] = useState<{ target: InviteTarget; until: number }>();
  const until = local?.target === target ? local.until : target.pendingUntil;
  useEffect(() => {
    if (!issued) return;
    if (issued.expiresAt !== until) {
      setIssued(undefined);
      return;
    }
    const timer = setTimeout(() => setIssued(undefined), Math.max(0, issued.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [issued, until]);
  const pending = !!until && until > Date.now();

  async function create() {
    if (busy || working) return;
    setFailed(false);
    if ((target.paired || pending) && !confirm) return setConfirm(true);
    setWorking(true);
    setConfirm(false);
    try {
      const value = await issue({ ...target, pendingUntil: pending ? until : null });
      if (value.expiresAt <= Date.now()) throw Error();
      setLocal({ target, until: value.expiresAt });
      setIssued(value);
    } catch {
      setFailed(true);
    } finally {
      setWorking(false);
    }
  }
  if (issued && issued.expiresAt === until) {
    const { pools, missing } = poolsFor(data, target.member);
    return (
      <InviteLink
        link={inviteLink(data.hub!.url, issued.code, pools)}
        includes={Object.keys(pools)}
        missing={missing}
        member={name}
        until={issued.expiresAt}
        close={() => setIssued(undefined)}
      />
    );
  }
  return (
    <div className="line qs-person">
      <span>
        {label}
        {pending ? <small> · Invite pending</small> : !target.paired && <small> · Not connected</small>}
      </span>
      <div className="row">
        {confirm && (
          <small>
            {target.paired
              ? "Only for reconnecting. The current device stays until the link is used."
              : "This replaces the active link."}
          </small>
        )}
        {failed && (
          <small className="warn" role="alert">
            Invite unavailable. Refresh and try again.
          </small>
        )}
        <button
          type="button"
          className={target.paired ? "" : "primary"}
          title={seat(target)}
          disabled={busy || working}
          onClick={create}
        >
          {working ? "Creating…" : confirm ? "Create new link" : target.paired ? "Reinvite" : "Invite"}
        </button>
        {confirm && (
          <button type="button" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        )}
        {!confirm && children}
      </div>
    </div>
  );
}

// One person with everything that can be done about them here. A name is a
// private label. Inviting and removing need the Hub's permission.
function PersonRow({
  person: p,
  data,
  hub,
  act,
  busy,
  issueInvite,
}: Controls & {
  person: Person;
  data: Dashboard;
  hub: Hub;
  issueInvite?: IssueInvite;
}) {
  const [mode, setMode] = useState<"" | "name" | "remove">("");
  const [name, setName] = useState(p.name);
  const targets = issueInvite ? (hub.inviteTargets ?? []).filter((t) => t.member === p.member) : [];
  const plans = hub.roster?.filter((r) => r.members.some((m) => m.member === p.member)) ?? [];
  const reported = Math.max(
    0,
    ...[...data.windows, ...(hub.remote ?? [])]
      .filter((w) => w.end && w.end > data.now)
      .flatMap((w) => w.members.filter((m) => m.member === p.member).map((m) => m.lastSeen ?? 0)),
  );
  const seen = Math.max(0, ...plans.map((r) => r.members.find((m) => m.member === p.member)?.lastSeen ?? 0));
  const issue = plans
    .flatMap((r) => r.members)
    .find((m) => m.member === p.member && m.lastSeen === seen)?.issue;
  const online = seen > 0 && fresh(data.now, seen) && current(data, hub);
  const self = p.member === hub.member;
  const label = self ? (
    <>
      <i aria-hidden="true" className="qs-dot aq-me" />
      <strong>{p.name}</strong>
      {p.name !== "Me" && <small className="qs-self">Me</small>}
    </>
  ) : (
    <>
      <ColorDot color={p.color} />
      <strong>{p.name}</strong>{" "}
      <small className={online ? "good" : ""}>
        {online
          ? "Online"
          : seen
            ? (current(data, hub) ? "Offline · Last seen " : "Last seen ") + dateTime(seen)
            : !plans.length
              ? "Presence unavailable"
              : targets.length
                ? ""
                : "Not paired"}
      </small>
      <small>
        {reported ? " · Usage " + dateTime(reported) : seen || !plans.length ? " · No usage received" : ""}
      </small>
      {online && (issue || !reported) && (
        <small className="warn"> · {issue ? explanations[issue] : "Check Share on their device"}</small>
      )}
    </>
  );
  if (mode === "name")
    return (
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          setMode("");
          if (name.trim() !== p.name) void act({ type: "rename", member: p.member, name: name.trim() });
        }}
      >
        <input
          className="qs-name"
          aria-label={"Name for " + p.name}
          autoFocus
          maxLength={40}
          placeholder="Original name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <button type="submit" className="primary" disabled={busy}>
          Save
        </button>
        <button type="button" onClick={() => setMode("")}>
          Cancel
        </button>
        <small>Only you see this name</small>
      </form>
    );
  if (mode === "remove")
    return (
      <div className="line">
        <span>
          {label} <small>loses access now. Past usage stays and the quota becomes free.</small>
        </span>
        <span className="row">
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => {
              setMode("");
              void act({ type: "removePerson", member: p.member });
            }}
          >
            Remove {p.name}
          </button>
          <button type="button" onClick={() => setMode("")}>
            Cancel
          </button>
        </span>
      </div>
    );
  const actions = (
    <>
      <button
        type="button"
        className="link"
        aria-label={"Rename " + p.name}
        disabled={busy}
        onClick={() => {
          setName(p.name);
          setMode("name");
        }}
      >
        Rename
      </button>
      {!self && hub.admin && hub.quotas?.some((q) => Object.hasOwn(q.caps, p.member)) && (
        <button
          type="button"
          className="link danger"
          aria-label={"Remove " + p.name}
          disabled={busy}
          onClick={() => setMode("remove")}
        >
          Remove
        </button>
      )}
    </>
  );
  if (!targets.length)
    return (
      <div className="line qs-person">
        <span>{label}</span>
        <div className="row">{actions}</div>
      </div>
    );
  return targets.map((target, i) => (
    <Invitation
      key={JSON.stringify([hub.url, seat(target), target.paired])}
      target={target}
      name={p.name}
      label={
        <>
          {label}
          {targets.length > 1 && " · " + target.device}
        </>
      }
      data={data}
      issue={issueInvite!}
      busy={busy}
    >
      {i === 0 && actions}
    </Invitation>
  ));
}

// A new share comes from the free part of each plan, then from my own quota.
// Nobody else's quota changes.
export function quotaAfter(caps: Record<string, number>, me: string, cap: number) {
  const free = 100 - Object.values(caps).reduce((n, x) => n + x, 0);
  return Math.round((caps[me] - Math.max(0, cap - free)) * 100) / 100;
}

function AddPerson({ data, hub, act, busy }: Controls & { data: Dashboard; hub: Hub }) {
  const plans = (hub.quotas ?? []).filter((q) => Object.hasOwn(q.caps, hub.member));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cap, setCap] = useState("10");
  const [skipped, setSkipped] = useState<string[]>([]);
  if (!hub.admin || !plans.length) return null;
  if (!open)
    return (
      <button className="link" type="button" disabled={busy} onClick={() => setOpen(true)}>
        <Glyph icon="plus" />
        Add person
      </button>
    );
  const rows = plans.map((q) => {
    const w = data.windows.find((x) => x.policy.pool === q.pool);
    const left = quotaAfter(q.caps, hub.member, +cap || 0);
    const on = !skipped.includes(q.pool);
    return {
      pool: q.pool,
      name: w ? providerName(w.provider) : q.pool,
      before: q.caps[hub.member],
      left,
      on,
      fits: left === q.caps[hub.member] || left >= 1,
    };
  });
  const chosen = rows.filter((r) => r.on);
  const valid = !!name.trim() && validQuota(cap, 1) && chosen.length > 0 && chosen.every((r) => r.fits);
  return (
    <form
      className="flow close divide"
      aria-label="Add person"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !valid) return;
        void act({
          type: "addPerson",
          name: name.trim(),
          cap: +cap,
          pools: chosen.map((r) => r.pool),
        });
      }}
    >
      <div className="row">
        <label className="row">
          Name
          <input
            className="qs-name"
            autoFocus
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <label className="row">
          Quota
          <span className="qs-percent">
            <input
              type="number"
              step="any"
              min="1"
              max="100"
              required
              value={cap}
              onChange={(e) => setCap(e.currentTarget.value)}
            />
            %
          </span>
        </label>
      </div>
      {rows.map((r) => (
        <label className="row" key={r.pool}>
          <input
            type="checkbox"
            checked={r.on}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              setSkipped((prev) => (on ? prev.filter((x) => x !== r.pool) : [...prev, r.pool]));
            }}
          />
          {r.name}
          {r.on && validQuota(cap, 1) && (
            <small className={r.fits ? "" : "warn"}>
              {!r.fits
                ? "· not enough left"
                : r.left === r.before
                  ? "· from the free share"
                  : "· my quota " + percent(r.before) + " → " + percent(r.left)}
            </small>
          )}
        </label>
      ))}
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !valid}>
          Add
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <small>Then send them an invite. The Hub shows this name to everyone.</small>
      </div>
    </form>
  );
}

// One unshared subscription per provider can be matched without guessing.
export function shareable(data: Dashboard, pools: Record<string, string>) {
  const found = new Map<string, Map<string, QuotaWindow>>();
  for (const w of data.windows)
    if (!w.inactive && Object.hasOwn(pools, w.provider)) {
      const subs = found.get(w.provider) ?? new Map<string, QuotaWindow>();
      subs.set(w.subscription, w);
      found.set(w.provider, subs);
    }
  return [...found.values()]
    .filter((subs) => subs.size === 1)
    .map((subs) => [...subs.values()][0])
    .filter((w) => !w.policy.pool && !data.windows.some((x) => x.policy.pool === pools[w.provider]));
}

const explanations: Record<UploadIssue, string> = {
  "share-off": "Share is off. Enable it under Quotas, then save.",
  "no-windows": "No provider periods found. Connect a provider in BB and refresh.",
  "no-reset": "Waiting for a reset time. Refresh provider usage in BB.",
  idle: "Waiting for the first request.",
  consent: "Confirm sharing of Codex outside BB under Quotas.",
  changed: "Settings changed. Check Hub again.",
  unspecified: "Empty upload. Check Share on their device or update the plugin for diagnostics.",
};
export function Join({ act, busy }: Controls & { data: Dashboard }) {
  const [text, setText] = useState("");
  const [automatic, setAutomatic] = useState(true);
  const [address, setAddress] = useState("");
  const bare = code.test(text.trim());
  const link = invitation(text, address);
  return (
    <form
      className="flow close"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !link) return;
        // Keep the text. A failed check leaves the one-time link unused.
        void act({
          type: "join",
          ...link,
          autoShare: automatic,
        });
      }}
    >
      <label>
        Invite link or code
        <input
          type="password"
          placeholder="Paste the whole message, link or code"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
        />
      </label>
      {bare && (
        <label>
          Hub address
          <input
            type="url"
            value={address}
            placeholder="https://…"
            onChange={(e) => setAddress(e.currentTarget.value)}
          />
        </label>
      )}
      {!text.trim() && (
        <small>
          Ask the owner to choose Invite under Friends. Paste the private link here within 15 minutes. BB
          saves the device key automatically.
        </small>
      )}
      {text.trim() && !link && (
        <small role="status" className="warn">
          {bare
            ? "Enter the HTTPS address from the sender."
            : "Paste a complete invitation or a 43-character one-time code."}
        </small>
      )}
      {link && (
        <>
          <strong>{link.url}</strong>
          <label className="row">
            <input
              type="checkbox"
              checked={automatic}
              onChange={(e) => setAutomatic(e.currentTarget.checked)}
            />
            Share matching BB subscriptions
          </label>
          <small>
            {automatic
              ? "Only matching accounts in this invite. Shares current tokens by model, plan estimates and sync status. Messages and titles stay here."
              : "View only. No usage sent."}
          </small>
          <div>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? "Connecting…" : automatic ? "Connect and share" : "Connect in view-only mode"}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

function Connected({
  data,
  hub,
  act,
  busy,
  issueInvite,
}: Controls & {
  data: Dashboard;
  hub: Hub;
  issueInvite?: IssueInvite;
}) {
  const people = hub.people ?? [];
  return (
    <>
      <div className="line">
        <h2>
          <Glyph icon="people" />
          Friends
        </h2>
        {/* Reset the editor only after the roster actually changes. */}
        <AddPerson key={people.map((p) => p.member).join()} data={data} hub={hub} act={act} busy={busy} />
      </div>
      <PersonRow
        data={data}
        person={{ member: hub.member, name: hub.selfName ?? "Me", color: 0 }}
        hub={hub}
        act={act}
        busy={busy}
      />
      {!people.length && <small>No other members in your pools yet.</small>}
      {people.map((p) => (
        <PersonRow
          key={JSON.stringify([hub.url, p.member])}
          person={p}
          data={data}
          hub={hub}
          act={act}
          busy={busy}
          issueInvite={issueInvite}
        />
      ))}
    </>
  );
}

function Disconnect({ hub, act, busy }: Controls & { hub: Hub }) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? (
    <span className="row">
      <small>
        {hub.withdrawing
          ? "Forgetting locally can leave subscriptions and email visible on the Hub."
          : "Sharing stops. The Hub keeps past totals."}
      </small>
      {hub.withdrawing && (
        <button
          type="button"
          className="danger"
          disabled={busy}
          onClick={() => void act({ type: "disconnect", forgetLocally: true })}
        >
          Forget locally
        </button>
      )}
      <button
        type="button"
        className="danger"
        disabled={busy}
        onClick={() => {
          setConfirm(false);
          void act({ type: "disconnect" });
        }}
      >
        Disconnect
      </button>
      <button type="button" onClick={() => setConfirm(false)}>
        Cancel
      </button>
    </span>
  ) : (
    <button type="button" className="link danger" disabled={busy} onClick={() => setConfirm(true)}>
      Disconnect
    </button>
  );
}

export function Settings({
  data,
  act,
  busy,
  issueInvite,
  offer,
}: Controls & { data: Dashboard; issueInvite?: IssueInvite }) {
  const { hub } = data;
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{
    url: string;
    member: string;
    subscription: string;
    expiresAt: number;
  }>();
  const issue: Offer | undefined =
    offer && hub
      ? async (input) => {
          const result = await offer(input);
          setCreated({
            member: input.member,
            subscription: input.subscription,
            url: hub.url + "/#subscription=" + result.code,
            expiresAt: result.expiresAt,
          });
          return result;
        }
      : undefined;
  const taken = new Set(data.windows.map((w) => w.policy.pool).filter(Boolean));
  return (
    <>
      {hub &&
        created &&
        created.expiresAt > data.now &&
        data.windows.some(
          (w) =>
            w.subscription === created.subscription &&
            hub.roster?.some((r) => r.pool === w.policy.pool && r.pendingFor === created.member),
        ) && (
          <section className="box flow close" aria-label="Subscription invitation">
            <strong>
              Send privately to {person(hub, created.member).name} · expires {dateTime(created.expiresAt)}
            </strong>
            <div className="row">
              <input
                className="qs-pool"
                aria-label="Private subscription link"
                readOnly
                value={created.url}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                type="button"
                onClick={async (e) => {
                  const button = e.currentTarget;
                  try {
                    await navigator.clipboard.writeText(created.url);
                    button.textContent = "Copied";
                  } catch {
                    (button.previousElementSibling as HTMLInputElement)?.select();
                  }
                }}
              >
                Copy link
              </button>
              <button type="button" onClick={() => setCreated(undefined)}>
                Hide
              </button>
            </div>
            <small>Quota Share → Settings → Add subscription</small>
          </section>
        )}
      {(data.windows.length > 0 || hub?.catalogV1) && (
        <section className="box qs-plans" aria-label="Quotas">
          <div className="line qs-plans-title">
            <h2>
              <Glyph icon="quotas" />
              Quotas
            </h2>
            <div className="row">
              {data.windows.length > 0 && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={!!data.display?.sharedOnly}
                    disabled={busy}
                    onChange={(e) => void act({ type: "sharedOnly", enabled: e.currentTarget.checked })}
                  />
                  Show only shared in Usage
                </label>
              )}
              {hub?.catalogV1 && (
                <button
                  type="button"
                  className="link"
                  aria-expanded={adding}
                  onClick={() => setAdding(!adding)}
                >
                  <Glyph icon="plus" />
                  Add subscription
                </button>
              )}
            </div>
          </div>
          {hub?.catalogV1 && <SharedAccounts hub={hub} data={data} busy={busy} act={act} adding={adding} />}
          {data.windows.length > 0 && (
            <div className="qs-labels" aria-hidden="true">
              <span>Subscription</span>
              <span>Allocation</span>
              <div className="qs-toggles">
                <span>Share</span>
                <span>At quota</span>
                <span>Show</span>
              </div>
            </div>
          )}
          {grouped(data.windows).map((group) => {
            const windows = group.rows as QuotaWindow[];
            const { policy } = windows[0];
            return (
              <SubscriptionForm
                offer={issue}
                // A saved change resets the draft. A background refresh keeps it.
                key={JSON.stringify([group.id, policy, hub?.url, hub?.member])}
                windows={windows}
                name={[group.name, group.hint].filter(Boolean).join(" · ")}
                data={data}
                taken={taken}
                act={act}
                busy={busy}
              />
            );
          })}
        </section>
      )}
      <section className="box flow qs-friends" aria-label={hub ? "Friends" : "Join a Hub"}>
        {!hub && (
          <h2>
            <Glyph icon="hub" />
            Join a Hub
          </h2>
        )}
        {!hub && data.keyStored && (
          <small className="warn">
            Device key stored · No Hub connected. Paste a fresh invitation below to replace the saved key.
          </small>
        )}
        {hub ? (
          <Connected data={data} hub={hub} act={act} busy={busy} issueInvite={issueInvite} />
        ) : (
          <Join data={data} act={act} busy={busy} />
        )}
      </section>
    </>
  );
}

const fresh = (now: number, at: number | null) => !!at && at <= now + 5000 && now - at <= 120000;
const current = (data: Dashboard, hub: Hub) =>
  !data.error && !hub.error && hub.reachable !== false && fresh(data.now, hub.lastSync);

export function HubStatus({
  data,
  hub,
  busy,
  act,
  settings,
  openSettings,
}: Controls & {
  data: Dashboard;
  hub: Hub;
  settings: boolean;
  openSettings: () => void;
}) {
  const sharing = data.windows.filter((w) => w.policy.pool);
  const latest = hub.checkedAt ?? hub.lastSync;
  const stale = !fresh(data.now, latest) || !!data.error;
  const state = stale
    ? latest
      ? "Stale"
      : "Pending"
    : hub.reachable === false
      ? "Unavailable"
      : hub.error
        ? "Sync issue"
        : "Online";
  const probe = hub.probe;
  const sent = hub.receipt?.accepted;
  const candidates =
    settings && !hub.catalogV1 && !sharing.length
      ? shareable(data, {
          ...Object.fromEntries((hub.roster ?? []).map((r) => [r.pool, r.pool])),
          ...hub.pools,
        }).filter(
          (w) =>
            (hub.roster?.length === 1 || !!hub.pools?.[w.provider] || !!hub.pools?.[w.subscription]) &&
            hub.roster?.some((r) => r.pool === defaultPool(w.provider, hub.pools, w.subscription)),
        )
      : [];
  const key =
    data.keyStored === false || hub.keyStatus === "missing"
      ? "Key missing"
      : hub.keyStatus === "rejected"
        ? "Key rejected"
        : hub.keyStatus === "accepted" && !stale
          ? "Key accepted"
          : "Key unverified";
  return (
    <section className="flow close qs-hub" aria-label="Hub connection">
      <div className="line">
        <div className="row qs-endpoint">
          <strong>
            <Glyph icon="hub" />
            {settings ? hub.url : hub.url.replace(/^https:\/\//, "")}
          </strong>
          <b
            className={state === "Online" ? "good" : state === "Unavailable" ? "danger" : "warn"}
            role="status"
          >
            {state}
          </b>
          <small title="Syncs every 30s">Last sync {dateTime(hub.lastSync)}</small>
        </div>
        <div className="row">
          {(hub.error || stale) && (
            <button
              className="link"
              type="button"
              disabled={busy}
              onClick={() => void act({ type: "checkHub" })}
            >
              Check Hub
            </button>
          )}
          {settings && <Disconnect key={hub.url} hub={hub} busy={busy} act={act} />}
        </div>
      </div>
      {hub.error && (
        <small className="warn" role="alert">
          {hub.error} Saved limits still apply.
        </small>
      )}
      {probe && fresh(data.now, probe.at) && (
        <small className={probe.error ? "warn" : ""}>
          Health check · {dateTime(probe.at)} · {probe.error ?? "Passed"}
        </small>
      )}
      {settings && hub.weightedV1 === false && !!sharing.length && (
        <small className="warn">Update the Hub for weighted shares and upload diagnostics.</small>
      )}
      <div className="line qs-report">
        {settings && hub.weightedV1 && (!!sharing.length || hub.reportsEnabled !== undefined) && (
          <div className="flow close">
            <label className="row">
              <input
                type="checkbox"
                disabled={busy}
                checked={!!hub.reportsEnabled}
                onChange={(e) => void act({ type: "reports", enabled: e.currentTarget.checked })}
              />
              Share weighted estimates and upload status
            </label>
            {!hub.reportsEnabled && (
              <small>
                Applies to all shared subscriptions on this Hub. Sends weighted usage, scale ID, coverage,
                plan meter, reading time and upload status. Members can see why an upload is empty.
              </small>
            )}
          </div>
        )}
        <div className="row qs-receipt">
          {settings && (
            <small role="status" title={data.keyStored ? "Device key stored" : undefined}>
              {data.keyStored && key !== "Key accepted" && "Device key stored · "}
              {key} · {hub.member} / {hub.device}
            </small>
          )}
          {settings && sharing.length > 0 && sent !== undefined && sent > 0 && !hub.error && !stale && (
            <small>
              {sent} {sent === 1 ? "record" : "records"} accepted
            </small>
          )}
          {hub.error && latest && <small>Checked {dateTime(latest)}</small>}
        </div>
      </div>
      {candidates.length > 0 && (
        <details>
          <summary className="qs-setup">Set up sharing</summary>
          {candidates.map((w) => {
            const pool = defaultPool(w.provider, hub.pools, w.subscription);
            return (
              <div key={w.subscription} className="flow close">
                <small>{disclosure(!!w.policy.includeDesktop, !!hub.reportsEnabled)}</small>
                <div>
                  <button
                    className="primary"
                    disabled={busy}
                    type="button"
                    onClick={() =>
                      void act({
                        type: "save",
                        subscription: w.subscription,
                        policy: { ...w.policy, pool, ...(w.policy.includeDesktop && { shareDesktop: true }) },
                      })
                    }
                  >
                    Share {providerName(w.provider)} · {pool}
                  </button>
                </div>
              </div>
            );
          })}
        </details>
      )}
      {settings && hub.weightedV1 && !sharing.length && hub.reportsEnabled === undefined && (
        <div>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => void act({ type: "reports", enabled: true })}
          >
            Share upload status with members
          </button>
          <small>
            {" "}
            · Includes the reason for empty uploads and enables weighted reports for all subscriptions you
            choose to share with this Hub.
          </small>
        </div>
      )}
      {hub.canMatch && !hub.error && !stale ? (
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void act({ type: "confirmMatches" })}>
            Share matching BB usage
          </button>
          <small>Invited accounts only · Current period by model</small>
        </div>
      ) : !sharing.length ? (
        <div className="row">
          <small>View only</small>
          {settings ? (
            <small>
              {!data.windows.length
                ? "Connect a provider in BB."
                : candidates.length
                  ? "Select a subscription below."
                  : hub.catalogV1 && availableAccounts(hub, data).length
                    ? "Choose your account under Shared with me."
                    : !hub.catalogV1 && hub.roster?.length
                      ? "Choose Share and a pool under Quotas."
                      : "Enable Share under Quotas."}
            </small>
          ) : (
            <button type="button" className="link" onClick={openSettings}>
              Manage sharing
            </button>
          )}
        </div>
      ) : settings && sent === 0 && !hub.error ? (
        <small>{hub.issue ? explanations[hub.issue] : "Waiting for a provider period."}</small>
      ) : null}
    </section>
  );
}

const remoteBudgetSuffix = / · (?:T[0-9]+|W[0-9]+-[0-9a-f]{16})$/;

// Never combine a report for a different account, budget or reset with
// local totals. A read-only participant can still see their peers here.
export function RemoteUsage({
  rows,
  hub,
  data,
}: {
  rows: NonNullable<Hub["remote"]>;
  hub: Hub;
  data: Dashboard;
}) {
  return (
    <section className="box flow close" aria-label="Usage from Hub">
      <h2>Usage from Hub</h2>
      {rows.map((w) => {
        const sharing = data.windows.some((x) => x.policy.pool === w.pool);
        const ended = w.end <= data.now;
        const live = !ended && current(data, hub);
        // Older senders may hash the entire label, including a budget
        // suffix. Its denominator cannot be inferred from a percentage.
        const opaque = /^id-[0-9a-f]{16}$/.test(w.window);
        const compatible = !opaque && w.split !== "incompatible";
        const publisher = hub.roster?.find((r) => r.pool === w.pool)?.publisher;
        const anchor = w.members.find((m) => m.member === publisher);
        const projected = w.members.some((m) => m.projected);
        const ready =
          live &&
          compatible &&
          (!projected ||
            (!!anchor &&
              fresh(data.now, anchor.lastSeen) &&
              w.members.some((m) => m.projected && fresh(data.now, m.lastSeen))));
        const budget = remoteBudgetSuffix.test(w.window);
        const period = w.window
          .replace(remoteBudgetSuffix, " · Local budget")
          .replace(/^Месяц UTC(?= · |$)/, "UTC month");
        const activity =
          live &&
          compatible &&
          !budget &&
          w.members.some((m) => m.used == null && m.tokens > 0) &&
          w.members.every((m) => !m.tokens || fresh(data.now, m.lastSeen))
            ? recordedActivityShares(w.members.map((m) => m.tokens))
            : undefined;
        return (
          <div className="flow close divide" key={JSON.stringify([w.pool, w.window, w.end])}>
            <div className="line">
              <strong>
                {accountName(hub, w.pool)} · {period}
              </strong>
              <span className="row">
                <small>
                  {ended ? "Ended " : "Resets "}
                  {dateTime(w.end)}
                </small>
                {!opaque && !budget && w.meter != null && live && <strong>{percent(w.meter)} used</strong>}
              </span>
            </div>
            <small>
              {sharing ? "Different period or settings · shown separately" : "View only"}
              {live && opaque && " · Unknown plan or budget"}
              {live && !opaque && !compatible && " · Plan measurements are incompatible"}
            </small>
            {w.members.map((m, i) => {
              const mine = m.member === hub.member;
              const recent = live && fresh(data.now, m.lastSeen);
              const measured = recent && compatible ? m.used : null;
              const independent = m.independent ?? (w.preview?.member === m.member ? w.preview.used : null);
              const estimate =
                recent && ready && !budget && w.meter != null && independent != null && independent <= w.meter
                  ? independent
                  : null;
              const share = activity?.[i];
              const unavailable = recent && compatible && measured == null && estimate == null && share == null;
              return (
                <div className="line" key={m.member}>
                  <span>
                    {mine ? (hub.selfName ?? "Me") : person(hub, m.member).name} · quota {percent(m.cap)}
                  </span>
                  {m.lastSeen === null ? (
                    <small>No report</small>
                  ) : (
                    <span>
                      {measured !== null && (
                        <strong>
                          {percent(measured, !budget)}
                          {budget ? " of budget" : " of plan"}
                        </strong>
                      )}
                      {measured === null && estimate != null && (
                        <strong>
                          {percent(estimate, true)} of plan
                          {projected && " · Partial"}
                          {m.assumedAstra && " · Astra assumed"}
                        </strong>
                      )}
                      {share != null && (
                        <small>
                          {(measured != null || estimate != null) && " · "}
                          {portionPercent(share, false)} of recorded activity
                        </small>
                      )}
                      {unavailable && <small>Usage split unavailable</small>}
                      <small className={recent ? "" : "warn"}>
                        {(measured != null || estimate != null || share != null || unavailable) && " · "}
                        {recent ? "" : "Last report "}
                        {dateTime(m.lastSeen)}
                      </small>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

function accountName(hub: Hub, pool: string) {
  const r = hub.roster?.find((x) => x.pool === pool);
  if (!r?.provider || !r.publisher) return pool;
  const publisher = r.publisher === hub.member ? (hub.selfName ?? "Me") : person(hub, r.publisher).name;
  return [
    publisher,
    providerName(r.provider),
    r.email ?? (pool.startsWith("s.") ? "#" + pool.slice(-6) : pool),
  ].join(" · ");
}

function OfferLink({
  hub,
  offer,
  w,
  email,
  pending,
  disabled,
  direct,
}: {
  hub: Hub;
  offer: Offer;
  w: QuotaWindow;
  email?: string;
  pending?: string;
  disabled: boolean;
  direct: boolean;
}) {
  const [member, choose] = useState(pending ?? hub.contacts![0]);
  const [address, show] = useState(
    !!pending && !!email && hub.roster?.find((r) => r.pool === w.policy.pool)?.email === email,
  );
  const [working, wait] = useState(false);
  const [error, fail] = useState("");
  const create = async () => {
    wait(true);
    fail("");
    try {
      await offer({
        member,
        subscription: w.subscription,
        desktop: !!w.policy.includeDesktop,
        ...(address && email && { email }),
      });
    } catch (e) {
      fail(e instanceof Error ? e.message : "Could not create a link.");
    } finally {
      wait(false);
    }
  };
  return (
    <details open={direct} className="flow close">
      <summary>{pending ? "Invitation pending" : "Share my own account by link"}</summary>
      <div className="row">
        <label className="row">
          Share with
          <select value={member} disabled={!!pending} onChange={(e) => choose(e.currentTarget.value)}>
            {hub.contacts!.map((m) => (
              <option key={m} value={m}>
                {person(hub, m).name}
              </option>
            ))}
          </select>
        </label>
        <small>50% each · 15 min</small>
        {email && (
          <label className="row">
            <input type="checkbox" checked={address} onChange={(e) => show(e.currentTarget.checked)} />
            Include my email
          </label>
        )}
        <button type="button" className="primary" disabled={disabled || working} onClick={create}>
          {working ? "Creating…" : pending ? "Replace link" : "Create link"}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </details>
  );
}

function availableAccounts(hub: Hub, data: Dashboard) {
  return (
    hub.roster?.filter(
      (r) => r.publisher && r.publisher !== hub.member && !data.windows.some((w) => w.policy.pool === r.pool),
    ) ?? []
  );
}

function SharedAccounts({
  hub,
  data,
  act,
  busy,
  adding,
}: Controls & { hub: Hub; data: Dashboard; adding: boolean }) {
  const [text, paste] = useState("");
  const [selected, select] = useState<Record<string, string>>({});
  const available = availableAccounts(hub, data);
  let token = "";
  try {
    const link = new URL(text.trim());
    const value = new URLSearchParams(link.hash.slice(1)).get("subscription") ?? "";
    if (link.origin === hub.url && code.test(value)) token = value;
  } catch {}
  if (!adding && !available.length) return null;
  return (
    <section className="flow close qs-shared" aria-label="Shared with me">
      {adding && (
        <>
          <div className="row">
            <input
              className="qs-pool"
              aria-label="Subscription link"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste subscription link"
              value={text}
              onChange={(e) => paste(e.currentTarget.value)}
            />
            <button
              type="button"
              disabled={!token || busy}
              onClick={() => {
                void act({ type: "accept", code: token, autoShare: true });
                paste("");
              }}
            >
              Add and share
            </button>
            <button
              type="button"
              disabled={!token || busy}
              onClick={() => {
                void act({ type: "accept", code: token, autoShare: false });
                paste("");
              }}
            >
              View only
            </button>
          </div>
          <small>Share sends current BB usage by model for the matching account.</small>
          {text && !token && <small role="alert">Use a subscription link from this Hub.</small>}
        </>
      )}
      {!!available.length && <h2>Shared with me</h2>}
      {available.map((r) => {
        const options = grouped(
          data.windows.filter((w) => !w.inactive && !w.policy.pool && w.provider === r.provider),
        );
        const sub = options.find((g) => g.id === selected[r.pool])?.rows[0] as QuotaWindow | undefined;
        return (
          <div className="flow close" key={r.pool}>
            <div className="line">
              <strong>{accountName(hub, r.pool)}</strong>
              {options.length ? (
                <select
                  aria-label={"My account for " + accountName(hub, r.pool)}
                  value={sub?.subscription ?? ""}
                  onChange={(e) => select({ ...selected, [r.pool]: e.currentTarget.value })}
                >
                  <option value="">Choose my account</option>
                  {options.map((g) => (
                    <option key={g.id} value={g.id}>
                      {data.emails?.[g.id] ?? [g.name, g.hint].filter(Boolean).join(" · ")}
                    </option>
                  ))}
                </select>
              ) : (
                <small>Connect {providerName(r.provider!)} in BB to share usage</small>
              )}
            </div>
            {sub && (
              <>
                <small>{disclosure(!!sub.policy.includeDesktop, !!hub.reportsEnabled)}</small>
                <div>
                  <button
                    type="button"
                    disabled={busy}
                    className="primary"
                    onClick={() =>
                      void act({
                        type: "save",
                        subscription: sub.subscription,
                        policy: { ...sub.policy, pool: r.pool, shareDesktop: !!sub.policy.includeDesktop },
                      })
                    }
                  >
                    Share usage
                  </button>
                </div>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
