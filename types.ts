export type UsageEvent = {
  id: string;
  at: number;
  threadId: string;
  session?: string;
  turnId?: string;
  title?: string;
  provider: string;
  host: string;
  account: string | null;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  tokens: number;
  ambiguous?: boolean;
  incomplete?: boolean;
  // Only for marking an affected subscription as incomplete, never for charging.
  gapAccount?: string | null;
};
export type Limits = {
  planLabel?: string | null;
  inactive?: boolean;
  provider: string;
  host: string;
  account: string | null;
  at: number;
  windows: {
    label: string;
    used: number;
    end: number | null;
    model?: string;
  }[];
};
export type CollectorSink = {
  accountLabel?: (meta: Pick<Limits, "host" | "account" | "provider">, email: string | null) => void;
  prepare?: (signal: AbortSignal) => Promise<void>;
  reconciled?: (complete: boolean) => void | Promise<void>;
  usage: (event: UsageEvent) => void;
  flush?: () => void;
  limits: (event: Limits) => void;
  finished: (threadId: string, turnId?: string) => void;
};
export const reasons = [
  "no-windows",
  "share-off",
  "no-reset",
  "idle",
  "consent",
  "changed",
  "unspecified",
] as const;
export type UploadIssue = (typeof reasons)[number];
export const splits = ["waiting", "incompatible", "partial", "weighted"] as const;
export type Split = (typeof splits)[number];
export type Member = {
  // Kept only in the local window. Never used as a live share or grant.
  lastEstimate?: { at: number; total: number; used: number; partial?: boolean };
  independent?: number;
  partialEstimate?: boolean;
  projected?: boolean;
  assumedAstra?: boolean;
  overMeter?: boolean;
  previousShare?: number;
  // Local provenance of an idle owner's cached report after unlinking.
  // A new receipt replaces the row. Never used to compute an allowance.
  ownerZero?: "pending" | "confirmed";
  member: string;
  cap: number;
  tokens: number;
  used: number | null;
  models: { model: string; tokens: number }[];
  lastSeen: number | null;
};
// Ordered like the matching Hub roster. For display only.
export type AppShares = { bb: number; desktop: number; hermes?: number; hermesTokens?: number };
export type SavedSplit = {
  activity?: { hermes?: number };
  at: number;
  total: number;
  shares: number[];
  counts?: number[];
  apps?: AppShares;
  // Local evidence for this reading, even after the roster heartbeat advances.
  hermesZeroConfirmed?: true;
};
export type RemoteUsage = {
  estimate?: number;
  // Independent display estimate, never included in a member report.
  preview?: { start: number; at: number; total: number; local: number; hermes: number; byPlan?: boolean };
  // Local evidence from the period request, independent of later syncs.
  zeroConfirmed?: true;
  // The provider confirmed an idle member, even though the agent's
  // individual share was unknown. Keep it only as a dated report.
  memberZeroConfirmed?: true;
  tokens: number;
  unpriced: boolean;
  awaitingCalibration: boolean;
};
export type SharedWindow = {
  lastActivity?: SavedSplit;
  activity?: { start: number; at: number; meter: number; shares: number[]; observed: number; proxy: boolean; hermes?: number };
  remoteUsage?: RemoteUsage;
  apps?: AppShares;
  appsAt?: number;
  savedSplit?: SavedSplit;
  reading?: number;
  rate?: number;
  split?: Split;
  pool: string;
  window: string;
  end: number;
  members: Member[];
  cap: number;
  deviceShare: number;
  allowance: number;
  version: number;
};
export type SharedRecord = {
  pool: string;
  window: string;
  end: number;
  model: string;
  seq: number;
  tokens: number;
  used: number | null;
};
// A pool is set by an exact invitation match or a manual choice.
export type Policy = {
  pool: string;
  personal: number;
  device: number;
  enabled: boolean;
  budget: number | null;
  budgets?: Record<string, number>;
  unit?: "tokens" | "weighted";
  modelWeights?: Record<string, import("./weights.js").Rates>;
  action?: "wait" | "reject" | "notify";
  includeDesktop?: boolean;
  shareDesktop?: boolean;
  shareCalibrated?: boolean;
  automatic?: boolean;
  autoPause?: "observed" | "never" | "always";
  warnAt?: number;
  stopActive?: boolean;
  stopGrace?: number;
  allowCompact?: boolean;
  weights?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
};
export type Stat = {
  portion?: number;
  weighted?: number;
  model: string;
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
};
export type Session = Stat & {
  origin?: "desktop" | "bb-history";
  eventCount?: number;
  threadId: string;
  session?: string;
  title: string;
  last: number;
};
export type MacUsage = {
  bbTokens: number;
  desktopTokens: number;
  bbUsed: number | null;
  desktopUsed: number | null;
  beforeInstall: number;
  matchedTokens: number;
  reviewTokens: number;
  skipped: number;
  skippedTokens?: number;
  counterGaps?: number;
  inheritedGaps?: number;
  duplicates: number;
  checkedAt: number | null;
  status: "ready" | "pending" | "partial" | "unavailable";
};
export type QuotaWindow = {
  invitedCap?: number;
  // Panel-only breakdown from the last aligned Codex sample.
  modelEstimate?: boolean;
  activityEstimate?: { observed: number; proxy: boolean };
  latestTotal?: number;
  remoteUsage?: RemoteUsage;
  apps?: AppShares;
  savedSplit?: SavedSplit;
  mac?: MacUsage;
  id: string;
  subscription: string;
  provider: string;
  host: string;
  account: string | null;
  label: string;
  start: number;
  end: number | null;
  asOf: number | null;
  stale: boolean;
  inactive?: boolean;
  approximateStart?: boolean;
  incomplete?: boolean;
  gapCount?: number;
  budgetKey?: string;
  budget?: number | null;
  policy: Policy;
  total: number | null;
  used: number | null;
  personalUsed: number | null;
  cap: number;
  deviceShare: number;
  allowance: number;
  members: Member[];
  source: "calibrated" | "budget" | "unknown" | "automatic";
  weighted?: number;
  estimate?: {
    unitsPerPoint?: number;
    method: "plan" | "observed";
    samples: number;
    points: number;
    reliable: boolean;
  };
  // Display only, never reported or used for enforcement.
  localEstimate?: number;
  partialLocal?: boolean;
  warning?: boolean;
  tokens: number;
  blocked: boolean;
  models: Stat[];
  sessions: Session[];
  calibrating: boolean;
  shared: boolean;
  split?: Split;
};
// total = usage% provider; used = this device pp consumed; personalUsed = member pp;
// cap = member pp limit; allowance = device pp ceiling; budget = tokens or weighted units for 100% of the local target.
// source budget is a local token budget, NOT the percentage billed by the provider.
export type Pause = {
  threadId: string;
  title: string;
  reason: string;
  state: "queued" | "stopping" | "stopped" | "pending" | "unconfirmed";
  count: number;
};
export type InviteTarget = {
  member: string;
  device: string;
  paired: boolean;
  pendingUntil: number | null;
};
// Another member as this BB shows them. The name can be a private label, and the
// color slot stays with the person when others come and go.
export type Person = { member: string; name: string; color: number };
export type IssuedInvite = { code: string; expiresAt: number };
export type Offer = (input: {
  subscription: string;
  member: string;
  email?: string;
  desktop: boolean;
}) => Promise<IssuedInvite>;
export type HermesCounters = {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
};
// Keep a guest's marker stable across renames, sorting and refreshes.
// Warm hues distinguish remote profiles from local teal and the first peer.
export function guestHue(id: string) {
  let seed = 0;
  for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return (330 + (seed % 74)) % 360;
}
export type HermesInstance = {
  id: string;
  name: string;
  lastSeen: number | null;
  pendingUntil: number | null;
  revoked: boolean;
  week: HermesCounters;
  month: HermesCounters;
  models: (HermesCounters & { provider: string; model: string })[];
  moreModels: boolean;
};
export type Dashboard = {
  revision?: number;
  emails?: Record<string, string>;
  keyStored?: boolean;
  display?: { sharedOnly: boolean; hidden: string[] };
  since?: number;
  historyRevision?: string;
  windows: QuotaWindow[];
  paused: Pause[];
  unassigned: number;
  hub: null | {
    url: string;
    member: string;
    device: string;
    lastSync: number | null;
    checkedAt?: number;
    reachable?: boolean;
    probe?: { at: number; error: string | null };
    receipt?: { accepted: number; expired: number; excluded: number; outdated: number };
    keyStatus?: "accepted" | "missing" | "rejected" | "unverified";
    weightedV1?: boolean;
    reportsEnabled?: boolean;
    canMatch?: boolean;
    issue?: UploadIssue;
    selfName?: string;
    catalogV1?: boolean;
    withdrawing?: boolean;
    contacts?: string[];
    roster?: {
      publisher?: string;
      publishing?: boolean;
      provider?: string;
      email?: string;
      pendingFor?: string;
      pool: string;
      members: (Pick<Member, "member" | "cap" | "lastSeen"> & { issue?: UploadIssue })[];
    }[];
    remote?: {
      pool: string;
      window: string;
      end: number;
      meter?: number;
      preview?: { member: string; used: number };
      split?: Split;
      members: Omit<Member, "models">[];
    }[];
    inviteTargets?: InviteTarget[];
    quotas?: { pool: string; caps: Record<string, number> }[];
    pools?: Record<string, string>;
    names?: Record<string, string>;
    admin?: boolean;
    hermes?: HermesInstance[];
    hermesQuota?: { id: string; subscription: string; pool: string };
    hermesUnavailable?: boolean;
    hermesDownload?: boolean;
    people?: Person[];
    error: string | null;
  };
  now: number;
  error: string | null;
};

