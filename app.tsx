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

import { DashboardView } from "./ui/Dashboard.js";
import type { Act } from "./ui/Usage.js";
import { Styles } from "./ui/Styles.js";
import { Glyph, Mini, badge, grouped, planTotal, priority } from "./ui/Compact.js";

const path = "quota-share-peers";
const offline = "BB offline.";
type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

function useSnapshot<T extends { revision?: number }>(read: (rpc: Rpc) => Promise<T>) {
  const rpc = useRpc<typeof rpcContract>();
  const readRef = useRef(() => read(rpc));
  readRef.current = () => read(rpc);
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const reload = useCallback(async () => {
    const request = ++version.current;
    await readRef.current().then(
      (result) => {
        if (version.current !== request) return;
        setData(result);
        setFailed(false);
      },
      () => {
        if (version.current === request) setFailed(true);
      },
    );
  }, []);
  useEffect(() => {
    reload();
    // Polling also repairs a missed signal after a BB reconnect.
    const interval = setInterval(reload, 60_000);
    return () => {
      version.current++;
      clearInterval(interval);
    };
  }, [reload]);
  useRealtime("quota-changed", (event) => {
    // An action may have reloaded this very snapshot before the debounced event.
    const current = event && typeof event === "object" && "revision" in event && event.revision;
    if (!failed && data?.revision != null && current === data.revision) return;
    void reload();
  });

  const act: Act = async (action) => {
    try {
      await rpc.call("action", action);
    } finally {
      // A failed withdrawal still changes the persisted connection status.
      await reload();
    }
  };
  return { rpc, data, failed, reload, act };
}

const useCompact = () => useSnapshot<CompactSnapshot>((rpc) => rpc.call("compact"));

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
  useEffect(() => {
    if (subPath !== "settings") return;
    // Keep old bookmarks working without sending Back into another redirect.
    nav.toPluginPanel(path, { replace: true });
    nav.experimental_toSettings();
  }, [nav, subPath]);
  if (subPath === "settings") return null;
  return <QuotaShare key={subPath} detailId={subPath.startsWith("window/") ? subPath.slice(7) : undefined} />;
}

function PluginSettings() {
  return <QuotaShare settings />;
}

