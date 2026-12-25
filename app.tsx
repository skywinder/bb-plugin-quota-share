import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalSidebarFooterDisclosureProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server.js";
import type { CompactSnapshot, Dashboard } from "./types.js";
import { Join, HubStatus } from "./ui/Settings.js";
import { DashboardView } from "./ui/Dashboard.js";
import type { Act } from "./ui/Usage.js";
import { Styles } from "./ui/Styles.js";
import { Mini, badge, grouped, priority } from "./ui/Compact.js";

const path = "quota-share-peers";
const offline = "BB offline. Showing the last reading.";
type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

function useSnapshot<T>(key: string, read: (rpc: Rpc) => Promise<T>) {
  const rpc = useRpc<typeof rpcContract>();
  const readRef = useRef(() => read(rpc));
  readRef.current = () => read(rpc);
  const [value, setValue] = useState<{ key: string; data: T }>();
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const reload = useCallback(async () => {
    const request = ++version.current;
    await readRef.current().then(
      (data) => {
        if (version.current !== request) return;
        setValue({ key, data });
        setFailed(false);
      },
      () => {
        if (version.current === request) setFailed(true);
      },
    );
  }, [key]);
  useEffect(() => {
    reload();
    // Polling also repairs a missed signal after a BB reconnect.
    const interval = setInterval(reload, 60_000);
    return () => {
      version.current++;
      clearInterval(interval);
    };
  }, [reload]);
  useRealtime("quota-changed", reload);

  const act: Act = async (action) => {
    await rpc.call("action", action);
    await reload();
  };
  return { data: value?.key === key ? value.data : undefined, failed, reload, act };
}

function Status({ failed, reload }: { failed: boolean; reload: () => void }) {
  return (
    <div className="aqs" style={{ padding: 12 }}>
      <Styles />
      {failed ? (
        <div className="line" role="alert">
          BB offline{" "}
          <button type="button" onClick={reload}>
            Retry
          </button>
        </div>
      ) : (
        <small>Loading…</small>
      )}
    </div>
  );
}

function Panel({ subPath }: PluginNavPanelProps) {
  const nav = useBbNavigate();
  const snap = useSnapshot<Dashboard>("dashboard", (rpc) => rpc.call("dashboard"));
  const rpc = useRpc<typeof rpcContract>();
  const readHistory = useCallback(
    (subscription: string, period: "7d" | "30d") => rpc.call("history", { subscription, period }),
    [rpc],
  );
  // A missed poll must not drop an unsaved quota or a one-time link.
  if (!snap.data) return <Status {...snap} />;
  const data = snap.failed ? { ...snap.data, error: offline } : snap.data;
  return (
    <DashboardView
      key={subPath}
      loadHistory={readHistory}
      issueInvite={(target) => rpc.call("issueInvite", target)}
      preview={(subscription, windowId) => rpc.call("preview", { subscription, windowId })}
      startSettings={subPath === "settings"}
      detailId={subPath.startsWith("window/") ? subPath.slice(7) : undefined}
      data={data}
      act={snap.act}
      openThread={(id) => nav.toThread(id)}
    />
  );
}