// A cached heartbeat cannot establish presence while this BB is out of sync.
export const fresh = (now: number, at: number | null) => !!at && at <= now + 5000 && now - at <= 120000;
// A contact from the previous window or after the sample cannot confirm it.
export function hermesContact(agent: HermesInstance | undefined, start: number, at: number) {
  const seen = agent?.lastSeen;
  return !agent?.revoked && seen != null && seen >= start && seen <= at && fresh(at, seen);
}
export const hubCurrent = (data: Pick<Dashboard, "now" | "error">, hub: NonNullable<Dashboard["hub"]>) =>
  !data.error && !hub.error && hub.reachable !== false && fresh(data.now, hub.lastSync);

// Match the subscription's configured pool even while a period awaits its first Hub sync.
export function isVisible(w: Pick<QuotaWindow, "policy" | "subscription">, display?: Dashboard["display"]) {
  return !(display?.sharedOnly && !w.policy.pool) && !display?.hidden.includes(w.subscription);
}
// Only fields shown in the local sidebar or needed to open a specific window.
export type CompactWindow = Pick<
  QuotaWindow,
  | "id"
  | "subscription"
  | "provider"
  | "label"
  | "start"
  | "end"
  | "asOf"
  | "stale"
  | "approximateStart"
  | "incomplete"
  | "total"
  | "personalUsed"
  | "localEstimate"
  | "partialLocal"
  | "modelEstimate"
  | "activityEstimate"
  | "split"
  | "cap"
  | "invitedCap"
  | "source"
  | "blocked"
  | "warning"
  | "shared"
