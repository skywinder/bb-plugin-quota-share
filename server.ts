import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { isVisible, type CompactSnapshot, type Dashboard, type QuotaWindow } from "./types.js";
import { recoverQueuedModels } from "./recovery.js";
import { startCollector } from "./collector.js";
import { displayLabel, Ledger, STALE_MS, subKey } from "./ledger.js";
import {
  Peer,
  issue,
  split,
  displayName,
  inviteTarget,
  issuedInvite,
  quotaPlan,
  remote,
  roster,
  receipt,
} from "./sync.js";
import { Guard } from "./guard.js";
import { withInsights } from "./insights.js";
import { distribution } from "./distribution.js";
import { history } from "./history.js";
import { previewBeforeInstall } from "./preinstall.js";
import { registerCli } from "./cli.js";

const percent = z
  .number()
  .min(1)
  .max(100)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-8);
const threadId = z.string().min(1).max(256);
const budget = z.number().int().positive().max(1e12);
const weight = z.number().min(0.001).max(1000);
const policy = z.strictObject({
  personal: percent,
  device: percent,
  enabled: z.boolean(),
  action: z.enum(["wait", "reject", "notify"]).optional(),
  unit: z.enum(["tokens", "weighted"]).optional(),
  modelWeights: z
    .record(
      z
        .string()
        .regex(/^[a-z0-9][a-z0-9._:/-]{0,95}$/)
        .refine((k) => !["constructor", "prototype", "unknown", "auto", "default"].includes(k)),
      z.strictObject({
        input: weight,
        output: weight,
        cacheRead: z.number().min(0).max(1000),
        cacheWrite: z.number().min(0).max(1000),
      }),
    )
    .refine((x) => Object.keys(x).length <= 64)
    .optional(),
  includeDesktop: z.boolean().optional(),
  shareDesktop: z.boolean().optional(),
  automatic: z.boolean().optional(),
  autoPause: z.enum(["never", "observed", "always"]).optional(),
  warnAt: z.number().int().min(1).max(100).optional(),
  stopActive: z.boolean().optional(),
  stopGrace: z.number().min(0).max(100).optional(),
  allowCompact: z.boolean().optional(),
  budget: budget.nullable(),
  budgets: z.record(z.string().regex(/^[a-f0-9]{32}$/), budget).optional(),
  weights: z
    .strictObject({
      input: weight,
      output: weight,
      cacheRead: weight,
      cacheWrite: weight,
    })
    .optional(),
  pool: z
    .string()
    .trim()
    .regex(/^([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})?$/),
});
const subscriptionId = z.string().regex(/^[a-f0-9]{32}$/);
const poolId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const displaySchema = z.strictObject({
  sharedOnly: z.boolean(),
  hidden: z.array(subscriptionId),
});
const action = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("visibility"),
    subscription: subscriptionId,
    visible: z.boolean(),
  }),
  z.strictObject({ type: z.literal("reports"), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("sharedOnly"), enabled: z.boolean() }),
  z.strictObject({
    type: z.literal("save"),
    subscription: z.string().min(1),
    policy,
    caps: quotaPlan.shape.caps.optional(),
    simple: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("join"),
    url: z.string().trim().max(400),
    invite: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{43}$/),
    pools: z.record(poolId, poolId).optional(),
    share: z.array(subscriptionId).max(32).optional(),
    desktop: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("rename"),
    member: poolId,
    name: z.union([displayName, z.string().trim().length(0)]),
  }),
  z.strictObject({
    type: z.literal("addPerson"),
    name: displayName,
    cap: percent,
    pools: z.array(poolId).min(1).max(32),
  }),
  z.strictObject({ type: z.literal("removePerson"), member: poolId }),
  z.strictObject({ type: z.literal("continue"), threadId }),
  z.strictObject({
    type: z.literal("calibrate"),
    id: z.string().min(1),
    mode: z.enum(["start", "finish", "cancel"]),
  }),
  z.strictObject({ type: z.literal("disconnect") }),
  z.strictObject({ type: z.literal("refresh") }),
  z.strictObject({ type: z.literal("checkHub") }),
]);
const amount = z.number().nonnegative();
const nullable = amount.nullable();
const stat = z.object({
  portion: amount.optional(),
  weighted: amount.optional(),
  model: z.string(),
  tokens: amount,
  input: amount,
  output: amount,
  cacheRead: amount,
  cacheWrite: amount,
  reasoning: amount,
});
const session = stat.extend({
  origin: z.enum(["desktop", "bb-history"]).optional(),
  eventCount: amount.optional(),
  threadId,
  session: z.string().optional(),
  title: z.string(),
  last: amount,
});
const paused = z.object({
  threadId,
  title: z.string(),
  reason: z.string(),
  state: z.enum(["queued", "stopping", "stopped", "pending", "unconfirmed"]),
  count: amount,
});
const member = z.object({
  member: z.string(),
  cap: amount,
  tokens: amount,
  used: nullable,
  independent: amount.optional(),
  previousShare: amount.optional(),
  lastSeen: nullable,
  models: z.array(stat.pick({ model: true, tokens: true })),
});
const person = z.object({ member: z.string(), name: z.string(), color: amount.int() });
const windowSummary = z.object({
  id: z.string(),
  subscription: z.string(),
  provider: z.string(),
  label: z.string(),
  start: z.number(),
  end: nullable,
  asOf: nullable,
  stale: z.boolean(),
  approximateStart: z.boolean().optional(),
  incomplete: z.boolean().optional(),
  total: nullable,
  used: nullable,
  personalUsed: nullable,
  cap: amount,
  allowance: amount,
  source: z.enum(["calibrated", "budget", "unknown", "automatic"]),
  tokens: amount,
  blocked: z.boolean(),
  warning: z.boolean().optional(),
  shared: z.boolean(),
  split: split.optional(),
});
const compact = z.strictObject({
  hasHidden: z.boolean().optional(),
  now: amount,
  attention: z.boolean(),
  hubIssue: z.enum(["offline", "sync", "view"]).optional(),
  paused: amount.int(),
  windows: z.array(
    windowSummary
      .extend({
        action: z.enum(["wait", "reject", "notify"]),
        partial: z.boolean(),
        budgetWeighted: z.boolean(),
        estimated: z.boolean(),
        me: nullable,
        peers: z
          .array(
            person
              .pick({ name: true, color: true })
              .extend({ used: nullable, tokens: amount.optional(), cap: amount.optional() })
              .strict(),
          )
          .optional(),
        others: nullable,
      })
      .strict(),
  ),
});
const dashboard = z.object({
  keyStored: z.boolean().optional(),
  display: displaySchema.optional(),
  since: amount.optional(),
  windows: z.array(
    windowSummary.extend({
      inactive: z.boolean().optional(),
      host: z.string(),
      account: z.string().nullable(),
      budgetKey: z.string().optional(),
      budget: budget.nullable().optional(),
      policy,
      mac: z
        .object({
          bbTokens: amount,
          desktopTokens: amount,
          bbUsed: nullable,
          desktopUsed: nullable,
          beforeInstall: amount,
          matchedTokens: amount,
          reviewTokens: amount,
          skipped: amount,
          skippedTokens: amount.optional(),
          counterGaps: amount.optional(),
          duplicates: amount,
          checkedAt: nullable,
          status: z.enum(["ready", "partial", "pending", "unavailable"]),
        })
        .optional(),
      deviceShare: amount,
      members: z.array(member),
      weighted: amount.optional(),
      estimate: z
        .object({
          unitsPerPoint: amount.optional(),
          method: z.enum(["plan", "observed"]),
          samples: amount,
          points: amount,
          reliable: z.boolean(),
        })
        .optional(),
      personalForecast: z.object({ perHour: amount, projected: amount, exhaustion: nullable }).optional(),
      forecast: z.object({ perHour: amount, projected: amount, exhaustion: nullable }).optional(),
      models: z.array(stat),
      sessions: z.array(session),
      calibrating: z.boolean(),
    }),
  ),
  paused: z.array(paused),
  unassigned: amount,
  now: amount,
  error: z.string().nullable(),
  hub: z
    .object({
      url: z.string(),
      member: z.string(),
      device: z.string(),
      lastSync: nullable,
      checkedAt: amount.optional(),
      reachable: z.boolean().optional(),
      probe: z.object({ at: amount, error: z.string().nullable() }).optional(),
      issue: issue.optional(),
      keyStatus: z.enum(["accepted", "missing", "rejected", "unverified"]).optional(),
      weightedV1: z.boolean().optional(),
      reportsEnabled: z.boolean().optional(),
      roster: roster.optional(),
      remote: remote.optional(),
      receipt: receipt.optional(),
      inviteTargets: z.array(inviteTarget).optional(),
      quotas: z.array(quotaPlan).optional(),
      pools: z.record(z.string(), z.string()).optional(),
      people: z.array(person).optional(),
      admin: z.boolean().optional(),
      error: z.string().nullable(),
    })
    .nullable(),
});
export const rpcContract = defineRpcContract({
  dashboard: { input: z.null(), output: dashboard },
  issueInvite: { input: inviteTarget, output: issuedInvite },
  compact: { input: z.null(), output: compact },
  preview: {
    input: z.strictObject({
      subscription: z.string().regex(/^[a-f0-9]{32}$/),
      windowId: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .optional(),
    }),
    output: z.object({
      start: amount,
      end: amount,
      tokens: amount,
      events: amount,
      threads: amount,
      truncated: z.boolean(),
      models: z.array(stat),
    }),
  },
  history: {
    input: z.strictObject({
      subscription: z.string().regex(/^[a-f0-9]{32}$/),
      period: z.enum(["7d", "30d"]),
    }),
    output: z.object({
      start: amount,
      end: amount,
      since: amount,
      tokens: amount,
      incomplete: z.boolean(),
      sessions: z.array(session),
      models: z.array(stat),
      days: z.array(z.object({ start: amount, tokens: amount })),
    }),
  },
  thread: {
    input: z.strictObject({ threadId, summaryOnly: z.boolean().optional() }),
    output: z.object({
      tokens: amount,
      models: z.array(stat),
      turns: z
        .array(
          z.object({
            at: amount,
            tokens: amount,
            models: z.array(stat.pick({ model: true, tokens: true })),
          }),
        )
        .max(200)
        .optional(),
      turnCount: amount.optional(),
      unlinkedTokens: amount.optional(),
      paused: paused.nullable(),
      periods: z.array(z.object({ label: z.string(), portion: amount, budget: z.boolean() })),
    }),
  },
  action: { input: action, output: dashboard },
});
export default async function plugin(bb: BbPluginApi) {
  const secrets = bb.settings.define({
    syncKey: {
      type: "string",
      secret: true,
      label: "Saved device key · managed by Quota Share",
      description:
        "Set means stored. Open Quota Share → Settings to redeem an invite or verify your connection. Do not paste a code here.",
    },
  });
  const ledger = new Ledger(bb.storage.database());
  let display = displaySchema.safeParse(ledger.get("display")).data ?? {
    sharedOnly: false,
    hidden: [],
  };
  const peer = new Peer(ledger, {
    read: async () => (await secrets.get()).syncKey ?? "",
    write: async (secret) => {
      await secrets.experimental_set({ syncKey: secret });
    },
  });
  let disposed = false,
    busy = false,
    notice: ReturnType<typeof setTimeout> | undefined;
  const notify = () => {
    if (disposed || notice) return;
    notice = setTimeout(() => {
      notice = undefined;
      if (!disposed) bb.realtime.publish("quota-changed", { at: Date.now() });
    }, 180);
  };
  const guard = new Guard(bb, ledger, notify);
  let error: string | null = null;
  let since: number | undefined;
  const evaluate = (learn = false, prior: ReturnType<Ledger["windows"]> = []) =>
    ledger.windows(Date.now(), peer.connection()?.member).map((w) =>
      withInsights(
        ledger,
        w,
        learn,
        prior.find((p) => p.id === w.id),
        since,
      ),
    );
  let windows = evaluate();
  guard.refresh(windows);

  const isStale = (w: QuotaWindow, now: number) =>
    w.stale || !w.asOf || now - w.asOf > STALE_MS || (w.end !== null && now >= w.end);
  const hubView = (): Dashboard["hub"] => {
    const c = peer.connection();
    if (!c) return null;
    const { names, ...hub } = c;
    return { ...hub, people: peer.people(windows.flatMap((w) => w.members.map((m) => m.member))) };
  };
  // The rail is always mounted. Read only cached totals and project an
  // explicit allowlist, without copying sessions, user policy or identities.
  const compactSnapshot = (): CompactSnapshot => {
    const now = Date.now();
    const visible = windows.filter((w) => isVisible(w, display));
    const hub = hubView();
    return {
      now,
      ...(visible.length < windows.length && { hasHidden: true }),
      attention: !!error || !!hub?.error,
      ...(hub?.error
        ? { hubIssue: hub.reachable === false ? ("offline" as const) : ("sync" as const) }
        : hub && !windows.some((w) => w.policy.pool)
          ? { hubIssue: "view" as const }
          : {}),
      paused: guard.paused.length,
      windows: visible.map((w) => {
        const { me, peers, others } = distribution({ w, now, hub });
        return {
          ...windowSummary.parse(w),
          label: displayLabel(w.label),
          stale: isStale(w, now),
          action: w.policy.action ?? "wait",
          partial: !!w.incomplete || (!!w.mac && w.mac.status !== "ready"),
          budgetWeighted: w.policy.unit === "weighted",
          estimated: w.estimate?.reliable === false,
          ...(peers.length && {
            peers: peers.map(({ name, color, used, tokens, cap }) => ({
              name,
              color,
              used,
              tokens,
              cap,
            })),
          }),
          me,
          others,
        };
      }),
    };
  };
  const snapshot = (): Dashboard => ({
    display,
    since,
    windows: windows.map(
      ({ group, contributions, minimum, personalMinimum, reported, reportRate, ...w }) => ({
        ...w,
        label: displayLabel(w.label),
        stale: isStale(w, Date.now()),
      }),
    ),
    paused: guard.paused,
    unassigned: ledger.unassigned(),
    hub: hubView(),
    now: Date.now(),
    error,
  });
  // Display choices stay local. They never restage Hub records or change dispatch.
  function saveDisplay(next: NonNullable<Dashboard["display"]>) {
    ledger.set("display", next);
    display = next;
    notify();
    return snapshot();
  }
  registerCli(bb, ledger, snapshot);
  const recompute = (stage = false, learn = false) => {
    if (disposed) return;
    const previous = windows.filter((w) => w.blocked);
    windows = evaluate(learn, windows);
    guard.refresh(windows);
    if (stage) peer.stage(windows);
    if (
      previous.some(
        (old) =>
          !windows.some(
            (w) =>
              w.id === old.id &&
              w.blocked &&
              w.policy.action === old.policy.action &&
              w.policy.allowCompact === old.policy.allowCompact,
          ),
      )
    ) {
      void bb.experimental_hooks
        .recheck("message.dispatch")
        .catch(() => bb.log.debug("Quota Share: recheck deferred"));
    }
    notify();
  };
  const collector = startCollector(
    bb,
    {
      async prepare(signal) {
        try {
          await recoverQueuedModels(bb, ledger, signal);
        } catch {
          if (!signal.aborted) bb.log.debug("Quota Share: cannot confirm historical turn models");
        }
      },
      async reconciled(complete) {
        await ledger.desktop.refresh();
        recompute(false, complete);
      },
      limits(data) {
        if (!disposed) {
          ledger.limits(data);
          recompute();
        }
      },
      usage(e) {
        if (disposed || !ledger.ingest(e)) return;
        recompute(true);
        void guard.onUsage(e).catch(() => bb.log.debug("Quota Share: stop unconfirmed"));
      },
      finished(threadId, turnId) {
        if (!disposed) guard.finished(threadId, turnId);
      },
    },
    (meta) => !!ledger.find(subKey(meta))?.policy.includeDesktop,
  );
  since = (ledger.db.prepare("SELECT installed FROM qs_scan_meta WHERE id=1").get() as { installed: number })
    .installed;
  bb.experimental_hooks.on("message.dispatch", (ctx) => guard.dispatch(ctx));
  const refresh = async () => {
    try {
      await collector.refresh();
      error = null;
    } catch {
      error = "Refresh incomplete. Check BB.";
    }
  };
  function clientOnly(ctx: { experimental_caller: { kind: string } }) {
    if (ctx.experimental_caller.kind !== "client")
      throw Error("Private data cannot be accessed by another plugin.");
  }
  bb.rpc.register(
    rpcContract,
    {
      compact: (_, ctx) => {
        clientOnly(ctx);
        return compactSnapshot();
      },
      // Never place the one-time code in a dashboard, published event or CLI result.
      issueInvite: async (target, ctx) => {
        clientOnly(ctx);
        if (disposed || busy) throw Error("Operation in progress.");
        busy = true;
        try {
          const invite = await peer.issueInvite(target);
          notify();
          return invite;
        } finally {
          busy = false;
        }
      },
      dashboard: async (_, ctx) => {
        clientOnly(ctx);
        const key = await peer.keyState().catch(() => null);
        const view = snapshot();
        if (view.hub?.keyStatus === "accepted" && !key?.verified) view.hub.keyStatus = "unverified";
        return { ...view, ...(key && { keyStored: key.stored }) };
      },
      preview: ({ subscription, windowId }, ctx) => {
        clientOnly(ctx);
        if (!ledger.find(subscription)) throw Error("Subscription not found");
        return previewBeforeInstall(bb, ledger, subscription, Date.now(), windowId);
      },
      history: ({ subscription, period }, ctx) => {
        clientOnly(ctx);
        if (!ledger.find(subscription)) throw Error("Subscription not found");
        return history(ledger, subscription, period);
      },
      thread: ({ threadId, summaryOnly }, ctx) => {
        clientOnly(ctx);
        return {
          ...ledger.thread(threadId, summaryOnly),
          periods: windows.flatMap((w) => {
            if (w.stale || w.incomplete || w.source === "unknown") return [];
            const sessions = w.sessions.filter((row) => !row.origin && row.threadId === threadId);
            if (!sessions.length || sessions.some((row) => row.portion === undefined)) return [];
            return [
              {
                label: w.provider + " · " + displayLabel(w.label),
                portion: sessions.reduce((n, s) => n + s.portion!, 0),
                budget: w.source === "budget",
              },
            ];
          }),
          paused: guard.paused.find((p) => p.threadId === threadId) ?? null,
        };
      },
      action: async (input, ctx) => {
        clientOnly(ctx);
        if (busy) throw Error("Operation in progress.");
        busy = true;
        try {
          switch (input.type) {
            case "reports":
              peer.setReports(input.enabled);
              break;
            case "sharedOnly":
              return saveDisplay({ ...display, sharedOnly: input.enabled });
            case "visibility": {
              if (!ledger.find(input.subscription)) throw Error("Subscription not found");
              const hidden = new Set(display.hidden);
              if (input.visible) hidden.delete(input.subscription);
              else hidden.add(input.subscription);
              return saveDisplay({ ...display, hidden: [...hidden] });
            }
            case "save": {
              const hub = peer.connection();
              const sub = ledger.find(input.subscription);
              if (!sub) throw Error("Subscription not found");
              if (input.policy.pool && !hub) throw Error("Connect Hub first.");
              const next = { ...input.policy };
              if (input.caps) {
                // The Hub owns shared quotas. Save there first, then keep the
                // same number locally for the time before the next sync.
                if (!hub || !next.pool) throw Error("Share this subscription first.");
                await peer.setQuota(next.pool, input.caps);
                next.personal = Math.max(1, input.caps[hub.member] ?? next.personal);
              }
              peer.invalidate();
              ledger.configure(input.subscription, next, input.simple);
              if (!sub.policy.pool && next.pool && hub?.reportsEnabled === undefined) peer.setReports(true);
              if (sub.policy.pool && !next.pool) peer.rememberPool(input.subscription, sub.policy.pool);
              if (next.includeDesktop) await refresh();
              break;
            }
            case "join": {
              // Check every choice before spending the one-time code.
              const share = (input.share ?? []).map((key) => {
                const sub = ledger.find(key);
                const pool = sub && input.pools?.[sub.provider];
                const desktop =
                  sub?.provider === "codex"
                    ? (input.desktop ?? !!sub.policy.includeDesktop)
                    : !!sub?.policy.includeDesktop;
                if (
                  !sub ||
                  !pool ||
                  sub.policy.pool ||
                  (desktop && !sub.account) ||
                  ledger.subscriptions().some((s) => s.policy.pool === pool)
                )
                  throw Error("Your link still works. Refresh and check what to share.");
                return {
                  key,
                  policy: { ...sub.policy, pool, includeDesktop: desktop, shareDesktop: desktop },
                };
              });
              if (new Set(share.map((s) => s.policy.pool)).size !== share.length)
                throw Error("Your link still works. Refresh and check what to share.");
              await peer.join(input.url, input.invite, input.pools);
              for (const { key, policy } of share) ledger.configure(key, policy);
              if (share.length) peer.setReports(true);
              if (share.some((s) => s.policy.includeDesktop)) await refresh();
              break;
            }
            // A private label. Nothing to recompute or send.
            case "rename": {
              const found = hubView()?.people ?? [];
              const person = found.find((p) => p.member === input.member);
              if (!person) throw Error("Refresh and try again.");
              if (found.some((p) => p !== person && p.name.toLowerCase() === input.name.toLowerCase()))
                throw Error("Someone else already has this name.");
              peer.rename(person, input.name);
              notify();
              return snapshot();
            }
            case "addPerson":
              await peer.addPerson(input.name, input.cap, [...new Set(input.pools)]);
              break;
            case "removePerson":
              await peer.removePerson(input.member);
              break;
            case "disconnect":
              await peer.disconnect();
              break;
            case "checkHub":
              await refresh();
              await peer.checkHub();
              recompute();
              return snapshot();
            case "refresh":
              await refresh();
              break;
            case "continue":
              await guard.resume(input.threadId);
              return snapshot();
            case "calibrate":
              if (input.mode !== "cancel") {
                await refresh();
                if (error) throw Error(error);
                await peer.sync();
              }
              ledger.calibrate(input.id, input.mode);
              break;
          }
          recompute(true);
          await peer.sync();
          recompute();
          return snapshot();
        } finally {
          busy = false;
        }
      },
    },
    { experimental_discoverable: false },
  );
  // Reconciliation is independent of dispatch. URL and bearer token never enter thread state.
  const beat = setInterval(() => {
    if (!busy && !disposed)
      void peer
        .sync()
        .then(() => recompute())
        .catch(() => bb.log.debug("Quota Share: check deferred"));
  }, 30_000);
  bb.onDispose(() => {
    disposed = true;
    peer.invalidate();
    guard.dispose();
    collector.dispose();
    ledger.desktop.dispose();
    clearInterval(beat);
    if (notice) clearTimeout(notice);
  });
}