// The nav hook runs once even when the item lives under More. The host
// can mount icons outside this plugin's RPC scope, so they only subscribe
// to three anonymous meter values. No additional network calls per icon.
const bars = new Set<() => void>();
type Level = { value: number | null; blocked: boolean; cap: number | null };
let levels: Level[] = [];
function subscribe(fn: () => void) {
  bars.add(fn);
  return () => {
    bars.delete(fn);
  };
}
function useNavBadge() {
  const { data, failed } = useSnapshot<CompactSnapshot>("compact", (rpc) => rpc.call("compact"));
  useEffect(() => {
    levels =
      !data || failed
        ? []
        : grouped(data.windows)
            .slice(0, 3)
            .map((g) => {
              const w = priority(g.rows, data.now);
              return {
                value: w && !w.stale ? w.total : null,
                cap: w && !w.stale && w.total != null && w.source !== "budget" ? w.cap : null,
                blocked: !!w?.blocked,
              };
            });
    for (const fn of bars) fn();
  }, [data, failed]);
  return data && !failed ? badge(data) : null;
}
const icon = "QuotaShareBars";
function BarsIcon({ className }: { className?: string }) {
  const rows = useSyncExternalStore(
    subscribe,
    () => levels,
    () => levels,
  );
  return (
    <svg viewBox="0 0 20 20" className={className} width="1em" height="1em" aria-hidden="true">
      {[4, 10, 16].map((y, i) => {
        const level = rows[i];
        const value = level?.value ?? 0;
        return (
          <g key={y}>
            <rect x="1" y={y - 1.5} width="18" height="3" rx="1.5" fill="currentColor" opacity=".27" />
            {value > 0 && (
              <rect
                x="1"
                y={y - 1.5}
                width={Math.min(18, Math.max(1.8, value * 0.18))}
                height="3"
                rx="1.5"
                fill={level?.blocked ? "var(--destructive, #d44)" : "currentColor"}
              />
            )}
            {level?.cap != null && level.cap > 0 && level.cap < 100 && (
              <rect
                x={0.5 + level.cap * 0.18}
                y={y - 2.5}
                width="1"
                height="5"
                fill="currentColor"
                stroke="var(--background, Canvas)"
                strokeWidth=".5"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
const foldKey = path + ".footer.folded";
const placementKey = path + ".placement";
function readPlacement() {
  try {
    const saved = JSON.parse(localStorage.getItem(placementKey) ?? "null");
    return { footer: saved?.footer !== false, navigation: saved?.navigation === true };
  } catch {
    return { footer: true, navigation: false };
  }
}

function readFlag(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* Ephemeral client. */
  }
}
function Footer({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const nav = useBbNavigate();
  const snap = useSnapshot<CompactSnapshot>("compact", (rpc) => rpc.call("compact"));
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!snap.data) return <Status {...snap} />;
  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await snap.act({ type: "refresh" });
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <div className="aqs" lang="en" style={{ width: "100%", minWidth: 0 }}>
      <Styles />
      <Mini
        data={snap.data}
        busy={refreshing}
        failed={failed || snap.failed}
        initialFold={readFlag(foldKey)}
        saveFold={(value) => writeFlag(foldKey, value)}
        settings={() => {
          dismiss();
          nav.experimental_toSettings();
        }}
        refresh={() => void refresh()}
        open={(id) => {
          dismiss();
          nav.toPluginPanel(path, id ? { subPath: "window/" + id } : undefined);
        }}
      />
    </div>
  );
}
function PluginSettings() {
  const nav = useBbNavigate();
  const [initial] = useState(readPlacement);
  const [placement, setPlacement] = useState(initial);
  const [error, setError] = useState(false);
  const changed = placement.footer !== initial.footer || placement.navigation !== initial.navigation;
  const snap = useSnapshot<Dashboard>("dashboard", (rpc) => rpc.call("dashboard"));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const act: Act = async (action) => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      await snap.act(action);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Could not connect.");
    } finally {
      setBusy(false);
    }
  };
  const open = () => nav.toPluginPanel(path, { subPath: "settings" });
  const data = snap.data;
  return (
    <div className="aqs flow" lang="en">
      <Styles />
      {failure && (
        <small role="alert" className="warn">
          {failure}
        </small>
      )}
      {!data || snap.failed ? (
        <Status {...snap} />
      ) : data.hub ? (
        <HubStatus data={data} hub={data.hub} settings openSettings={open} act={act} busy={busy} />
      ) : (
        <>
          <strong>Join a Hub</strong>
          {data.keyStored && (
            <small className="warn">
              Device key stored · No Hub connected. A new invitation will replace it.
            </small>
          )}
          <Join data={data} act={act} busy={busy} />
        </>
      )}
      <div>
        <button type="button" onClick={open}>
          Quotas &amp; friends
        </button>
      </div>
      <strong>Display</strong>
      <form
        className="aqs flow"
        lang="en"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            localStorage.setItem(placementKey, JSON.stringify(placement));
            window.location.reload();
          } catch {
            setError(true);
          }
        }}
      >
        <label className="row">
          <input
            type="checkbox"
            checked={placement.footer}
            onChange={(event) => setPlacement({ ...placement, footer: event.target.checked })}
          />
          Show in bottom-left footer
        </label>
        <label className="row">
          <input
            type="checkbox"
            checked={placement.navigation}
            onChange={(event) => setPlacement({ ...placement, navigation: event.target.checked })}
          />
          Show in left navigation
        </label>
        <div className="row">
          <button type="submit" disabled={!changed}>
            Apply and reload
          </button>
        </div>
        {error && <small role="alert">BB couldn’t save your display settings.</small>}
      </form>
    </div>
  );
}

export default definePluginApp((app) => {
  const { footer, navigation } = readPlacement();
  app.experimental_icons.register({ name: icon, component: BarsIcon });
  app.slots.navPanel({
    id: "dashboard",
    path,
    icon,
    title: "Quota Share",
    component: Panel,
    experimental_hideFromNavigation: !navigation,
    experimental_useBadge: footer || navigation ? useNavBadge : undefined,
  });
  app.slots.settingsSection({
    id: "quota-share-settings",
    title: "Quota Share",
    component: PluginSettings,
    description: "Display, quotas and sharing.",
  });
  if (footer) {
    const disclosure = app.experimental_sidebarFooter.register({
      kind: "disclosure",
      id: "quota-share-footer",
      icon,
      label: "Quota Share",
      component: Footer,
    });
    // Open once and let the user decide when to reopen it.
    const seen = path + ".footer.seen";
    if (!readFlag(seen)) {
      writeFlag(seen, true);
      disclosure.open();
    }
  }
});
