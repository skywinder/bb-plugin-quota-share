import { useEffect, useState } from "react";
import { originOnly } from "../invite.js";
import type { Dashboard, HermesCounters, HermesInstance, IssuedInvite, RemoteUsage } from "../types.js";
import { panelUsage } from "../distribution.js";
import { guestHue } from "../types.js";
import { priority, guestColor } from "./Compact.js";
import { count, dateTime, percent, shortCount } from "./format.js";

const tokens = (m: HermesCounters) => m.input + m.cacheRead + m.cacheWrite + m.output;

export function HermesUsage({
  instances,
  separate = false,
}: {
  instances: HermesInstance[];
  separate?: boolean;
}) {
  const paired = instances.filter((instance) => instance.pendingUntil === null);
  if (!paired.length) return null;
  return (
    <div className="flow close" aria-label="Hermes usage">
      {separate && <small>Hermes · Separate from subscription quotas</small>}
      {paired.map((instance) => (
        <details key={instance.id}>
          <summary className={separate ? "aq-guest" : undefined}>
            <i
              className={"qs-dot" + (separate ? "" : " aq-me")}
              style={separate ? { background: guestColor(guestHue(instance.id)) } : undefined}
            />
            <strong>{instance.name}</strong> ·{" "}
            <span title={count(tokens(instance.week))}>
              {instance.week.requests
                ? shortCount(tokens(instance.week)) + " tokens · 7 days"
                : "No usage in 7 days"}
            </span>
            {instance.revoked && <small> · Disconnected</small>}
          </summary>
          <div className="flow close">
            <small>
              {count(tokens(instance.month))} tokens in 30 days · {count(instance.month.requests)} measured
              requests in 30 days
              {instance.lastSeen != null && <> · Last seen {dateTime(instance.lastSeen)}</>}
            </small>
            <small>
              30 days · {count(instance.month.input)} uncached input · {count(instance.month.cacheRead)} cache
              read
              {" · "}
              {count(instance.month.cacheWrite)} cache write · {count(instance.month.output)} output
              {instance.month.reasoning > 0 && (
                <> · {count(instance.month.reasoning)} reasoning within output</>
              )}
            </small>
            {instance.models.length > 0 && (
              <table className="sources" aria-label={instance.name + " usage by model"}>
                <thead>
                  <tr>
                    <th>Provider / model</th>
                    <th>Requests</th>
                    <th>Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {instance.models.map((model) => (
                    <tr key={JSON.stringify([model.provider, model.model])}>
                      <th scope="row">
                        {model.provider} · {model.model}
                      </th>
                      <td>{count(model.requests)}</td>
                      <td>{count(tokens(model))}</td>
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
  return (
    count(usage.tokens) +
    " tokens · " +
    (usage.awaitingCalibration ? "Waiting for local Codex calibration" : "Partial · unknown model")
  );
}

function connectionLabel(instance: HermesInstance, now: number) {
  if (instance.revoked) return "Disconnected · usage retained";
  if (instance.pendingUntil != null) return "Invite pending";
  if (instance.lastSeen == null) return "Paired · waiting for agent";
  if (now - instance.lastSeen > 120_000) return "Offline · Last seen " + dateTime(instance.lastSeen);
  return instance.week.requests ? "Online" : "Online · No usage in 7 days";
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
  const last = w && panelUsage({ w, now: data.now, hub }).saved;
  const share = (last ? last.apps : w?.apps)?.hermes;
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
    <section className="box flow" aria-label="Connect Hermes">
      <div className="line">
        <h2>Hermes</h2>
        <button className="link" type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>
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
          <div className="line" key={instance.id}>
            <span>
              <i
                className={"qs-dot" + (hub.hermesQuota?.id === instance.id ? " aq-me" : "")}
                style={
                  hub.hermesQuota?.id === instance.id
                    ? undefined
                    : { background: guestColor(guestHue(instance.id)) }
                }
              />
              {instance.name} <small>· {connectionLabel(instance, data.now)}</small>
              {!instance.pendingUntil &&
                hub.hermesQuota?.id !== instance.id &&
                instance.week.requests > 0 && (
                  <small> · {shortCount(tokens(instance.week))} tokens · 7 days</small>
                )}
              {hub.hermesQuota?.id === instance.id && (
                <strong className="aq-share">
                  {hub.hermesUnavailable
                    ? "Unavailable"
                    : !w || !options.has(w.subscription)
                      ? "Paused"
                      : [
                          share == null ? "" : percent(share, true) + (last ? " · " + dateTime(last.at) : ""),
                          remoteNote(w.remoteUsage),
                        ]
                          .filter(Boolean)
                          .join(" · ") || "Waiting"}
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
              <button type="button" className="link" disabled={busy} onClick={() => setConfirm(instance.id)}>
                {instance.pendingUntil ? "Cancel invite" : "Disconnect"}
              </button>
            )}
          </div>
        ))}
    </section>
  );
}
