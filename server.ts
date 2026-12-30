import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  isVisible,
  guestHue,
  hermesContact,
  hubCurrent,
  type CompactSnapshot,
  type Dashboard,
  type QuotaWindow,
  type SharedWindow,
} from "./types.js";
import { recoverQueuedModels } from "./recovery.js";
import { startCollector } from "./collector.js";
import { displayLabel, Ledger, STALE_MS, subKey, windowKey } from "./ledger.js";
import {
  Peer,
  savedSplit,
  issue,
  split,
  displayName,
  emailLabel,
  inviteTarget,
  issuedInvite,
  hermesId,
  hermesOverview,
  quotaPlan,
  remote,
  roster,
  receipt,
} from "./sync.js";
import { Guard } from "./guard.js";
import { modelPanel, panelReading, withInsights } from "./insights.js";
import { activityReportState, datedSplit, hermesEstimate, panelUsage, waitingPeers } from "./distribution.js";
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
  shareCalibrated: z.boolean().optional(),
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
  z.strictObject({ type: z.literal("hermesQuota"), id: hermesId, subscription: subscriptionId.nullable() }),
  z.strictObject({ type: z.literal("email"), subscription: subscriptionId, email: emailLabel.nullable() }),
  z.strictObject({ type: z.literal("confirmMatches") }),
  z.strictObject({
    type: z.literal("accept"),
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    autoShare: z.boolean().optional(),
  }),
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
    autoShare: z.boolean().optional(),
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
  z.strictObject({ type: z.literal("disconnect"), forgetLocally: z.boolean().optional() }),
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
  partialEstimate: z.boolean().optional(),
  projected: z.boolean().optional(),
  assumedAstra: z.boolean().optional(),
  previousShare: amount.optional(),
  lastSeen: nullable,
  models: z.array(stat.pick({ model: true, tokens: true })),
});
const person = z.object({ member: z.string(), name: z.string(), color: amount.int() });
const appShares = z.object({
  bb: amount,
  desktop: amount,
  hermes: amount.optional(),
  hermesTokens: amount.optional(),
});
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
  localEstimate: amount.max(100).optional(),
  partialLocal: z.boolean().optional(),
  modelEstimate: z.boolean().optional(),
  latestTotal: amount.optional(),
  invitedCap: amount.optional(),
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
  guests: z
    .array(
      z.strictObject({ name: z.string(), hue: amount, tokens: amount, requests: amount, lastSeen: nullable }),
    )
    .optional(),
  guestsCurrent: z.boolean().optional(),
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
        separateEstimates: z.boolean().optional(),
        estimateConflict: z.boolean().optional(),
        ownPartialEstimate: z.boolean().optional(),
        assumedAstra: z.boolean().optional(),
        selfName: z.string().optional(),
        memberTokens: amount.optional(),
        tokenReportState: z.enum(["delayed", "invalid"]).optional(),
        savedAt: amount.optional(),
        previous: z.strictObject({ at: amount, me: amount.optional(), hermes: amount.optional() }).optional(),
        hermesTokens: amount.optional(),
        hermesEstimate: amount.optional(),
        apps: appShares.omit({ hermesTokens: true }).optional(),
        me: nullable,
        peers: z
          .array(
            person
              .pick({ name: true, color: true })
              .extend({
                used: nullable,
                tokens: amount.optional(),
                cap: amount.optional(),
                newActivity: z.boolean().optional(),
                partialEstimate: z.boolean().optional(),
                previousUsed: amount.optional(),
                assumedAstra: z.boolean().optional(),
              })
              .strict(),
          )
          .optional(),
        others: nullable,
      })
      .strict(),
  ),
});
const dashboard = z.object({
  emails: z.record(subscriptionId, emailLabel).optional(),
  keyStored: z.boolean().optional(),
  display: displaySchema.optional(),
  since: amount.optional(),
  windows: z.array(
    windowSummary.extend({
      gapCount: amount.int().optional(),
      remoteUsage: z
        .object({
          estimate: amount.optional(),
          tokens: amount,
          unpriced: z.boolean(),
          awaitingCalibration: z.boolean(),
        })
        .optional(),
      apps: appShares.optional(),
      savedSplit: z
        .object({
          at: amount,
          total: amount.max(100),
          shares: z.array(amount.max(100)),
          counts: z.array(amount).optional(),
          apps: appShares.optional(),
        })
        .optional(),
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
      canMatch: z.boolean().optional(),
      selfName: z.string().optional(),
      catalogV1: z.boolean().optional(),
      withdrawing: z.boolean().optional(),
      contacts: z.array(poolId).optional(),
      roster: roster.optional(),
      remote: remote.optional(),
      receipt: receipt.optional(),
      inviteTargets: z.array(inviteTarget).optional(),
      quotas: z.array(quotaPlan).optional(),
      pools: z.record(z.string(), z.string()).optional(),
      people: z.array(person).optional(),
      admin: z.boolean().optional(),
      hermes: hermesOverview.optional(),
      hermesQuota: z.object({ id: hermesId, subscription: subscriptionId, pool: z.string() }).optional(),
      hermesUnavailable: z.boolean().optional(),
      hermesDownload: z.boolean().optional(),
      error: z.string().nullable(),
    })
    .nullable(),
});
export const rpcContract = defineRpcContract({
  dashboard: { input: z.null(), output: dashboard },
  offer: {
    input: z.strictObject({
      subscription: subscriptionId,
      member: poolId,
      desktop: z.boolean(),
      email: emailLabel.optional(),
    }),
    output: issuedInvite,
  },
  issueInvite: { input: inviteTarget, output: issuedInvite },
  inviteHermes: {
    input: z.strictObject({ name: displayName }),
    output: issuedInvite.extend({ lastSync: nullable }),
  },
  revokeHermes: { input: z.strictObject({ id: hermesId }), output: z.null() },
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

// 0.11.13 could cache a zero for a linked agent that never reported.
// Project a copy for the UI and CLI, leaving the ledger and Guard untouched.
function checkedHermes<T extends QuotaWindow>(w: T, hub: Dashboard["hub"], appsAt?: number): T {
  const binding = hub?.hermesQuota;
  const saved = w.savedSplit;
  const linked = binding && binding.subscription === w.subscription && binding.pool === w.policy.pool;
  // An idle Mac in 0.11.13 could also leave a *member* zero without
  // an app breakdown. The provider can confirm it, an empty period cannot.
  const [owner] = w.members;
  if (
    w.total !== 0 &&
    !w.budget &&
    (owner?.ownerZero || w.remoteUsage?.tokens === 0 || (linked && !w.remoteUsage)) &&
    w.members.length === 1 &&
    owner.member === hub?.member &&
    owner.tokens === 0 &&
    owner.used === 0
  ) {
    w = {
      ...w,
      members: [
        {
          ...owner,
          used: null,
          ...((owner.ownerZero === "confirmed" || w.remoteUsage?.memberZeroConfirmed) && {
            previousShare: 0,
          }),
        },
      ],
      personalUsed: w.personalUsed === 0 ? null : w.personalUsed,
    };
  }
  if (w.apps?.hermes !== 0 && w.remoteUsage?.estimate !== 0 && saved?.apps?.hermes !== 0) return w;
  // A failed period read followed by loss of admin rights can remove
  // the binding while leaving an older split in the ledger.
  const agent = linked ? hub?.hermes?.find((h) => h.id === binding.id) : undefined;
  const view = { ...w };
  // Compare with the actual cached sample. A newer /sync or provider poll
  // can move forward even when /hermes/period fails.
  const measured = (tokens?: number, at?: number, confirmed?: boolean) =>
    (tokens ?? 0) > 0 && (confirmed || (at != null && hermesContact(agent, w.start, at)));
  const confirmed =
    agent &&
    !agent.revoked &&
    measured(w.remoteUsage?.tokens ?? w.apps?.hermesTokens, appsAt, w.remoteUsage?.zeroConfirmed);
  if (!confirmed) {
    if (w.apps?.hermes === 0) {
      view.apps = { ...w.apps };
      delete view.apps.hermes;
    }
    if (w.remoteUsage?.estimate === 0) {
      view.remoteUsage = { ...w.remoteUsage };
      delete view.remoteUsage.estimate;
    }
  }
  if (saved?.apps?.hermes === 0 && !measured(saved.apps.hermesTokens, saved.at, saved.hermesZeroConfirmed)) {
    const { hermes, ...apps } = saved.apps;
    view.savedSplit = { ...saved, apps };
  }
  return view;
}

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
  const panelWindows = (previous: typeof windows = []) => {
    const connection = peer.connection();
    return windows.map((w) => {
      const prior = previous.find((p) => p.id === w.id);
      const aligned = panelReading(ledger, w, prior, connection?.member);
      // Only the two usage views can access the dated split. The CLI, sync,
      // historical accounting and guard continue to receive live windows.
      if (
        connection?.reportsEnabled &&
        w.shared &&
        w.policy.pool &&
        w.end &&
        w.split &&
        !w.inactive &&
        !w.calibrating &&
        !w.budget &&
        w.policy.automatic !== false &&
        w.deviceShare === 100 &&
        w.source !== "calibrated"
      ) {
        const stored = ledger.get<SharedWindow>("hubwin:" + windowKey(w.policy.pool, w.label, w.end));
        const modeled = stored && !connection.error && !connection.hermesUnavailable
          ? modelPanel(ledger, aligned, stored, connection.member, Date.now(), prior)
          : undefined;
        const last = stored && w.split !== "incompatible" && savedSplit(stored, connection.member);
        if (
          last &&
          last.at >= w.start &&
          last.at < w.end &&
          last.shares.length === w.members.length &&
          (w.total == null || w.total >= last.total)
        )
          return { ...(modeled ?? aligned), savedSplit: last };
        if (modeled) return modeled;
      }
      // A prior display snapshot can still carry a split after consent changes.
      // BB rejects undefined properties in RPC responses.
      if (!aligned.savedSplit) return aligned;
      const { savedSplit: omitted, ...live } = aligned;
      return live;
    });
  };
  let displayed = panelWindows();
  guard.refresh(windows);

  const isStale = (w: QuotaWindow, now: number) =>
    w.stale || !w.asOf || now - w.asOf > STALE_MS || (w.end !== null && now >= w.end);
  const hubView = (): Dashboard["hub"] => {
    const c = peer.connection();
    if (!c) return null;
    const {
      names,
      bindings,
      autoPools,
      matchV1,
      legacyPools,
      unmappedLegacy,
      suggestions,
      invitedCaps,
      recentAllocations,
      ...hub
    } = c;
    return {
      ...hub,
      ...(suggestions?.length && { canMatch: true }),
      selfName: peer.selfName(c),
      people: peer.people(windows.flatMap((w) => w.members.map((m) => m.member))),
    };
  };
  // View-only invitations never change the enforced local policy.
  const invitedQuota = (w: QuotaWindow) => {
    if (w.policy.pool || w.source === "budget") return {};
    const c = peer.connection();
    const cap = c?.invitedCaps?.[w.subscription];
    return cap != null && !c?.error && c?.lastSync && Date.now() - c.lastSync < STALE_MS
      ? { invitedCap: cap }
      : {};
  };
  // The rail is always mounted. Read only cached totals and project an
  // explicit allowlist, without copying sessions, user policy or identities.
  const compactSnapshot = (): CompactSnapshot => {
    const now = Date.now();
    const visible = displayed.filter((w) => isVisible(w, display));
    const hub = hubView();
    const guests =
      hub?.admin &&
      hub.hermes
        ?.filter((h) => !h.revoked && h.pendingUntil === null && h.id !== hub.hermesQuota?.id)
        .map(({ id, name, week, lastSeen }) => ({
          name,
          lastSeen,
          hue: guestHue(id),
          requests: week.requests,
          tokens: week.input + week.output + week.cacheRead + week.cacheWrite,
        }));
    return {
      now,
      ...(hub && guests && guests.length > 0 && { guests, guestsCurrent: hubCurrent({ now, error }, hub) }),
      ...(visible.length < windows.length && { hasHidden: true }),
      attention: !!error || !!hub?.error,
      ...(hub?.error
        ? { hubIssue: hub.reachable === false ? ("offline" as const) : ("sync" as const) }
        : hub && !windows.some((w) => w.policy.pool)
          ? { hubIssue: "view" as const }
          : {}),
      paused: guard.paused.length,
      windows: visible.map((row) => {
        const w = checkedHermes(row, hub, row.reportAppsAt);
        const { d, saved } = panelUsage({ w, now, hub });
        const { me, peers, others } = d;
        const reportState = !saved && activityReportState({ w, now, hub });
        const apps = saved ? saved.apps : w.apps;
        const hermes = saved ? undefined : hermesEstimate({ w, now, hub });
        const prior = !saved ? datedSplit({ w, now, hub }) : undefined;
        const historical = prior?.saved;
        const historicalShare = (value: number | undefined, tokens?: number) =>
          value === 0 && (tokens ?? 0) > 0 ? undefined : value;
        const priorMember = prior ? prior.saved.shares[prior.me] : undefined;
        const priorApps = historical?.apps;
        const priorHermes = priorApps?.hermes != null && priorMember != null &&
          Math.abs(priorMember - priorApps.bb - priorApps.desktop - priorApps.hermes) < 1e-8
          ? priorApps.hermes : undefined;
        const previousMe = me == null && prior && priorMember != null
          ? historicalShare(
              Math.max(0, priorMember - (priorHermes ?? 0)),
              Math.max(d.localTokens, w.members[prior.me].tokens, w.remoteUsage?.tokens ?? 0),
            )
          : undefined;
        const previousHermes = apps?.hermes == null && hermes == null && w.remoteUsage
          ? historicalShare(priorHermes, w.remoteUsage.tokens)
          : undefined;
        const previousFor = (member: string, tokens?: number) =>
          historicalShare(historical?.shares[w.members.findIndex((m) => m.member === member)], tokens);
        const people = [
          ...peers.map((p) => {
            const previousUsed = p.used == null ? previousFor(p.member, p.tokens) : undefined;
            return {
              name: p.name,
              color: p.color,
              used: p.used,
              tokens: p.tokens,
              cap: p.cap,
              ...(previousUsed != null && { previousUsed }),
              ...("newActivity" in p && p.newActivity && { newActivity: true }),
              ...(!saved && p.used != null && p.partialEstimate && { partialEstimate: true }),
              ...(!saved && p.used != null && p.assumedAstra && { assumedAstra: true }),
            };
          }),
          ...(saved ? [] : waitingPeers(w, hub)).map(({ member, name, color, used, cap }) => {
            const previousUsed = previousFor(member);
            return { name, color, used, cap, ...(previousUsed != null && { previousUsed }) };
          }),
        ];
        return {
          ...windowSummary.parse(w),
          ...(d.localTokens !== w.tokens && { memberTokens: d.localTokens }),
          ...(reportState && { tokenReportState: reportState }),
          ...(!saved && "separateEstimates" in d && d.separateEstimates && { separateEstimates: true }),
          ...(!saved && "estimateConflict" in d && d.estimateConflict && { estimateConflict: true }),
          ...(!saved && "ownPartialEstimate" in d && d.ownPartialEstimate && { ownPartialEstimate: true }),
          ...("assumedAstra" in d && d.assumedAstra === true && { assumedAstra: true }),
          ...invitedQuota(w),
          ...(w.remoteUsage && { hermesTokens: w.remoteUsage.tokens }),
          ...(hermes != null && { hermesEstimate: hermes }),
          ...(apps &&
            me != null && {
              apps: {
                bb: apps.bb,
                desktop: apps.desktop,
                ...(apps.hermes != null && { hermes: apps.hermes }),
              },
            }),
          ...(saved && {
            savedAt: saved.at,
            total: saved.total,
            ...(w.total != null && w.total !== saved.total && !isStale(w, now) && { latestTotal: w.total }),
          }),
          ...(historical && (previousMe != null || previousHermes != null || people.some((p) => "previousUsed" in p)) && {
            previous: {
              at: historical.at,
              ...(previousMe != null && { me: previousMe }),
              ...(previousHermes != null && { hermes: previousHermes }),
            },
          }),
          ...(hub?.selfName && hub.selfName !== "Me" && { selfName: hub.selfName }),
          label: displayLabel(w.label),
          stale: isStale(w, now),
          action: w.policy.action ?? "wait",
          partial:
            !!w.partialLocal ||
            w.members.some((m) => m.projected || m.partialEstimate) ||
            !!w.incomplete ||
            (!!w.mac && w.mac.status !== "ready"),
          budgetWeighted: w.policy.unit === "weighted",
          estimated: !!w.modelEstimate || w.localEstimate != null || w.estimate?.reliable === false,
          ...(people.length && { peers: people }),
          me,
          others,
        };
      }),
    };
  };
  const snapshot = (view = displayed, hub = hubView()): Dashboard => ({
    display,
    ...(peer.emails.size && { emails: Object.fromEntries(peer.emails) }),
    since,
    windows: view.map(
      ({
        group,
        contributions,
        minimum,
        personalMinimum,
        reported,
        reportRate,
        reportApps,
        reportAppsAt,
        meterCosts,
        verifiedCosts,
        localPortions,
        waitingAlone,
        ...w
      }) => ({
        ...checkedHermes(w, hub, reportAppsAt),
        ...invitedQuota(w),
        label: displayLabel(w.label),
        stale: isStale(w, Date.now()),
      }),
    ),
    paused: guard.paused,
    unassigned: ledger.unassigned(),
    hub,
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
  registerCli(
    bb,
    ledger,
    () => snapshot(windows),
    () => snapshot(),
  );
  const recompute = (stage = false, learn = false) => {
    if (disposed) return;
    const previous = windows.filter((w) => w.blocked);
    windows = evaluate(learn, windows);
    displayed = panelWindows(displayed);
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
  let initialSync = true;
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
        if (initialSync && !disposed && !busy && peer.connection()) {
          initialSync = false;
          void peer
            .sync()
            .then(() => recompute())
            .catch(() => bb.log.debug("Quota Share: initial sync deferred"));
        }
      },
      accountLabel(meta, email) {
        const parsed = emailLabel.safeParse(email);
        if (parsed.success) peer.emails.set(subKey(meta), parsed.data);
        else peer.emails.delete(subKey(meta));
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
      offer: async (input, ctx) => {
        clientOnly(ctx);
        if (disposed || busy) throw Error("Operation in progress.");
        busy = true;
        try {
          return await peer.offer(input.subscription, input.member, input.desktop, input.email);
        } finally {
          busy = false;
          recompute();
        }
      },
      inviteHermes: async ({ name }, ctx) => {
        clientOnly(ctx);
        if (disposed || busy) throw Error("Operation in progress.");
        busy = true;
        try {
          return await peer.inviteHermes(name);
        } finally {
          busy = false;
          notify();
        }
      },
      revokeHermes: async ({ id }, ctx) => {
        clientOnly(ctx);
        if (disposed || busy) throw Error("Operation in progress.");
        busy = true;
        try {
          await peer.revokeHermes(id);
          recompute();
          return null;
        } finally {
          busy = false;
          notify();
        }
      },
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
          periods: displayed.flatMap((w) => {
            if (
              isStale(w, Date.now()) ||
              w.incomplete ||
              (w.source === "unknown" && !w.modelEstimate && !w.localEstimate)
            )
              return [];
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
            case "accept":
              await peer.accept(input.code, input.autoShare);
              break;
            case "confirmMatches":
              peer.confirmMatches();
              break;
            case "email":
              peer.shareEmail(input.subscription, input.email);
              break;
            case "hermesQuota":
              peer.bindHermes(input.id, input.subscription);
              // Never reuse a prior panel's app breakdown for the new agent.
              displayed = [];
              windows = windows.map((w) => {
                if (!w.apps && !w.remoteUsage) return w;
                const { apps, localEstimate, remoteUsage, ...rest } = w;
                return rest;
              });
              break;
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
              if (
                next.pool &&
                next.pool !== sub.policy.pool &&
                hub?.catalogV1 &&
                !hub.roster?.some((r) => r.pool === next.pool && (!r.provider || r.provider === sub.provider))
              )
                throw Error("Choose an available subscription for this provider.");
              if (input.caps) {
                // The Hub owns shared quotas. Save there first, then keep the
                // same number locally for the time before the next sync.
                if (!hub || !next.pool) throw Error("Share this subscription first.");
                await peer.setQuota(next.pool, input.caps);
                next.personal = Math.max(1, input.caps[hub.member] ?? next.personal);
              }
              peer.invalidate();
              ledger.configure(input.subscription, next, input.simple);
              if (sub.policy.pool !== next.pool) ledger.set("email:" + input.subscription, undefined);
              if (sub.policy.pool && !next.pool) peer.rememberPool(input.subscription, sub.policy.pool);
              if (next.includeDesktop) await refresh();
              break;
            }
            case "join": {
              if (input.autoShare !== undefined) {
                await peer.join(input.url, input.invite, input.pools, input.autoShare);
                break;
              }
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
              await peer.join(input.url, input.invite, input.pools, input.share === undefined);
              for (const { key, policy } of share) ledger.configure(key, policy);
              if (share.length) peer.setReports(true);
              if (share.some((s) => s.policy.includeDesktop)) await refresh();
              break;
            }
            // A private label. Nothing to recompute or send.
            case "rename": {
              const current = hubView();
              const found = current
                ? [
                    ...(current.people ?? []),
                    { member: current.member, name: current.selfName ?? "Me", color: 0 },
                  ]
                : [];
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
              try {
                await peer.disconnect(input.forgetLocally);
              } catch (error) {
                notify();
                throw error;
              }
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