> & {
  action: NonNullable<Policy["action"]>;
  partial: boolean;
  budgetWeighted: boolean;
  estimated: boolean;
  normalized?: boolean;
  // Shares in points of the plan, checked against the current reading.
  // Peers are omitted without other members and never carry a member ID.
  selfName?: string;
  selfHint?: string;
  ownPartialEstimate?: boolean;
  tokenReportState?: "delayed" | "invalid";
  hermesEstimate?: number;
  partialHermes?: number;
  hermesByPlan?: boolean;
  hermesConflict?: boolean;
  overMeter?: boolean;
  // A dated preview during the gap between two client polls.
  partialHermesAt?: number;
  savedAt?: number;
  previous?: { at: number; me?: number; hermes?: number };
  latestTotal?: number;
  apps?: AppShares;
  me: number | null;
  peers?: (Pick<Person, "name" | "color"> & {
    used: number | null;
    reported?: boolean;
    partialEstimate?: boolean;
    cap?: number;
    newActivity?: boolean;
    previousUsed?: number;
    previousAt?: number;
    previousPartial?: boolean;
    hint?: string;
  })[];
  // Unattributed usage after the displayed shares, including local estimates.
  others: number | null;
};
export type CompactSnapshot = {
  revision?: number;
  guests?: { name: string; hue: number; requests: number; lastSeen: number | null }[];
  guestsCurrent?: boolean;
  hasHidden?: boolean;
  now: number;
  attention: boolean;
  hubIssue?: "offline" | "sync" | "view";
  paused: number;
  windows: CompactWindow[];
};
export type Action =
  | { type: "visibility"; subscription: string; visible: boolean }
  | { type: "sharedOnly"; enabled: boolean }
  | { type: "hermesQuota"; id: string; subscription: string | null }
  | { type: "reports"; enabled: boolean }
  | { type: "confirmMatches" }
  | { type: "accept"; code: string; autoShare?: boolean }
  | { type: "email"; subscription: string; email: string | null }
  | {
      type: "save";
      subscription: string;
      policy: Policy;
      caps?: Record<string, number>;
      simple?: boolean;
    }
  | {
      type: "join";
      url: string;
      invite: string;
      pools?: Record<string, string>;
      autoShare?: boolean;
      share?: string[];
      // Also count Codex used outside BB on this computer.
      desktop?: boolean;
    }
  | { type: "rename"; member: string; name: string }
  | { type: "addPerson"; name: string; cap: number; pools: string[] }
  | { type: "removePerson"; member: string }
  | { type: "disconnect"; forgetLocally?: boolean }
  | { type: "refresh" | "checkHub" }
  | { type: "continue"; threadId: string }
  | { type: "calibrate"; id: string; mode: "cancel" };

// Idle Antigravity exposes "five hours from this poll" repeatedly. Treating
// each response as a real reset creates hundreds of empty windows on a Hub.
export function waitingForUsage(w: QuotaWindow) {
  return (
    w.provider === "antigravity-plus" &&
    w.total === 0 &&
    w.tokens === 0 &&
    w.asOf !== null &&
    Math.abs(w.asOf - w.start) < 30000
  );
}
