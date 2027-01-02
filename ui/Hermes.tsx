import { useEffect, useState } from "react";
import { originOnly } from "../invite.js";
import type { Dashboard, HermesCounters, HermesInstance, IssuedInvite, RemoteUsage } from "../types.js";
import { panelUsage } from "../distribution.js";
import { hermesPlanShare } from "./Distribution.js";
import { guestHue, hubCurrent } from "../types.js";
import { Glyph, priority, guestColor } from "./Compact.js";
import { TokenMix } from "./TokenMix.js";
import { count, dateTime, percent, portionPercent, ratio } from "./format.js";
import { agentStatus } from "./presence.js";

const tokens = (m: HermesCounters) => m.input + m.cacheRead + m.cacheWrite + m.output;

export function HermesUsage({
  data,
  instances,
  separate = false,
  share,
}: {
  data: Dashboard;
  instances: HermesInstance[];
  separate?: boolean;
  share?: number;
}) {
  const paired = instances.filter((instance) => instance.pendingUntil === null);
  if (!paired.length) return null;
  return (
    <div className={separate ? "box flow close" : "flow close"} aria-label="Hermes usage">
      {separate && <small>Hermes · Separate from subscription quotas</small>}
      {paired.map((instance) => (
        <details key={instance.id}>
          <summary className={separate ? "aq-guest" : undefined}>
            <i
              className={"qs-dot" + (separate ? "" : " aq-me")}
              style={separate ? { background: guestColor(guestHue(instance.id)) } : undefined}
            />
            <strong>{instance.name}</strong> ·{" "}
            {!separate && share != null && <strong>{portionPercent(share, true)} of plan · </strong>}
            <small>{connectionLabel(instance, data, separate)}</small>
          </summary>
          <div className="flow close">
            <small>
              {count(instance.month.requests)} measured{" "}
              {instance.month.requests === 1 ? "request" : "requests"} in 30 days
              {instance.lastSeen != null && <> · Last seen {dateTime(instance.lastSeen)}</>}
            </small>
            <TokenMix row={instance.month} />
            {instance.models.length > 0 && (
              <table className="sources" aria-label={instance.name + " usage by model"}>
                <thead>
                  <tr>
                    <th>Provider / model</th>
                    <th>Share of activity</th>
                  </tr>
                </thead>
                <tbody>
                  {instance.models.map((model) => (
                    <tr key={JSON.stringify([model.provider, model.model])}>
                      <th scope="row">
                        {model.provider} · {model.model}
                      </th>
                      <td>
                        <strong>{percent(ratio(tokens(model), tokens(instance.month)))}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {instance.moreModels && <small>Showing the 12 models with the highest usage.</small>}
          </div>
        </details>
      ))}
    </div>
  );
}

export function remoteNote(usage?: RemoteUsage) {
  if (!usage || (!usage.unpriced && !usage.awaitingCalibration)) return "";
  return usage.awaitingCalibration ? "Waiting for local Codex calibration" : "Unknown model";
}

function connectionLabel(instance: HermesInstance, data: Dashboard, separate: boolean) {
  if (instance.revoked) return "Disconnected · usage retained";
  if (instance.pendingUntil != null)
    return instance.pendingUntil > data.now ? "Invite pending" : "Invite expired";
  return agentStatus(
    data.now,
    !!data.hub && hubCurrent(data, data.hub),
    instance.lastSeen,
    instance.week.requests,
    separate,
  ).label;
}

type Pending = IssuedInvite & { name: string; lastSync: number | null };
export function hermesLink(hub: NonNullable<Dashboard["hub"]>, pending: Pending, now: number) {
  // A successful invite is authoritative even when a Mac scan defers sync.
  // Once a newer roster arrives, never show a used or cancelled link.
  if (now >= pending.expiresAt) return "";
  if (
    hub.lastSync !== pending.lastSync &&
    !hub.hermes?.some((h) => h.name === pending.name && h.pendingUntil === pending.expiresAt)
  )
    return "";
  return originOnly(hub.url) + "/#hermes=" + pending.code;
}

export function HermesSettings({
  hub,
  data,
  bind,
  disabled,
  issue,
  revoke,
}: {
  hub: NonNullable<Dashboard["hub"]>;
  data: Dashboard;
  bind: (id: string, subscription: string | null) => Promise<void>;
  disabled: boolean;
  issue: (name: string) => Promise<IssuedInvite & { lastSync: number | null }>;
  revoke: (id: string) => Promise<void>;
}) {
  const options = new Map(
    data.windows
      .filter(
        (w) =>
          !w.inactive &&
          w.provider === "codex" &&
          w.policy.pool &&
          w.policy.shareCalibrated &&
          w.policy.shareDesktop &&
          hub.reportsEnabled,
      )
      .map((w) => [w.subscription, data.emails?.[w.subscription] ?? w.account?.slice(0, 6) ?? w.policy.pool]),
  );
  const current = data.windows.filter(
    (w) => w.subscription === hub.hermesQuota?.subscription && w.policy.pool === hub.hermesQuota.pool,
  );
  const w = priority(current, data.now);
  const panel = w && panelUsage({ w, now: data.now, hub });
  const last = panel?.saved;
  const estimateAt = last?.at ?? panel?.d.partialHermesAt;
  const share = panel && hermesPlanShare(panel);
  const [name, setName] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [confirm, setConfirm] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, pending.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pending]);
  const link = pending && !expired ? hermesLink(hub, pending, Date.now()) : "";
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Hermes request failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="box flow qs-hermes" aria-label="Connect Hermes">
      <div className="line">
        <h2>
          <Glyph icon="agent" />
          Hermes
        </h2>
        <button className="link" type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          {!adding && <Glyph icon="plus" />}
          {adding ? "Close" : "Create invite"}
        </button>
      </div>
      {adding && (
        <>
          <small>One link per Hermes profile. New agents appear separately. Only you see their usage.</small>
          <form
            className="row aq-invite"
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim() || busy) return;
              void run(async () => {
                setPending({ ...(await issue(name.trim())), name: name.trim() });
                setExpired(false);
                setName("");
                setCopied(false);
              });
            }}
          >
            <input
              aria-label="Hermes instance name"
              placeholder="Agent name, e.g. Alex’s Hermes"
              value={name}
              maxLength={40}
              required
              onChange={(event) => setName(event.target.value)}
            />
            <button type="submit" disabled={busy || !name.trim()}>
              Create invite
            </button>
          </form>
          {pending && !link && (
            <small role="status">
              {expired
                ? "Link expired. Create a new invite."
                : hub.error
                  ? "Waiting for Hub confirmation."
                  : "Invitation closed. Check the agent below."}
            </small>
          )}
          {link && (
            <div className="flow close">
              <small>
                <strong>{pending!.name}</strong> · Expires {dateTime(pending!.expiresAt)}
                <br />
                {hub.hermesDownload
                  ? "Send this private link to the owner. Open it in a browser to download the ZIP and copy instructions for Hermes."
                  : "Send the plugin ZIP and this private link to the owner. Open the link for setup instructions."}{" "}
                Paste the link only at the terminal prompt.
              </small>
              <input
                aria-label="Hermes invite link"
                value={link}
                readOnly
                onFocus={(event) => event.target.select()}
              />
              <div>
                <button
                  type="button"
                  onClick={() => {
                    void run(async () => {
                      if (!navigator.clipboard) throw Error("Select and copy the invite link manually.");
                      await navigator.clipboard.writeText(link).catch(() => {
                        throw Error("Select and copy the invite link manually.");
                      });
                      setCopied(true);
                    });
                  }}
                >
                  {copied ? "Copied" : "Copy invite link"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {!options.size && hub.hermes?.some((h) => !h.revoked && h.pendingUntil == null) && (
        <small>Enable calibrated sharing for Codex to include a remote agent.</small>
      )}
      {error && <small role="alert">{error}</small>}
      {hub.hermes
        ?.filter((instance) => !instance.revoked || hub.hermesQuota?.id === instance.id)
        .map((instance) => (
          <div className="line qs-agent" key={instance.id}>
            <span className="qs-agent-name">
              <i
                className={"qs-dot" + (hub.hermesQuota?.id === instance.id ? " aq-me" : "")}
                style={
                  hub.hermesQuota?.id === instance.id
                    ? undefined
                    : { background: guestColor(guestHue(instance.id)) }
                }
              />
              <strong>{instance.name}</strong>{" "}
              <small>{connectionLabel(instance, data, hub.hermesQuota?.id !== instance.id)}</small>
              {hub.hermesQuota?.id === instance.id && (
                <strong className="aq-share">
                  {hub.hermesUnavailable
                    ? "Unavailable"
                    : !w || !options.has(w.subscription)
                      ? "Paused"
                      : [
                          share == null
                            ? ""
                            : portionPercent(share, true) +
                              " of plan" +
                              (estimateAt != null ? " · " + dateTime(estimateAt) : ""),
                          panel?.d.partialHermes != null
                            ? [
                                panel.d.hermesByPlan ? "Estimate at assumed plan rate" : "Estimate from verified local intervals",
                                "separate from the bar",
                                panel.d.hermesConflict && "Estimates exceed plan usage",
                              ].filter(Boolean).join(" · ")
                            : w.activityEstimate ? "Activity estimate" : remoteNote(w.remoteUsage),
                        ]
                          .filter(Boolean)
                          .join(" · ") || (instance.revoked ? "Unavailable" : "Waiting for estimate")}
                </strong>
              )}
            </span>
            {!instance.pendingUntil && hub.hermesQuota && hub.hermesQuota.id !== instance.id && (
              <small>Separate</small>
            )}
            {!instance.pendingUntil &&
              !instance.revoked &&
              (!hub.hermesQuota || hub.hermesQuota.id === instance.id) &&
              (options.size > 0 || hub.hermesQuota?.id === instance.id) && (
                <select
                  className="aq-binding"
                  aria-label={"Include " + instance.name + " in my quota"}
                  value={hub.hermesQuota?.id === instance.id ? hub.hermesQuota.subscription : ""}
                  disabled={busy || disabled}
                  title="Only link a remote agent on this account. Members see your combined percentage."
                  onChange={(e) => void bind(instance.id, e.currentTarget.value || null)}
                >
                  <option value="">Separate · outside my quota</option>
                  {hub.hermesQuota?.id === instance.id && !options.has(hub.hermesQuota.subscription) && (
                    <option value={hub.hermesQuota.subscription}>Codex · paused</option>
                  )}
                  {[...options].map(([id, label]) => (
                    <option key={id} value={id}>
                      My Codex · {label}
                    </option>
                  ))}
                </select>
              )}
            {instance.revoked ? (
              <button type="button" disabled={busy || disabled} onClick={() => void bind(instance.id, null)}>
                Remove from quota
              </button>
            ) : confirm === instance.id ? (
              <div className="row">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await revoke(instance.id);
                      setConfirm(undefined);
                      if (instance.name === pending?.name && instance.pendingUntil === pending.expiresAt)
                        setPending(undefined);
                    })
                  }
                >
                  Confirm
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>
                  Keep
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="link danger"
                disabled={busy}
                onClick={() => setConfirm(instance.id)}
              >
                {instance.pendingUntil ? "Cancel invite" : "Disconnect"}
              </button>
            )}
          </div>
        ))}
    </section>
  );
}