function QuotaShare({ settings = false, detailId }: { settings?: boolean; detailId?: string }) {
  const nav = useBbNavigate();
  const { rpc, ...snap } = useSnapshot<Dashboard>((rpc) => rpc.call("dashboard"));
  // A missed poll must not drop an unsaved quota or a one-time link.
  if (!snap.data) return <Status {...snap} />;
  const data = snap.failed ? { ...snap.data, error: offline } : snap.data;
  return (
    <DashboardView
      settings={settings}
      openSettings={() => nav.experimental_toSettings()}
      detailId={detailId}
      loadHistory={(subscription, period) => rpc.call("history", { subscription, period })}
      inviteHermes={async (name) => {
        const result = await rpc.call("inviteHermes", { name });
        await snap.reload();
        return result;
      }}
      revokeHermes={async (id) => {
        await rpc.call("revokeHermes", { id });
        await snap.reload();
      }}
      issueInvite={(target) => rpc.call("issueInvite", target)}
      offer={async (input) => {
        try {
          return await rpc.call("offer", input);
        } finally {
          await snap.reload();
        }
      }}
      placement={<DisplaySettings />}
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
type Level = { value: number | null; cap: number | null };
let levels: Level[] = [];
function subscribe(fn: () => void) {
  bars.add(fn);
  return () => {
    bars.delete(fn);
  };
}
function useNavBadge() {
  const { data, failed } = useCompact();
  useEffect(() => {
    levels =
      !data || failed
        ? []
        : grouped(data.windows)
            .slice(0, 3)
            .map((g) => {
              const w = priority(g.rows, data.now);
              return {
                value: w && !w.stale ? planTotal(w) : null,
                cap: w && !w.stale && w.total != null && w.source !== "budget" ? w.cap : null,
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
    <svg
      viewBox="0 0 20 20"
      className={className}
      width="1em"
      height="1em"
      aria-hidden="true"
    >
      {[4, 10, 16].map((y, i) => {
        const level = rows[i];
        const value = level?.value ?? 0;
        return (
          <g key={y}>
            <rect
              x="1"
              y={y - 1.5}
              width="18"
              height="3"
              rx="1.5"
              fill="currentColor"
              fillOpacity=".12"
              stroke="currentColor"
              strokeOpacity=".8"
              strokeWidth="1.2"
            />
            {value > 0 && (
              <rect
                x="1"
                y={y - 1.5}
                width={Math.min(18, Math.max(1.8, value * 0.18))}
                height="3"
                rx="1.5"
                fill="currentColor"
              />
            )}
            {level?.cap != null && level.cap > 0 && level.cap < 100 && (
              <rect
                x={0.25 + level.cap * 0.18}
                y={y - 2.5}
                width="1.5"
                height="5"
                rx=".5"
                fill="currentColor"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
const placementKey = path + ".placement";

// Prefer this browser's Store settings over Astra on the same origin.
function importAstraDisplay() {
  try {
    const suffixes = [".placement", ".footer.seen"];
    if (suffixes.some((suffix) => localStorage.getItem(path + suffix) !== null)) return;
    for (const suffix of suffixes) {
      const value = localStorage.getItem("astra-quota-share" + suffix);
      if (value !== null) localStorage.setItem(path + suffix, value);
    }
  } catch {
    // Storage can be unavailable in ephemeral clients.
  }
}

function readPlacement() {
  try {
    const saved = JSON.parse(localStorage.getItem(placementKey) ?? "null");
    return {
      navigation: saved?.navigation === true,
      // Restore the button without opening it for users who previously hid it.
      keepClosed: saved?.surface === "provider-usage" || (saved?.surface === undefined && saved?.footer === false),
    };
  } catch {
    return { navigation: false, keepClosed: false };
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
  const snap = useCompact();
  if (!snap.data) return <Status {...snap} />;
  return (
    <div className="aqs" lang="en" style={{ width: "100%", minWidth: 0 }}>
      <Styles />
      <Mini
        data={snap.data}
        failed={snap.failed}
        refresh={() => snap.act({ type: "refresh" })}
        openSettings={() => {
          dismiss();
          nav.experimental_toSettings();
        }}
        open={(id) => {
          dismiss();
          nav.toPluginPanel(path, id ? { subPath: "window/" + id } : undefined);
        }}
      />
    </div>
  );
}

function DisplaySettings() {
  const [initial] = useState(() => readPlacement().navigation);
  const [navigation, setNavigation] = useState(initial);
  const [error, setError] = useState(false);
  const changed = navigation !== initial;
  return (
    <section className="box qs-display" aria-label="Display">
      <h2>
        <Glyph icon="display" />
        Display
      </h2>
      <form
        className="row"
        lang="en"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            localStorage.setItem(placementKey, JSON.stringify({ navigation }));
            window.location.reload();
          } catch {
            setError(true);
          }
        }}
      >
        <label className="row">
          <input type="checkbox" checked={navigation} onChange={(event) => setNavigation(event.target.checked)} />
          Left navigation shortcut
        </label>
        <button className={changed ? "primary" : ""} type="submit" disabled={!changed}>
          Apply and reload
        </button>
        {error && <small role="alert">BB couldn’t save your display settings.</small>}
      </form>
    </section>
  );
}

export default definePluginApp((app) => {
  importAstraDisplay();
  const { navigation, keepClosed } = readPlacement();
  app.experimental_icons.register({ name: icon, component: BarsIcon });
  app.slots.navPanel({
    id: "dashboard",
    path,
    icon,
    title: "Quota Share",
    component: Panel,
    experimental_hideFromNavigation: !navigation,
    experimental_useBadge: useNavBadge,
  });
  app.slots.settingsSection({
    id: "quota-share-settings",
    component: PluginSettings,
  });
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
    if (!keepClosed) disclosure.open();
  }
});
