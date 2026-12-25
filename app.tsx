import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalSidebarFooterDisclosureProps,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadTabProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server.js";
import type { CompactSnapshot, Dashboard } from "./types.js";
import { DashboardView } from "./ui/Dashboard.js";
import { Breakdown, PauseCard, type Act } from "./ui/Usage.js";
import { Styles } from "./ui/Styles.js";
import { count, shortCount, percent, dateTime } from "./ui/format.js";
import { Mini, badge, grouped, priority } from "./ui/Compact.js";
import { ThreadUsage, TurnBreakdown, type ThreadView } from "./ui/ThreadUsage.js";

const path = "quota-share-peers";
type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

// The compact thread surface never fetches other threads or the full ledger.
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
  if (!snap.data || snap.failed) return <Status {...snap} />;
  return (
    <DashboardView
      key={subPath}
      loadHistory={readHistory}
      issueInvite={(target) => rpc.call("issueInvite", target)}
      preview={(subscription, windowId) => rpc.call("preview", { subscription, windowId })}
      startSettings={subPath === "settings"}
      detailId={subPath.startsWith("window/") ? subPath.slice(7) : undefined}
      data={snap.data}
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
function SmallPanel({ dismiss, inline = false }: { dismiss?: () => void; inline?: boolean }) {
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
        initialFold={inline || readFlag(foldKey)}
        saveFold={inline ? undefined : (value) => writeFlag(foldKey, value)}
        refresh={() => void refresh()}
        open={(id) => {
          dismiss?.();
          nav.toPluginPanel(path, id ? { subPath: "window/" + id } : undefined);
        }}
      />
    </div>
  );
}
function Footer({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  return <SmallPanel dismiss={dismiss} />;
}

function Chip({ threadId, toggleRef, onToggle, isExpanded }: ExperimentalThreadContextSegmentProps) {
  const { data, failed } = useSnapshot<ThreadView>(threadId, (rpc) =>
    rpc.call("thread", { threadId, summaryOnly: true }),
  );
  if (!data || failed || (!data.tokens && !data.paused)) return null;
  return (
    <button
      type="button"
      ref={toggleRef}
      onClick={onToggle}
      aria-expanded={isExpanded}
      title={"Quota Share · " + shortCount(data.tokens)}
      style={{
        fontSize: 12,
        padding: "2px 5px",
        cursor: "pointer",
        color: data.paused ? "var(--destructive)" : "var(--muted-foreground)",
      }}
    >
      {data.paused && "Paused · "}
      {shortCount(data.tokens)} tokens
    </button>
  );
}

function ThreadTab({ threadId }: ExperimentalThreadTabProps) {
  const nav = useBbNavigate();
  const snap = useSnapshot<ThreadView>(threadId, (rpc) => rpc.call("thread", { threadId }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!snap.data || snap.failed) return <Status {...snap} />;
  const act: Act = async (action) => {
    if (busy) return;
    setBusy(true);
    try {
      await snap.act(action);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="aqs" lang="en" style={{ height: "100%", overflowY: "auto", padding: 12 }}>
      <Styles />
      {error && (
        <p role="alert" className="danger">
          Check the BB queue.
        </p>
      )}
      <ThreadUsage
        key={threadId}
        data={snap.data}
        busy={busy}
        act={act}
        open={() => nav.toPluginPanel(path)}
      />
      <div className="divide" style={{ marginTop: 12 }}>
        <SmallPanel inline />
      </div>
    </div>
  );
}

function ThreadDetails({ threadId, collapseRef, onToggle }: ExperimentalThreadContextSegmentProps) {
  const nav = useBbNavigate();
  const snap = useSnapshot<ThreadView>(threadId, (rpc) => rpc.call("thread", { threadId }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!snap.data || snap.failed) return <Status {...snap} />;
  const data = snap.data;
  const run: Act = async (action) => {
    setBusy(true);
    try {
      await snap.act(action);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="aqs" lang="en">
      <Styles />
      <div className="box flow">
        <div className="line">
          <h2>Thread · {count(data.tokens)} tokens</h2>
          <div className="row">
            <button type="button" className="compact" onClick={() => nav.toPluginPanel(path)}>
              Quotas
            </button>
            <button type="button" className="compact" ref={collapseRef} onClick={onToggle}>
              Collapse
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="danger">
            Could not resume.
          </p>
        )}
        {data.paused && <PauseCard pause={data.paused} busy={busy} act={run} />}
        {data.periods?.map((p, i) => (
          <div key={i} className="line note">
            <span>{p.label}</span>
            <strong>
              {percent(p.portion, !p.budget)} {p.budget ? "of budget" : "of limit"}
            </strong>
          </div>
        ))}
        <Breakdown models={data.models} />
        <TurnBreakdown {...data} />
      </div>
    </div>
  );
}

function SettingsLink() {
  const nav = useBbNavigate();
  return (
    <div className="aqs">
      <Styles />
      <button type="button" onClick={() => nav.toPluginPanel(path, { subPath: "settings" })}>
        Quotas &amp; Hub
      </button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: icon, component: BarsIcon });
  app.slots.navPanel({
    id: "dashboard",
    path,
    icon,
    title: "Quota Share",
    component: Panel,
    experimental_useBadge: useNavBadge,
  });
  const disclosure = app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "quota-share-footer",
    icon,
    label: "Quota Share",
    component: Footer,
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "quota-share-thread-usage",
    title: "Quota Share",
    tooltip: "Thread usage",
    icon,
    layout: "flush",
    component: ThreadTab,
  });
  app.slots.experimental_threadContextSegment({
    id: "quota",
    group: path,
    title: "Quota Share",
    summary: Chip,
    details: (props) => (props.isExpanded ? <ThreadDetails {...props} /> : null),
  });
  app.slots.settingsSection({
    id: "quota-share-settings",
    title: "Quota Share",
    component: SettingsLink,
    description: "Limits and sync.",
  });
  // Show the new control once. Never repeatedly force open a disclosure
  // after the user closes it or chooses an adjacent BB footer item.
  const seen = path + ".footer.seen";
  if (!readFlag(seen)) {
    writeFlag(seen, true);
    disclosure.open();
  }
});
