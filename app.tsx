import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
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
import { useProviderUsageMounts, type ProviderUsageMount } from "./ui/ProviderUsage.js";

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
    try {
      await rpc.call("action", action);
    } finally {
      // A failed withdrawal still changes the persisted connection status.
      await reload();
    }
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
      settings={settings}
      openSettings={() => nav.experimental_toSettings()}
      detailId={detailId}
      loadHistory={readHistory}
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
      preview={(subscription, windowId) => rpc.call("preview", { subscription, windowId })}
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
                value: w && !w.stale ? planTotal(w) : null,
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
    <svg
      viewBox="0 0 20 20"
      className={className}
      width="1em"
      height="1em"
      aria-hidden="true"
      style={{ color: "light-dark(#006b57, #6bdabb)" }}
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
                fill={level?.blocked ? "var(--destructive, #d44)" : "currentColor"}
              />
            )}
            {level?.cap != null && level.cap > 0 && level.cap < 100 && (
              <rect
                x={0.25 + level.cap * 0.18}
                y={y - 2.5}
                width="1.5"
                height="5"
                rx=".5"
                fill="var(--sidebar-foreground, var(--foreground, CanvasText))"
                stroke="var(--sidebar, var(--background, Canvas))"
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
type Placement = { surface: "standalone" | "provider-usage"; navigation: boolean };

// BB keeps these preferences in each browser. A previously configured Store
// client wins even if Astra used different settings on the same origin.
function importAstraDisplay() {
  try {
    const flags = [
      ".footer.seen",
      ".footer.folded",
      ".provider-usage.footer.folded",
      ".provider-usage.settings.folded",
    ];
    if (localStorage.getItem(placementKey) !== null || flags.some((s) => localStorage.getItem(path + s) !== null))
      return;
    const legacy = localStorage.getItem("astra-quota-share.placement");
    const { placement, legacyFooterHidden } = parsePlacement(legacy);
    if (legacy) localStorage.setItem(placementKey, JSON.stringify(placement));
    for (const suffix of flags) {
      const value = localStorage.getItem("astra-quota-share" + suffix);
      if (value === "0" || value === "1") writeFlag(path + suffix, value === "1");
    }
    if (legacyFooterHidden) writeFlag(path + ".footer.seen", true);
  } catch {
    // Storage can be unavailable in ephemeral clients.
  }
}

function readPlacement(): { placement: Placement; legacyFooterHidden: boolean } {
  try {
    return parsePlacement(localStorage.getItem(placementKey));
  } catch {
    return parsePlacement(null);
  }
}

function parsePlacement(value: string | null): { placement: Placement; legacyFooterHidden: boolean } {
  try {
    const saved = JSON.parse(value ?? "null");
    // Keep a deliberate Provider Usage-only choice from the two-checkbox build.
    const providerUsage =
      saved?.surface === "provider-usage" ||
      (saved?.surface === undefined && saved?.providerUsage === true && saved?.footer === false);
    return {
      placement: {
        surface: providerUsage ? "provider-usage" : "standalone",
        navigation: saved?.navigation === true,
      },
      legacyFooterHidden: saved?.surface === undefined && saved?.footer === false,
    };
  } catch {
    return { placement: { surface: "standalone", navigation: false }, legacyFooterHidden: false };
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
        initialFold={readFlag(foldKey)}
        saveFold={(value) => writeFlag(foldKey, value)}
        open={(id) => {
          dismiss();
          nav.toPluginPanel(path, id ? { subPath: "window/" + id } : undefined);
        }}
      />
    </div>
  );
}
function ProviderUsageOverlay() {
  const mounts = useProviderUsageMounts();
  return mounts.length > 0 ? <ProviderUsageSummaries mounts={mounts} /> : null;
}

function ProviderUsageSummaries({ mounts }: { mounts: ProviderUsageMount[] }) {
  const nav = useBbNavigate();
  const snap = useSnapshot<CompactSnapshot>("compact", (rpc) => rpc.call("compact"));
  return mounts.map(({ surface, element }) => {
    const key = path + ".provider-usage." + surface + ".folded";
    return createPortal(
      <section className="aqs aq-provider-usage" aria-label="Quota Share" lang="en">
        {snap.data ? (
          <>
            <Styles />
            <Mini
              title="Quota Share"
              data={snap.data}
              failed={snap.failed}
              refresh={() => snap.act({ type: "refresh" })}
              openSettings={() => nav.experimental_toSettings()}
              initialFold={readFlag(key)}
              saveFold={(value) => writeFlag(key, value)}
              open={(id) => nav.toPluginPanel(path, id ? { subPath: "window/" + id } : undefined)}
            />
          </>
        ) : (
          <div className="aq-provider-status">
            <Styles />
            <strong>Quota Share</strong>
            {snap.failed ? (
              <button className="link" type="button" onClick={snap.reload}>
                Retry
              </button>
            ) : (
              <small role="status">Loading…</small>
            )}
          </div>
        )}
      </section>,
      element,
      surface,
    );
  });
}

function DisplaySettings() {
  const [initial] = useState(() => readPlacement().placement);
  const [placement, setPlacement] = useState(initial);
  const [error, setError] = useState(false);
  const changed = placement.surface !== initial.surface || placement.navigation !== initial.navigation;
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
            localStorage.setItem(placementKey, JSON.stringify(placement));
            window.location.reload();
          } catch {
            setError(true);
          }
        }}
      >
        <fieldset className="qs-placement">
          <legend>Show usage in</legend>
          <label className="row">
            <input
              type="radio"
              name="quota-share-placement"
              value="standalone"
              checked={placement.surface === "standalone"}
              onChange={() => setPlacement({ ...placement, surface: "standalone" })}
            />
            Separate Quota Share button
          </label>
          <label className="row">
            <input
              type="radio"
              name="quota-share-placement"
              value="provider-usage"
              checked={placement.surface === "provider-usage"}
              onChange={() => setPlacement({ ...placement, surface: "provider-usage" })}
            />
            Provider Usage
          </label>
        </fieldset>
        {placement.surface === "standalone" && (
          <label className="row">
            <input
              type="checkbox"
              checked={placement.navigation}
              onChange={(event) => setPlacement({ ...placement, navigation: event.target.checked })}
            />
            Left navigation shortcut
          </label>
        )}
        <div className="row">
          <button className={changed ? "primary" : ""} type="submit" disabled={!changed}>
            Apply and reload
          </button>
        </div>
        {placement.surface === "provider-usage" && (
          <small className="qs-placement-help">
            Enable Provider Usage in Installed plugins to see the summary there. If the summary is missing,
            choose Separate Quota Share button and apply the change.
          </small>
        )}
        {error && <small role="alert">BB couldn’t save your display settings.</small>}
      </form>
    </section>
  );
}

export default definePluginApp((app) => {
  importAstraDisplay();
  const { placement, legacyFooterHidden } = readPlacement();
  const standalone = placement.surface === "standalone";
  app.experimental_icons.register({ name: icon, component: BarsIcon });
  app.slots.navPanel({
    id: "dashboard",
    path,
    icon,
    title: "Quota Share",
    component: Panel,
    experimental_hideFromNavigation: !(standalone && placement.navigation),
    experimental_useBadge: standalone ? useNavBadge : undefined,
  });
  app.slots.settingsSection({
    id: "quota-share-settings",
    component: PluginSettings,
  });
  if (!standalone) {
    app.slots.experimental_appOverlay({ id: "provider-usage", component: ProviderUsageOverlay });
  } else {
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
      if (!legacyFooterHidden) disclosure.open();
    }
  }
});
