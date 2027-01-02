import { hermesContact, waitingForUsage, reasons, splits, type UploadIssue } from "./types.js";
import { originOnly } from "./invite.js";
import { resolve4 } from "node:dns";
import { request } from "node:https";
import { Readable } from "node:stream";
import { localShare, sharedPlanRate } from "./estimate.js";
import { bbPlanPreview, modelReference, partialHermesReading, withInsights } from "./insights.js";
import { weightedUnits, weightSignature } from "./weights.js";
import { z } from "zod";
import { Ledger, matches, STALE_MS, windowKey, type LocalWindow } from "./ledger.js";
import type {
  AppShares,
  Dashboard,
  InviteTarget,
  IssuedInvite,
  Person,
  SharedRecord,
  SharedWindow,
} from "./types.js";
import { createHash } from "node:crypto";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const pct = z.number().min(0).max(100);
const counter = z.number().int().nonnegative();
const identity = z.object({ member: id, device: id });
export const inviteTarget = z.strictObject({
  member: id,
  device: id,
  paired: z.boolean(),
  pendingUntil: counter.nullable(),
});
export const issuedInvite = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: counter,
});
export const hermesId = z.uuid();
const hermesCounters = z.object({
  requests: counter,
  input: counter,
  output: counter,
  cacheRead: counter,
  cacheWrite: counter,
  reasoning: counter,
});
const hermesPeriod = z.array(hermesCounters.extend({ model: z.string().max(128) }));
export const hermesOverview = z.array(
  z.object({
    id: hermesId,
    name: z.string().min(1).max(40),
    lastSeen: counter.nullable(),
    pendingUntil: counter.nullable(),
    revoked: z.boolean(),
    week: hermesCounters,
    month: hermesCounters,
    models: z
      .array(
        hermesCounters.extend({
          provider: z.string().max(128),
          model: z.string().max(128),
        }),
      )
      .max(12),
    moreModels: z.boolean(),
  }),
);
// Present only for the device the Hub operator put in charge.
export const quotaPlan = z.object({ pool: id, caps: z.record(id, pct) });
export const displayName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const joinResponse = identity.extend({
  weightedV1: z.boolean().optional(),
  invited: z.array(id).optional(),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const issue = z.enum(reasons);
export const split = z.enum(splits);
const seatSummary = z.object({ issue: issue.optional(), member: id, cap: pct, lastSeen: counter.nullable() });
export const emailLabel = z
  .string()
  .max(254)
  .regex(/^[^\s@\p{C}]+@[^\s@\p{C}]+$/u);
export const roster = z.array(
  z.object({
    pool: id,
    members: z.array(seatSummary),
    provider: id.optional(),
    publisher: id.optional(),
    publishing: z.boolean().optional(),
    email: emailLabel.optional(),
    pendingFor: id.optional(),
  }),
);
export const receipt = z.object({
  accepted: counter,
  expired: counter,
  excluded: counter,
  outdated: counter,
});
const overview = { meter: pct.optional(), preview: z.object({ member: id, used: pct }).optional() };
export const remote = z.array(
  z.object({
    pool: id,
    window: z.string().min(1).max(100),
    end: counter,
    ...overview,
    split: split.optional(),
    members: z.array(
      seatSummary.extend({
        used: pct.nullable(),
        tokens: counter,
        independent: pct.optional(),
        partialEstimate: z.boolean().optional(),
        projected: z.boolean().optional(),
        assumedAstra: z.boolean().optional(),
        overMeter: z.boolean().optional(),
      }),
    ),
  }),
);
const response = identity.extend({
  catalogV1: z.boolean().optional(),
  matchV1: z.boolean().optional(),
  activityV1: z.boolean().optional(),
  contacts: z.array(id).optional(),
  weightedV1: z.boolean().optional(),
  roster: z
    .array(
      roster.element.extend({
        scope: id.optional(),
        match: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      }),
    )
    .optional(),
  receipt: receipt.optional(),
  rejected: z.array(counter).max(2048).optional(),
  inviteTargets: z.array(inviteTarget).optional(),
  quotas: z.array(quotaPlan).optional(),
  names: z.record(id, displayName).optional(),
  admin: z.boolean().optional(),
  hermes: hermesOverview.optional(),
  hermesDownload: z.boolean().optional(),
  windows: z.array(
    z.object({
      pool: id,
      window: z.string().min(1).max(100),
      end: counter,
      ...overview,
      activity: z.object({ meter: pct, observed: pct, proxy: z.boolean(), hermes: pct.optional() }).optional(),
      split: split.optional(),
      version: counter,
      allowance: pct,
      deviceShare: pct,
      cap: pct,
      members: z.array(
        z.object({
          member: id,
          cap: pct,
          used: pct.nullable(),
          independent: pct.optional(),
          partialEstimate: z.boolean().optional(),
          projected: z.boolean().optional(),
          assumedAstra: z.boolean().optional(),
          overMeter: z.boolean().optional(),
          tokens: counter,
          lastSeen: counter.nullable(),
          models: z.array(z.object({ model: z.string().max(128), tokens: counter })),
        }),
      ),
    }),
  ),
});
type RecentAllocation = { id: string; pool: string; end: number; seen: number; allocated: number };
type AdmissionBarrier = "pending" | number;
const RECEIPT_LIFETIME = 120000;
type Connection = NonNullable<Dashboard["hub"]> & {
  recentAllocations?: RecentAllocation[];
  matchV1?: boolean;
  activityV1?: boolean;
  autoPools?: string[];
  legacyPools?: string[];
  unmappedLegacy?: boolean;
  suggestions?: string[];
  invitedCaps?: Record<string, number>;
  bindings?: Record<string, string>;
};

// Hub 0.11.13 can omit a superseded reset from /sync while /member can
// still lower its cap. Remember only the affected keys and headroom, even
// across a policy edit. Use the Hub's clock for both sides of the cutoff.
type AllocationWindow = Pick<SharedWindow, "members" | "pool" | "window" | "end">;
function recentAllocations(
  ledger: Ledger,
  connection: Connection,
  windows: AllocationWindow[],
  local: Map<string, LocalWindow>,
) {
  const recent = new Map(connection.recentAllocations?.map((r) => [r.id, r]));
  const remember = (w: AllocationWindow, id: string) => {
    const seen = w.members.find((m) => m.member === connection.member)?.lastSeen;
    if (!seen) return;
    const allocated = w.members.reduce((sum, m) => sum + m.cap, 0);
    recent.set(id, { id, pool: w.pool, end: w.end, seen, allocated });
  };
  if (!connection.recentAllocations) {
    // On upgrade the previous receipts have local labels. Resolve the
    // current wire keys, including labels for fixed budgets.
    const labels = new Map([...local].map(([id, w]) => [windowKey(w.policy.pool, w.label, w.end!), id]));
    for (const w of ledger.list<SharedWindow>("hubwin:")) {
      const id = windowKey(w.pool, w.window, w.end);
      remember(w, labels.get(id) ?? id);
    }
  }
  for (const w of windows) remember(w, windowKey(w.pool, w.window, w.end));
  const rows = [...recent.values()];
  const latest = rows.reduce((at, r) => Math.max(at, r.seen), 0);
  return rows.filter((r) => r.end > latest && r.seen >= latest - RECEIPT_LIFETIME);
}

// The old client could discard its window cache, and a dropped response
// can hide an upload that the Hub committed. The next /sync updates the
// admin's roster time even if the old period no longer appears in it.
function nextBarrier(
  before: AdmissionBarrier | undefined,
  connection: Connection,
  reply: z.infer<typeof response>,
): AdmissionBarrier | undefined {
  if (!reply.admin) return;
  const now = (reply.roster ?? []).reduce(
    (at, pool) => Math.max(at, pool.members.find((m) => m.member === connection.member)?.lastSeen ?? 0),
    0,
  );
  if (before === "pending" || (!connection.recentAllocations && connection.lastSync != null))
    return now ? now + RECEIPT_LIFETIME : "pending";
  if (before && now <= before) return before;
}

// BB host identifiers differ between computers. Only publish a digest
// bound to this origin and pool, never the account key or a list of accounts.
function accountMatch(origin: string, pool: string, provider: string, account: string) {
  return createHash("sha256")
    .update(JSON.stringify([origin, pool, provider, account]))
    .digest("hex");
}
type Ack = Pick<SharedWindow, "pool" | "window" | "end" | "version">;
type Report = Pick<SharedRecord, "pool" | "window" | "end" | "tokens"> & {
  scale: string;
  at: number;
  meter: number | null;
  points: number | null;
  partial: boolean;
  activity?: {
    signature: string;
    models: { model: string; tokens: number; units: number }[];
    unpriced: number;
    agent?: { key: string; units: number };
  };
  reference?: { model: string; points: number; tokens: number }[];
};
type Packet = {
  catalog?: { pool: string; provider: string; email?: string; match?: string }[];
  records: (SharedRecord & { match?: string })[];
  ack: Ack[];
  reports?: Report[];
  empty?: UploadIssue;
};

function explainEmpty(windows: LocalWindow[]): UploadIssue {
  if (!windows.length) return "no-windows";
  const selected = windows.filter((w) => w.policy.pool);
  if (!selected.length) return "share-off";
  const dated = selected.filter((w) => w.end);
  if (!dated.length) return "no-reset";
  if (dated.every(waitingForUsage)) return "idle";
  if (dated.some((w) => w.mac || w.policy.includeDesktop || w.sessions.some((r) => r.origin)))
    return "consent";
  return "changed";
}

// Read the last complete set as one unit. Pre-upgrade windows only
// carry the Hub receipt time, so use that until the next successful upload.
export function savedSplit(sw: SharedWindow, member: string) {
  if (sw.savedSplit) return sw.savedSplit;
  if (
    (sw.split !== "weighted" && sw.split !== "partial") ||
    sw.reading == null ||
    !sw.members.length ||
    sw.members.some((m) => m.used == null || !m.lastSeen)
  )
    return;
  const at = sw.members.find((m) => m.member === member)?.lastSeen;
  const shares = sw.members.map((m) => m.used!);
  if (at && shares.reduce((sum, n) => sum + n, 0) <= sw.reading + 1e-9)
    return { at, total: sw.reading, shares, counts: sw.members.map((m) => m.tokens) };
}

function uploadView(ledger: Ledger, w: LocalWindow) {
  return withInsights(ledger, w, false, undefined, true);
}

// Independent estimates can arrive without any complete saved split. Date
// each one by its own Hub receipt, never by a later local refresh.
function rememberEstimates(
  next: SharedWindow, previous: SharedWindow | undefined, w: LocalWindow,
  member: string, publisher: string | undefined, accepted: boolean, linked: boolean,
) {
  const now = Date.now();
  const { total, asOf } = w;
  const fresh = (at: number | null) => at != null && at >= w.start && at <= now &&
    now - at <= 120_000 && asOf != null && Math.abs(at - asOf) <= 120_000;
  const anchor = next.members.find((m) => m.member === publisher);
  const canSave = accepted && next.split === "waiting" && !w.stale && !w.inactive &&
    !w.approximateStart && !w.calibrating && asOf != null && asOf >= w.start && asOf <= now &&
    now - asOf <= STALE_MS && now < next.end && total != null &&
    next.members.some((m) => m.member === member && fresh(m.lastSeen)) &&
    next.members.reduce((n, m) => n + (m.independent ?? 0), 0) <= total + 1e-9;
  for (const m of next.members) {
    // A linked seat includes Hermes. Only a split with app components
    // can provide the local portion of that seat.
    if (m.member === member && (linked || next.remoteUsage)) continue;
    const prior = previous?.members.find((p) => p.member === m.member)?.lastEstimate;
    if (prior && prior.at >= w.start && prior.at <= now && (total == null || total >= prior.total) &&
        (prior.used > 0 || !m.tokens)) m.lastEstimate = prior;
    const used = m.independent;
    if (!canSave || total == null || used == null || m.assumedAstra || m.overMeter ||
        m.lastSeen == null || !fresh(m.lastSeen) || m.lastSeen < (m.lastEstimate?.at ?? 0) ||
        (used === 0 ? m.member === member || m.tokens > 0 || m.partialEstimate || m.projected : !m.tokens || used > total) ||
        (m.projected && (!anchor?.independent || anchor.projected || !fresh(anchor.lastSeen)))) continue;
    m.lastEstimate = { at: m.lastSeen, total, used, ...(m.partialEstimate && { partial: true }) };
  }
}
type TokenStore = {
  read(): Promise<string>;
  write(secret: string | null): Promise<void>;
};

// Only operator-defined aliases, model identifiers and window labels can leave BB.
function publicLabel(value: string, max: number) {
  if (
    value.length <= max &&
    value === value.trim() &&
    /^[\p{L}\p{N}][\p{L}\p{N} .:_+\-()/·]*$/u.test(value) &&
    !value.includes("://")
  )
    return value;
  return "id-" + createHash("sha256").update(value).digest("hex").slice(0, 16);
}
function wireLabel(w: LocalWindow) {
  const budget = w.budget ?? w.policy.budget;
  // Keep raw counters intact. Different unit scales never share an allowance.
  if (budget && w.policy.unit === "weighted") {
    const scale = createHash("sha256").update(weightSignature(w.policy)).digest("hex").slice(0, 16);
    return publicLabel(w.label + " · W" + budget + "-" + scale, 100);
  }
  return publicLabel(w.label + (budget ? " · T" + budget : ""), 100);
}
// A newly created public Hub can temporarily have a negative system cache
// entry. Query the configured DNS resolver only on a lookup miss, before any
// bytes were sent. Never retry a completed request, a TLS failure or a redirect.
// Keep the original hostname for SNI, certificate verification and HTTP Host.
async function send(
  url: URL,
  headers: Record<string, string>,
  body: string | undefined,
  signal: AbortSignal,
) {
  const method = body === undefined ? "GET" : "POST";
  try {
    return await fetch(url.href, { method, headers, body, redirect: "error", signal });
  } catch (error) {
    const cause =
      error instanceof Error ? (error.cause as NodeJS.ErrnoException & { hostname?: string }) : undefined;
    if (
      cause?.code !== "ENOTFOUND" ||
      cause.hostname !== url.hostname ||
      !/^[a-z0-9-]+(?:[.][a-z0-9-]+)+[.][a-z]{2,}$/i.test(url.hostname) ||
      /[.](?:local|localhost|internal|home|lan|arpa|ts[.]net)$/i.test(url.hostname) ||
      signal.aborted ||
      process.env.HTTPS_PROXY ||
      process.env.https_proxy
    )
      throw error;
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        url,
        {
          method,
          headers,
          signal,
          agent: false,
          rejectUnauthorized: true,
          lookup: (name, opts, cb) =>
            resolve4(name, (err, addrs) => {
              if (err || !addrs?.length) return cb(err ?? new Error("DNS"), "", 4);
              cb(null, opts.all ? addrs.map((address) => ({ address, family: 4 })) : addrs[0], 4);
            }),
        },
        (response) => {
          const status = response.statusCode;
          if (status !== 200) {
            response.destroy();
            reject(Error("HTTP " + status));
            return;
          }
          resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }
}

async function post(url: string, path: string, payload: unknown, token?: string) {
  const res = await send(
    new URL(originOnly(url) + path),
    {
      ...(payload !== undefined && { "Content-Type": "application/json" }),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    JSON.stringify(payload),
    AbortSignal.timeout(path === "/health" ? 4500 : 9000),
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw Error("HTTP " + res.status);
  }
  if (!res.body) throw Error("empty");
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    data = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_097_152) throw Error("size");
      data += decoder.decode(value, { stream: true });
    }
    return JSON.parse(data + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Never surface raw fetch, validation or SQLite errors. They may contain
// headers, local paths or an untrusted response body.
function failure(error: unknown) {
  const e = error instanceof Error ? error : new Error();
  const code = String(
    (e.cause as NodeJS.ErrnoException | undefined)?.code ?? (e as NodeJS.ErrnoException).code ?? "",
  );
  if (e.message === "secret") return "Device key missing. Reconnect to Hub.";
  if (e.message === "identity") return "Unexpected Hub identity. Check the server and reconnect.";
  if (e.message === "HTTP 401") return "Device key rejected (HTTP 401). Reconnect to Hub.";
  if (/^HTTP [0-9]{3}$/.test(e.message))
    return "Hub returned " + e.message + ". Check the service and proxy.";
  if (/ENOTFOUND|EAI_AGAIN|ENODATA/.test(code))
    return "DNS lookup failed. Check the Hub address and network.";
  if (/TLS|CERT|SSL|SELF_SIGNED/.test(code))
    return "TLS verification failed. Check the Hub certificate and clock.";
  if (/TIMEOUT|ETIMEDOUT/.test(code) || e.name === "TimeoutError" || e.name === "AbortError")
    return "Hub timed out. Check the network and retry.";
  if (code === "ECONNREFUSED") return "Connection refused. Check the Hub service and port.";
  if (e instanceof SyntaxError || e instanceof z.ZodError || ["size", "empty", "receipt"].includes(e.message))
    return "Invalid Hub response. Check the proxy and Hub version.";
  return "Hub sync failed. Check the network and retry.";
}

// Names given on this BB and the color slots, kept per Hub across reconnects.
type Labels = { names: Record<string, string>; slots: Record<string, number> };
type AdmissionCheck = (token: string, pool: string, cap: number) => boolean;
const PALETTE = 5;

export class Peer {
  private retriedScan = 0;
  private receiptGap: boolean;
  private pending?: Promise<AdmissionCheck | void>;
  private epoch = 0;
  // A user can replace a secret through BB settings between heartbeats.
  // Only the exact key verified in this process gets an accepted badge.
  private verified?: string;
  async keyState() {
    const key = await this.secrets.read();
    return {
      stored: !!key,
      verified: !!key && this.verified === createHash("sha256").update(key).digest("hex"),
    };
  }
  private pendingEpoch = 0;
  constructor(
    readonly ledger: Ledger,
    private secrets: TokenStore,
    private request: typeof post = post,
  ) {
    // An intervening 0.11.13 client copies recentAllocations unchanged.
    // Check before staging anything here. A lost reply can advance the
    // queue sequence without changing the time of the last successful sync.
    const connection = this.connection();
    const checkpoint = ledger.get<{ at: number; seq: number }>("admissionCheckpoint");
    const seq = ledger.get<number>("seq") ?? 0;
    this.receiptGap =
      !!connection &&
      (connection.lastSync != null || seq > 0) &&
      (checkpoint?.at !== connection.lastSync || checkpoint?.seq !== seq);
  }
  // Unpublished provider emails stay in RAM. Consent is bound to this subscription,
  // address, Hub and pool. A changed address needs a new confirmation.
  readonly emails = new Map<string, string>();
  private consentKey(sub: string) {
    return "email:" + sub;
  }
  private consent(sub: string, pool: string, email: string) {
    return createHash("sha256")
      .update(JSON.stringify([this.connection()?.url, sub, pool, email]))
      .digest("hex");
  }
  shareEmail(sub: string, email: string | null) {
    const pool = this.ledger.find(sub)?.policy.pool;
    if (!pool || (email && email !== this.emails.get(sub))) throw Error("Check the current account first.");
    this.invalidate();
    this.ledger.set(this.consentKey(sub), email ? this.consent(sub, pool, email) : undefined);
  }
  selfName(c: Connection) {
    return this.labels(c).names[c.member] ?? "Me";
  }
  connection(): Connection | null {
    return this.ledger.get<Connection>("connection") ?? null;
  }
  async join(url: string, invite: string, pools: Record<string, string> = {}, autoShare = true) {
    if (this.connection()) throw Error("Disconnect the current Hub first.");
    const origin = originOnly(url);
    const joined = await this.request(origin, "/v1/join", { invite })
      .then((v) => joinResponse.parse(v))
      .catch((error) => {
        if (!(error instanceof Error && error.message === "HTTP 401")) throw Error(failure(error));
        throw Error("Couldn’t connect. A link works once for 15 minutes. If it’s older, ask for a new one.");
      });
    try {
      await this.secrets.write(joined.token);
      if ((await this.secrets.read()) !== joined.token) throw Error();
    } catch {
      throw Error("Invite accepted but BB could not save the device key. Ask for a new invite.");
    }
    this.epoch++;
    this.ledger.set("connection", {
      url: origin,
      member: joined.member,
      device: joined.device,
      autoPools: autoShare ? (joined.invited ?? []).map((scope) => "@" + scope) : [],
      ...(joined.weightedV1 && { weightedV1: true }),
      lastSync: null,
      error: null,
      ...(Object.keys(pools).length && { pools }),
    });
  }
  bindHermes(id: string, subscription: string | null) {
    const c = this.connection();
    if (!c?.admin || c.withdrawing) throw Error("Connect as Hub owner first.");
    const { hermesQuota, ...base } = c;
    const sub = subscription && this.ledger.find(subscription);
    if (
      subscription !== null &&
      (!sub ||
        !sub.active ||
        sub.provider !== "codex" ||
        !sub.policy.pool ||
        !sub.policy.shareCalibrated ||
        !sub.policy.shareDesktop ||
        !c.reportsEnabled ||
        !c.hermes?.some((h) => h.id === id && !h.revoked && h.pendingUntil === null))
    )
      throw Error("Choose a shared Codex account with calibrated reporting.");
    if (
      hermesQuota?.id === id &&
      hermesQuota.subscription === subscription &&
      sub &&
      hermesQuota.pool === sub.policy.pool
    )
      return;
    this.invalidate();
    // Invalidate attribution, never the allocation, publication or queued counters.
    for (const w of this.ledger.list<SharedWindow>("hubwin:")) {
      if (w.pool !== hermesQuota?.pool && (!sub || w.pool !== sub.policy.pool)) continue;
      const { apps, appsAt, savedSplit, reading, remoteUsage, activity, lastActivity, ...rest } = w;
      // Preserve the status of the last owner report when Separate clears
      // the app breakdown. The next sync could fail while BB is offline.
      const [owner] = rest.members;
      if (
        w.pool === hermesQuota?.pool &&
        rest.members.length === 1 &&
        owner.member === c.member &&
        owner.used === 0 &&
        owner.tokens === 0 &&
        !remoteUsage?.tokens
      )
        owner.ownerZero ??= remoteUsage?.memberZeroConfirmed ? "confirmed" : "pending";
      this.ledger.set("hubwin:" + windowKey(w.pool, w.window, w.end), rest);
    }
    this.ledger.set("connection", {
      ...base,
      hermesUnavailable: false,
      ...(sub && { hermesQuota: { id, subscription, pool: sub.policy.pool } }),
    });
  }
  setReports(enabled: boolean) {
    const c = this.connection();
    if (!c) throw Error("Connect Hub first.");
    this.invalidate();
    this.ledger.set("connection", { ...c, reportsEnabled: enabled });
  }
  // Turning Share off and on again must find the same pool.
  rememberPool(subscription: string, pool: string) {
    const c = this.connection();
    if (c)
      this.ledger.set("connection", {
        ...c,
        pools: { ...c.pools, [subscription]: pool },
        autoPools: c.autoPools?.filter((p) => p !== pool),
        legacyPools: c.legacyPools?.filter((p) => p !== pool),
        suggestions: c.suggestions?.filter((p) => p !== pool),
        bindings: Object.fromEntries(Object.entries(c.bindings ?? {}).filter(([p]) => p !== pool)),
      });
  }
  private labels(c: Connection): Labels {
    return this.ledger.get<Labels>("people:" + c.url) ?? { names: {}, slots: {} };
  }
  // Keep the five standard slots across reconnects. Extra members get
  // distinct slots too, without moving anyone who is still present.
  people(members: Iterable<string>, c = this.connection()): Person[] {
    if (!c) return [];
    const present = new Set(
      [
        ...members,
        ...(c.contacts ?? []),
        ...(c.roster ?? []).flatMap((p) => p.members.map((m) => m.member)),
        ...(c.remote ?? []).flatMap((w) => w.members.map((m) => m.member)),
        ...(c.quotas ?? []).flatMap((q) => Object.keys(q.caps)),
      ].concat((c.inviteTargets ?? []).map((t) => t.member)),
    );
    present.delete(c.member);
    const { names, slots } = this.labels(c);
    const next = Object.fromEntries(
      Object.entries(slots).filter(([m, slot]) => slot < PALETTE || present.has(m)),
    );
    const used = new Set(Object.values(next));
    const gone = Object.keys(next).filter((m) => !present.has(m));
    let extra = PALETTE;
    for (const member of [...present].sort()) {
      if (Object.hasOwn(next, member)) continue;
      let slot = 0;
      while (slot < PALETTE && used.has(slot)) slot++;
      if (slot === PALETTE) {
        const reuse = gone.shift();
        if (reuse !== undefined) {
          slot = next[reuse];
          delete next[reuse];
        } else {
          while (used.has(extra)) extra++;
          slot = extra++;
        }
      }
      next[member] = slot;
      used.add(slot);
    }
    if (JSON.stringify(next) !== JSON.stringify(slots))
      this.ledger.set("people:" + c.url, { names, slots: next });
    return [...present]
      .map((member) => ({
        member,
        name: names[member] ?? c.names?.[member] ?? member,
        color: next[member],
      }))
      .sort((a, b) => a.color - b.color || a.member.localeCompare(b.member));
  }
  // A private label. It never leaves this BB, and an empty one restores the Hub name.
  rename(person: Person, name: string) {
    const c = this.connection();
    if (!c) throw Error("Connect Hub first.");
    const { names, slots } = this.labels(c);
    const { [person.member]: _, ...rest } = names;
    const original = c.names?.[person.member] ?? person.member;
    if (name && name !== (person.member === c.member ? "Me" : original)) rest[person.member] = name;
    this.ledger.set("people:" + c.url, { names: rest, slots });
  }
  // The Hub sends quotas and the admin flag only to a device allowed to use them.
  private async manage<T>(
    path: string,
    payload: unknown,
    reply: z.ZodType<T>,
    failure: string,
    ready?: (token: string) => boolean,
  ) {
    const epoch = this.epoch;
    if (this.pending) await this.pending;
    const c = this.connection();
    const allowed = path.startsWith("/v1/hermes/")
      ? c?.admin && c.hermes !== undefined
      : path === "/v1/offer" || path === "/v1/accept"
        ? c?.catalogV1
        : c?.quotas;
    if (!c || !allowed || epoch !== this.epoch) throw Error("Refresh the Hub connection and try again.");
    const token = await this.secrets.read().catch(() => null);
    if (!token || epoch !== this.epoch) throw Error(failure);
    if (ready && !ready(token))
      throw Error("Refresh usage and wait for the Hub to confirm the current periods before adding someone.");
    try {
      const result = reply.parse(await this.request(c.url, path, payload, token));
      if (epoch !== this.epoch) throw Error();
      return { c, result };
    } catch {
      throw Error(failure);
    }
  }
  async offer(sub: string, member: string, desktop: boolean, email?: string) {
    const s = this.ledger.find(sub),
      c = this.connection();
    const pool = s?.policy.pool || null;
    if (
      !s?.active ||
      !c?.contacts?.includes(member) ||
      !!s.policy.includeDesktop !== desktop ||
      (email && email !== this.emails.get(sub)) ||
      (pool && !c.roster?.some((r) => r.pool === pool && r.pendingFor === member))
    )
      throw Error("Check the subscription and recipient.");
    const { result } = await this.manage(
      "/v1/offer",
      { member, pool },
      issuedInvite.extend({ pool: id }),
      "Could not create a link for this friend.",
    );
    if (!/^s\.[a-f0-9]{24}$/.test(result.pool) || (pool && result.pool !== pool))
      throw Error("Subscription changed.");
    this.invalidate();
    this.ledger.configure(sub, { ...s.policy, pool: result.pool, shareDesktop: desktop });
    this.shareEmail(sub, email ?? null);
    await this.sync();
    if (!this.connection()?.roster?.some((r) => r.pool === result.pool && r.pendingFor === member))
      throw Error("Pending sync. Try creating the link again.");
    return { code: result.code, expiresAt: result.expiresAt };
  }
  confirmMatches() {
    const c = this.connection();
    if (!c?.suggestions?.length) throw Error("Refresh to check for matching accounts.");
    this.invalidate();
    this.ledger.set("connection", {
      ...c,
      autoPools: [...(c.autoPools ?? []), ...c.suggestions],
      legacyPools: c.legacyPools?.filter((p) => !c.suggestions!.includes(p)),
      suggestions: [],
    });
  }
  async accept(code: string, autoShare = false) {
    const { c, result } = await this.manage(
      "/v1/accept",
      { code },
      z.object({ pool: id }),
      "Link expired, already used or meant for another member.",
    );
    this.ledger.set("connection", {
      ...c,
      autoPools: [
        ...(c.autoPools ?? []).filter((p) => p !== result.pool),
        ...(autoShare ? [result.pool] : []),
      ],
      legacyPools: c.legacyPools?.filter((p) => p !== result.pool),
      suggestions: c.suggestions?.filter((p) => p !== result.pool),
    });
  }
  private requireAdmin() {
    if (!this.connection()?.admin) throw Error("Refresh the Hub connection and try again.");
  }
  async inviteHermes(name: string) {
    const { c, result } = await this.manage(
      "/v1/hermes/invite",
      { name },
      issuedInvite,
      "Could not create a Hermes invite.",
    );
    await this.sync();
    return { ...result, lastSync: c.lastSync };
  }
  async revokeHermes(id: string) {
    await this.manage(
      "/v1/hermes/revoke",
      { id },
      z.object({ id: z.literal(id) }),
      "Could not disconnect this Hermes instance.",
    );
    await this.sync();
  }
  async setQuota(pool: string, caps: Record<string, number>) {
    if (!this.connection()?.quotas?.some((q) => q.pool === pool))
      throw Error("Refresh the Hub connection and try again.");
    const { c, result } = await this.manage(
      "/v1/quota",
      { pool, caps },
      quotaPlan,
      "The Hub didn’t save this quota. Refresh and try again.",
    );
    this.ledger.set("connection", {
      ...c,
      quotas: c.quotas!.map((q) => (q.pool === pool ? result : q)),
    });
  }
  async addPerson(name: string, cap: number, pools: string[]) {
    this.requireAdmin();
    // The Hub can still consider the previous upload fresh after a new
    // provider poll or an upgrade. Wait for the affected periods, then
    // check again just before sending the membership change.
    const pool = this.connection()?.hermesQuota?.pool;
    const linked = !!pool && pools.includes(pool);
    const check = linked ? await this.exchange() : undefined;
    if (linked) this.requireAdmin();
    await this.manage(
      "/v1/member",
      { name, cap, pools },
      identity,
      "The Hub didn’t add this person. Check the name and quota, then try again.",
      linked ? (token) => !!check && check(token, pool, cap) : undefined,
    );
  }
  async removePerson(member: string) {
    this.requireAdmin();
    await this.manage(
      "/v1/member/remove",
      { member },
      z.object({ member: z.literal(member) }),
      "The Hub didn’t remove this person. Refresh and try again.",
    );
  }
  async issueInvite(target: InviteTarget): Promise<IssuedInvite> {
    // The RPC serializes changes to the connection. Drain any earlier heartbeat
    // before checking the seat, so it can't overwrite the new expiry.
    const epoch = this.epoch;
    if (this.pending) await this.pending;
    const c = this.connection();
    const seat = c?.inviteTargets?.find((t) => t.member === target.member && t.device === target.device);
    if (
      !c ||
      !seat ||
      epoch !== this.epoch ||
      seat.paired !== target.paired ||
      ((seat.pendingUntil ?? 0) > Date.now() ? seat.pendingUntil : null) !== target.pendingUntil
    )
      throw Error("Refresh the Hub connection and check the invite target.");
    try {
      const token = await this.secrets.read();
      if (!token || epoch !== this.epoch) throw Error();
      const reply = await this.request(c.url, "/v1/invite", inviteTarget.parse(target), token);
      const result = issuedInvite.parse(reply);
      const remaining = result.expiresAt - Date.now();
      if (epoch !== this.epoch || remaining <= 0 || remaining > 16 * 60_000 || result.code === token)
        throw Error();
      // Store only the generation marker, so concurrent panels must confirm
      // the same pending invitation before it can be replaced.
      seat.pendingUntil = result.expiresAt;
      this.ledger.set("connection", c);
      return result;
    } catch {
      throw Error("Invite unavailable. Refresh and try again.");
    }
  }
  async disconnect(forgetLocally = false) {
    const connection = this.connection();
    this.epoch++;
    if (
      connection?.catalogV1 &&
      !(forgetLocally && connection.withdrawing) &&
      (connection.admin ||
        connection.withdrawing ||
        connection.roster?.some((r) => r.publisher === connection.member) ||
        this.ledger.subscriptions().some((s) => s.policy.pool.startsWith("s.")))
    ) {
      // Stop uploads even across a restart or a lost withdrawal response.
      // Keep the device key for an idempotent retry until the Hub acknowledges.
      const error = "Uploads stopped. The Hub may still show your subscriptions and email. Retry Disconnect.";
      this.ledger.set("connection", { ...connection, withdrawing: true, error });
      try {
        if (this.pending) await this.pending;
        const token = await this.secrets.read();
        if (!token) throw Error();
        const reply = response.parse(
          await this.request(connection.url, "/v1/sync", { records: [], catalog: [] }, token),
        );
        if (
          !reply.catalogV1 ||
          reply.member !== connection.member ||
          reply.device !== connection.device ||
          !reply.roster ||
          reply.roster.some((r) => r.publisher === connection.member)
        )
          throw Error();
      } catch {
        throw Error(error);
      }
    }
    this.ledger.db.transaction(() => {
      this.ledger.set("connection", undefined);
      this.ledger.set("admissionCheckpoint", undefined);
      // A new connection can use another Hub clock or re-pair the same device.
      if (connection?.lastSync != null || this.ledger.get("admissionBarrier") !== undefined)
        this.ledger.set("admissionBarrier", "pending");
      for (const s of this.ledger.subscriptions()) this.ledger.set(this.consentKey(s.key), undefined);
      for (const s of this.ledger.subscriptions())
        if (s.policy.pool)
          this.ledger.configure(s.key, {
            ...s.policy,
            pool: "",
            shareDesktop: false,
          });
      this.ledger.db.exec(
        "DELETE FROM aq_pending; DELETE FROM aq_state WHERE k GLOB 'hubwin:*' OR k GLOB 'synced:*' OR k GLOB 'tokensSynced:*'",
      );
    })();
    await this.secrets.write(null);
  }
  // During an active turn the newest tokens often postdate the meter. Align
  // automatic reports to the provider poll so a mid-turn heartbeat cannot
  // replace every numeric contribution with null. Local guards still see
  // live events. Never rewind counters already acknowledged by the Hub.
  private align(w: LocalWindow, member: string) {
    if (
      !w.asOf ||
      w.stale ||
      w.incomplete ||
      w.source !== "unknown" ||
      w.policy.automatic === false ||
      w.deviceShare !== 100 ||
      w.calibrating ||
      !w.sessions.some((r) => r.last > w.asOf!)
    )
      return w;
    const atPoll = this.ledger.windows(w.asOf, member, w.subscription, w.id)[0];
    if (!atPoll || atPoll.tokens < (this.ledger.get<number>("tokensSynced:" + w.id) ?? 0)) return w;
    if (w.mac?.checkedAt && w.mac.checkedAt !== atPoll.mac?.checkedAt) return w;
    const reading = uploadView(this.ledger, atPoll);
    return reading.source === "automatic" ? reading : w;
  }
  // Retry cumulative counters, including periods that closed while offline.
  stage(windows: LocalWindow[], aligned = false) {
    const c = this.connection();
    if (!c) return;
    const db = this.ledger.db;
    db.transaction(() => {
      const put = db.prepare(
        "INSERT INTO aq_pending(k,pool,body) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET body=excluded.body,pool=excluded.pool",
      );
      let seq = this.ledger.get<number>("seq") ?? 0;
      for (let w of windows) {
        const pool = w.policy.pool;
        if (
          !pool ||
          !w.end ||
          waitingForUsage(w) ||
          (pool.startsWith("s.") && !c.roster?.some((r) => r.pool === pool && !r.pendingFor))
        )
          continue;
        // Reject stale views even after a change of pool or withdrawal of consent.
        const saved = this.ledger.find(w.subscription)?.policy;
        if (saved?.pool !== pool || !!saved.includeDesktop !== !!w.policy.includeDesktop) continue;
        if (
          (w.mac || w.policy.includeDesktop || w.sessions.some((r) => r.origin)) &&
          !(
            w.provider === "codex" &&
            w.mac &&
            saved.includeDesktop &&
            saved.shareDesktop &&
            w.policy.shareDesktop
          )
        )
          continue;
        if (!aligned) w = this.align(w, c.member);
        if (!w.end) continue;
        const window = wireLabel(w);
        for (const row of w.models.length ? w.models : [{ model: "unknown", tokens: 0 }]) {
          const { model } = row;
          // The Hub cannot move a cumulative count between models. A BB-only
          // upload must keep its classification even if the user later opts
          // into Mac tracking. Freeze it atomically with the offline queue.
          let pending = 0;
          if (model === "unknown") {
            const last = w.sessions.reduce(
              (at, r) => (r.model === model && r.session?.startsWith("child-") ? Math.max(at, r.last) : at),
              0,
            );
            if (last) {
              const children = `FROM aq_events WHERE sub=? AND at BETWEEN ? AND ?
                AND model='unknown' AND session LIKE 'child-%'
                AND id NOT IN (SELECT id FROM aq_fixed_children)`;
              if (w.mac) {
                pending = db
                  .prepare("SELECT COALESCE(SUM(tokens),0) " + children)
                  .pluck()
                  .get(w.subscription, w.start, last) as number;
              } else {
                db.prepare("INSERT INTO aq_fixed_children SELECT id " + children).run(
                  w.subscription,
                  w.start,
                  last,
                );
              }
            }
          }
          const tokens = row.tokens - pending;
          // Unpriced automatic reviews add tokens but do not contribute to
          // an otherwise known Mac estimate. Unknown spend stays nullable.
          const excludedReview =
            w.mac &&
            model === "codex-auto-review" &&
            w.source === "automatic" &&
            w.estimate &&
            !w.policy.modelWeights?.[model];
          // A gap without a single confirmed step is unknown, never a measured zero.
          const amount = pending
            ? null
            : tokens === 0
              ? w.incomplete || (w.mac && w.mac.status !== "ready")
                ? null
                : 0
              : excludedReview
                ? 0
                : w.contributions[model];
          const rec: SharedRecord = {
            pool,
            window,
            end: w.end,
            model: publicLabel(model, 128),
            seq: ++seq,
            tokens,
            used: amount == null ? null : Math.min(100, amount),
          };
          put.run(JSON.stringify([pool, window, w.end, model]), pool, JSON.stringify(rec));
        }
      }
      this.ledger.set("seq", seq);
    })();
  }
  async checkHub() {
    const c = this.connection();
    if (!c) return;
    const epoch = this.epoch;
    // The public probe carries no credentials. A healthy web server may
    // still reject this installation or have an incompatible sync API.
    const probe = this.request(c.url, "/health", undefined)
      .then((v) => {
        z.object({ ok: z.literal(true) }).parse(v);
        return null;
      })
      .catch(failure);
    const [error] = await Promise.all([probe, this.sync()]);
    if (epoch === this.epoch)
      this.ledger.set("connection", { ...this.connection(), probe: { at: Date.now(), error } });
  }
  async sync(): Promise<void> {
    await this.exchange();
  }
  private exchange(): Promise<AdmissionCheck | void> {
    if (this.connection()?.withdrawing) return Promise.resolve();
    if (this.pending && this.pendingEpoch !== this.epoch) return this.pending.then(() => this.exchange());
    if (!this.pending) {
      this.pendingEpoch = this.epoch;
      this.pending = this.perform().finally(() => {
        this.pending = undefined;
      });
    }
    return this.pending;
  }
  invalidate() {
    this.epoch++;
  }
  private matchInvites(c: Connection, result: z.infer<typeof response>) {
    c.suggestions = [];
    c.invitedCaps = {};
    if (!result.matchV1 || !result.catalogV1 || !result.roster) return false;
    const offers = result.roster.filter(
      (r) =>
        r.provider &&
        r.publisher &&
        r.publisher !== c.member &&
        !r.pendingFor &&
        r.members.some((m) => m.member === c.member),
    );
    // Older Join forms persisted exactly the same state for a skipped
    // checkbox and a missing account. Never infer consent from that state.
    if (!c.autoPools) {
      c.autoPools = [];
      c.legacyPools = Object.values(c.pools ?? {});
      c.unmappedLegacy = !c.legacyPools.length;
    }
    for (const r of offers) {
      if (!r.scope || !c.autoPools.includes("@" + r.scope)) continue;
      c.autoPools = [...c.autoPools.filter((p) => p !== "@" + r.scope), r.pool];
    }
    const subs = this.ledger.subscriptions();
    // A transient missing identity suspends the match. Revocation or a
    // different identity ends it, including while the match is suspended.
    for (const [pool, fingerprint] of Object.entries(c.bindings ?? {})) {
      const row = offers.find((r) => r.pool === pool);
      if (!row || (row.match && row.match !== fingerprint)) {
        delete c.bindings![pool];
        c.autoPools = c.autoPools.filter((p) => p !== pool);
      }
    }
    const candidates = offers.filter((r) => r.match && !subs.some((s) => s.policy.pool === r.pool));
    const matches = candidates.flatMap((r) => {
      const accounts = subs.filter(
        (s) =>
          s.active &&
          s.provider === r.provider &&
          s.account &&
          accountMatch(c.url, r.pool, s.provider, s.account) === r.match,
      );
      if (accounts.length !== 1) return [];
      const [s] = accounts;
      const email = this.emails.get(s.key);
      if (
        s.policy.pool ||
        s.policy.includeDesktop ||
        s.last > Date.now() ||
        Date.now() - s.last > STALE_MS ||
        (email && r.email && email.toLowerCase() !== r.email.toLowerCase())
      )
        return [];
      return [{ s, pool: r.pool, cap: r.members.find((m) => m.member === c.member)!.cap }];
    });
    let changed = false;
    for (const { s, pool, cap } of matches) {
      if (matches.some((m) => m.s === s && m.pool !== pool)) continue;
      c.invitedCaps[s.key] = cap;
      if (subs.some((sub) => c.pools?.[sub.key] === pool)) continue;
      if (!c.autoPools.includes(pool)) {
        if (c.legacyPools?.includes(pool) || (c.unmappedLegacy && !pool.startsWith("s.")))
          c.suggestions.push(pool);
        continue;
      }
      this.ledger.configure(s.key, { ...s.policy, pool });
      c.bindings = { ...c.bindings, [pool]: accountMatch(c.url, pool, s.provider, s.account!) };
      c.autoPools = c.autoPools.filter((p) => p !== pool);
      changed = true;
    }
    if (changed) c.reportsEnabled ??= true;
    return changed;
  }
  private async perform(retryMatch = true): Promise<AdmissionCheck | void> {
    const c = this.connection();
    if (!c) return;
    const epoch = this.epoch;
    try {
      const token = await this.secrets.read();
      if (epoch !== this.epoch) return;
      if (!token) throw Error("secret");
      const db = this.ledger.db;
      let all = this.ledger.windows(Date.now(), c.member);
      const behind = (w: LocalWindow) =>
        c.weightedV1 &&
        c.reportsEnabled &&
        w.policy.shareCalibrated &&
        w.policy.automatic !== false &&
        !w.budget &&
        !w.stale &&
        !!w.asOf &&
        !!w.mac?.checkedAt &&
        w.mac.checkedAt < w.asOf &&
        w.asOf - w.mac.checkedAt < STALE_MS;
      // The latest BB step can be visible before Codex flushes its log.
      // Retry the read once per poll. Never treat a missing step as zero.
      const retry = all.find(
        (w) =>
          c.weightedV1 &&
          c.reportsEnabled &&
          w.policy.shareCalibrated &&
          w.policy.pool &&
          w.policy.shareDesktop &&
          !w.stale &&
          !w.incomplete &&
          w.asOf &&
          w.asOf > this.retriedScan &&
          w.mac?.checkedAt === w.asOf &&
          w.meterCosts?.size === 0 &&
          w.mac.bbTokens > w.mac.matchedTokens + (w.mac.skippedTokens ?? 0),
      );
      if (retry?.asOf) this.retriedScan = retry.asOf;
      if (retry || all.some(behind)) {
        await this.ledger.desktop.refresh();
        if (epoch !== this.epoch) return;
        all = this.ledger.windows(Date.now(), c.member);
      }
      const windows = all
        .filter(
          (w) =>
            w.policy.pool &&
            w.end &&
            !waitingForUsage(w) &&
            (!w.policy.pool.startsWith("s.") ||
              c.roster?.some((r) => r.pool === w.policy.pool && !r.pendingFor)),
        )
        .map((w) => this.align(uploadView(this.ledger, w), c.member));
      // A concurrent scan can finish on the previous poll. Even a bare
      // heartbeat would invalidate the last report. Leave it to expire normally.
      const deferred = new Set(
        windows.filter(behind).map((w) => windowKey(w.policy.pool, wireLabel(w), w.end!)),
      );
      this.stage(windows, true);
      const pending = db.prepare("SELECT k,body FROM aq_pending ORDER BY rowid LIMIT 512").all() as {
        k: string;
        body: string;
      }[];
      const queued = deferred.size
        ? pending.filter((row) => {
            const r: SharedRecord = JSON.parse(row.body);
            return !deferred.has(windowKey(r.pool, r.window, r.end));
          })
        : pending;
      if (deferred.size && !queued.length) return;
      const packet: Packet = {
        records: queued.map((r) => {
          const record: SharedRecord = JSON.parse(r.body);
          return c.bindings && Object.hasOwn(c.bindings, record.pool)
            ? { ...record, match: c.bindings[record.pool] }
            : record;
        }),
        ack: [],
      };
      if (
        c.catalogV1 &&
        (c.admin ||
          this.ledger.subscriptions().some((s) => s.policy.pool.startsWith("s.")) ||
          c.roster?.some((r) => r.publisher === c.member || r.pendingFor))
      ) {
        packet.catalog = this.ledger.subscriptions().flatMap((s) => {
          const pool = s.policy.pool;
          if (
            !s.active ||
            !pool ||
            c.roster?.some((r) => r.pool === pool && r.publisher && r.publisher !== c.member) ||
            (s.policy.includeDesktop && !s.policy.shareDesktop) ||
            !id.safeParse(s.provider).success
          )
            return [];
          const email = this.emails.get(s.key);
          const allowed =
            email && this.ledger.get<string>(this.consentKey(s.key)) === this.consent(s.key, pool, email);
          return [
            {
              pool,
              provider: s.provider,
              ...(allowed && { email }),
              ...(c.matchV1 && s.account && { match: accountMatch(c.url, pool, s.provider, s.account) }),
            },
          ];
        });
      }
      const empty = packet.records.length ? undefined : explainEmpty(all);
      if (empty && c.weightedV1 && c.reportsEnabled) packet.empty = empty;
      const sent = new Map<string, number>();
      for (const r of packet.records) {
        const key = windowKey(r.pool, r.window, r.end);
        sent.set(key, (sent.get(key) ?? 0) + r.tokens);
      }
      const local = new Map<string, LocalWindow>();
      const breakdown = new Map<string, AppShares>();
      const remote = new Map<string, NonNullable<SharedWindow["remoteUsage"]>>();
      let hermesUnavailable = false;
      for (const w of windows) {
        const label = wireLabel(w);
        const key = windowKey(w.policy.pool, label, w.end!);
        local.set(key, w);
        if (
          c.weightedV1 &&
          c.reportsEnabled &&
          sent.has(key) &&
          w.policy.automatic !== false &&
          !w.budget &&
          (w.source === "automatic" ||
            (w.source === "unknown" && !Object.values(w.contributions).some((x) => x != null)))
        ) {
          const rate = w.estimate?.unitsPerPoint;
          const sub = this.ledger.find(w.subscription);
          const calibrated =
            w.provider === "codex" &&
            w.policy.shareDesktop &&
            w.policy.shareCalibrated &&
            sub?.policy.pool === w.policy.pool &&
            sub.policy.shareDesktop &&
            sub.policy.shareCalibrated;
          // Never switch back to raw weights during a scan. The next aligned
          // poll will supply the independent estimate for this window.
          let points =
            rate && w.weighted != null
              ? calibrated && w.tokens > 0
                ? (localShare(w, sub.planLabel ?? "", null) ?? null)
                : w.weighted / rate
              : null;
          // Remote counters have a useful interval even before the Mac has
          // enough observations to assign a percentage. Never infer a zero.
          let partial = !!w.mac && (w.mac.status !== "ready" || !!w.mac.skipped);
          let apps: AppShares | undefined;
          const complete = sent.get(key) === w.tokens;
          if (!complete) {
            points = null;
            partial = true;
          }
          const period = calibrated && w.asOf && !w.approximateStart && !w.stale;
          const aligned = complete && period;
          if (aligned && points != null && w.used && w.weighted && w.mac?.bbUsed != null) {
            const bb = Math.min(points, (points * w.mac.bbUsed) / w.used);
            apps = { bb, desktop: points - bb };
          }
          let unmeasuredRemote = false;
          let agentWeight: NonNullable<Report["activity"]>["agent"];
          const binding = c.hermesQuota;
          const agent = binding && c.hermes?.find((h) => h.id === binding.id && h.pendingUntil === null);
          // A pending BB child can delay a complete upload, but it does
          // not invalidate the separate read of an already dated period.
          // Keep the outgoing price null and all app attribution disabled.
          const previewOnly = period && !complete && sent.get(key)! < w.tokens && w.deviceShare === 100 &&
            w.mac?.checkedAt === w.asOf && w.verifiedCosts?.bands.size && !w.calibrating && !w.inactive;
          if (
            (aligned || previewOnly) &&
            c.admin &&
            binding?.subscription === w.subscription &&
            binding.pool === w.policy.pool &&
            agent
          ) {
            // Revocation freezes the received subtotal. Neither a heartbeat
            // nor revocation proves an empty interval had no queued work.
            const silent =
              !agent.revoked && (agent.lastSeen == null || Date.now() - agent.lastSeen > 120_000);
            partial ||= silent;
            // A first check-in arriving with the later /sync receipt cannot
            // confirm a period that was already read.
            const checkedIn = hermesContact(agent, w.start, Date.now());
            try {
              const rows = hermesPeriod.parse(
                await this.request(
                  c.url,
                  "/v1/hermes/period",
                  { id: binding.id, start: w.start, at: w.asOf },
                  token,
                ),
              );
              let cost = 0,
                tokens = 0,
                unpriced = false;
              for (const row of rows) {
                if (!matches(row.model, w.group)) continue;
                tokens += row.input + row.cacheRead + row.cacheWrite + row.output;
                const units = weightedUnits(row, w.policy.weights, w.policy.modelWeights);
                if (units == null) unpriced = true;
                else cost += units;
              }
              // An empty remote interval cannot authorize giving away the
              // owner's quota. Keep known local points as a subtotal. For
              // an idle Mac the Hub checks used directly, so withhold the
              // zero sentinel unless the provider also confirms zero.
              if (checkedIn && cost > 0 && !unpriced)
                agentWeight = {
                  key: createHash("sha256").update(binding.id).digest("hex").slice(0, 16),
                  units: cost,
                };
              const idle = !tokens && !w.tokens && w.total === 0 && checkedIn && !partial;
              const preview = !apps && tokens && !unpriced && checkedIn
                ? partialHermesReading(w, sub.planLabel ?? "", cost)
                : undefined;
              remote.set(key, {
                tokens,
                unpriced,
                awaitingCalibration: !apps,
                ...(preview && { preview }),
                ...(idle && { memberZeroConfirmed: true }),
              });
              partial ||= unpriced || (!tokens && !idle);
              if (apps && points != null && w.weighted) {
                // Only price the known subset. An unknown model isn't a
                // measured zero and also cannot invalidate BB's own share.
                if (!unpriced || cost > 0) {
                  apps.hermesTokens = tokens;
                  // A heartbeat never proves that the upload queue is empty.
                  // Only actual counters with zero weight can price at zero.
                  const estimate = (cost * points) / w.weighted;
                  if (estimate > 0 || (tokens > 0 && cost === 0 && checkedIn)) {
                    apps.hermes = estimate;
                    points += estimate;
                  }
                }
              } else if (!idle) {
                unmeasuredRemote = true;
                points = null;
                partial = true;
              }
            } catch {
              unmeasuredRemote = true;
              hermesUnavailable = true;
              points = null;
            }
            if (this.epoch !== epoch) return;
          }
          if (apps && points != null) breakdown.set(key, apps);
          // Only adjust this outgoing report. Keep staged records independent
          // of consent, including retries against a legacy Hub.
          if (calibrated && (w.tokens > 0 || unmeasuredRemote)) {
            for (const r of packet.records) {
              if (r.pool !== w.policy.pool || r.window !== label || r.end !== w.end) continue;
              r.used =
                r.used != null && points != null && w.used ? Math.min(100, (r.used / w.used) * points) : null;
            }
          }
          // A missing price must not change the plan's weight signature.
          // Do not use the fallback rate to compute points, app shares or grants.
          const scaleRate = rate ?? sharedPlanRate(w, sub?.planLabel ?? null);
          const scale = createHash("sha256")
            .update(JSON.stringify([weightSignature(w.policy), scaleRate]))
            .digest("hex")
            .slice(0, 16);
          // The calibrated publisher can have verified completed intervals
          // during a gap. These opt-in per-model subtotals are for display
          // only. Never substitute them for points or counter.used.
          const publisher = c.roster?.find((r) => r.pool === w.policy.pool)?.publisher;
          // With weighted reports enabled a BB guest can price its own
          // complete model rows, even when a different model is unknown.
          const guest = c.matchV1 && publisher && publisher !== c.member && complete && points == null
            ? bbPlanPreview(this.ledger, w) : undefined;
          const publishing = (c.admin && !w.policy.pool.startsWith("s.")) ||
            c.roster?.some((r) => r.pool === w.policy.pool && r.publishing && r.publisher === c.member);
          let candidates: Report["reference"];
          if (guest) {
            candidates = guest.models.flatMap(({ model, tokens, portion }) =>
              tokens && portion && portion > 0 ? [{ model, tokens, points: portion }] : []);
          } else if (c.matchV1 && publishing && calibrated && (aligned || previewOnly) &&
              w.deviceShare === 100 && points == null && w.mac?.checkedAt === w.asOf &&
              !w.calibrating && !w.inactive) {
            candidates = modelReference(w, sub.planLabel ?? "");
          }
          // A queued child has no published model yet. It must not erase
          // the verified costs of other models, nor supply their denominator.
          const reference = candidates?.flatMap((row) => {
            const model = publicLabel(row.model, 128);
            const record = packet.records.find((r) => r.pool === w.policy.pool && r.window === label &&
              r.end === w.end && r.model === model);
            return record && record.tokens >= row.tokens ? [{ ...row, model }] : [];
          });
          // Only new Hubs accept this display-only evidence. Cut the weights
          // at the provider poll, even if the durable upload is already ahead.
          const linked = binding?.subscription === w.subscription && binding.pool === w.policy.pool;
          let activity: Report["activity"];
          if (c.activityV1 && points == null && w.provider === "codex" && w.total &&
              w.asOf && w.end && w.end - w.start === 604800000 && !w.stale && !w.approximateStart &&
              w.asOf >= w.start && w.asOf < w.end && w.deviceShare === 100 && !w.inactive && !w.calibrating &&
              (!linked || agentWeight) && (!w.mac && !w.policy.includeDesktop ||
                calibrated && w.mac?.checkedAt === w.asOf)) {
            const dated = w.sessions.some(x => x.last > w.asOf!)
              ? this.ledger.windows(w.asOf, c.member, w.subscription, w.id)[0] : w;
            const models: NonNullable<Report["activity"]>["models"] = [];
            let unpriced = 0;
            for (const row of dated?.models ?? []) {
              if (!row.tokens) continue;
              const units = row.model === "codex-auto-review" && !w.policy.modelWeights?.[row.model]
                ? null : weightedUnits(row, w.policy.weights, w.policy.modelWeights);
              if (units == null || units <= 0) unpriced += row.tokens;
              else models.push({ model: publicLabel(row.model,128), tokens: row.tokens, units });
            }
            if (models.length && models.length <= 512 && unpriced <= sent.get(key)!)
              activity = {
                signature: createHash("sha256").update(weightSignature(w.policy)).digest("hex").slice(0,16),
                models, unpriced, ...(agentWeight && { agent: agentWeight }),
              };
          }
          (packet.reports ??= []).push({
            pool: w.policy.pool,
            window: label,
            end: w.end!,
            tokens: sent.get(key)!,
            scale,
            at: w.asOf ?? 0,
            meter: w.total,
            points,
            partial: partial || !!reference?.length || !!activity,
            ...(activity && { activity }),
            ...(reference?.length && { reference }),
          });
        }
        const prev = this.ledger.get<SharedWindow>("hubwin:" + windowKey(w.policy.pool, w.label, w.end!));
        if (prev && sent.has(key))
          packet.ack.push({
            pool: prev.pool,
            window: label,
            end: prev.end,
            version: prev.version,
          });
      }
      let raw;
      let reportsSent = packet.reports;
      // A single durable marker covers every window in the upload, even
      // across restart, queue cleanup, or a policy change during the POST.
      const before = this.receiptGap ? "pending" : this.ledger.get<AdmissionBarrier>("admissionBarrier");
      if (sent.size) this.ledger.set("admissionBarrier", "pending");
      // Older Hubs reject unknown fields before accepting any counters.
      // Remove at most two optional extensions, never the account match.
      let attempt = packet;
      for (;;) {
        try {
          raw = await this.request(c.url, "/v1/sync", attempt, token);
          break;
        } catch (e) {
          if (!(e instanceof Error && e.message === "HTTP 400") || this.epoch !== epoch) throw e;
          if (reportsSent?.some(r => r.activity)) {
            reportsSent = reportsSent.map(({ activity, ...report }) => report);
            attempt = { ...packet, reports: reportsSent };
          } else {
            if (!(attempt.reports || attempt.empty) || packet.records.some(r => r.match)) throw e;
            reportsSent = undefined;
            // Calibration only applies with reports. Reload the original
            // counters so an older Hub cannot mistake a share for usage.
            attempt = { records: queued.map(r => JSON.parse(r.body)), ack: packet.ack };
          }
        }
      }
      const result = response.parse(raw);
      if (this.epoch !== epoch) return;
      if (result.member !== c.member || result.device !== c.device) throw Error("identity");
      // A refused model in one pool must not invalidate another pool's
      // acknowledged baseline. Reject inconsistent receipts before dequeue.
      const rejected = new Set<string>();
      if (result.receipt) {
        const { accepted, expired, excluded, outdated } = result.receipt;
        const indexes = new Set(result.rejected);
        if (
          accepted + expired + excluded + outdated !== queued.length ||
          indexes.size !== excluded + outdated
        )
          throw Error("receipt");
        for (const i of indexes) {
          const r = packet.records[i];
          if (!r) throw Error("receipt");
          rejected.add(windowKey(r.pool, r.window, r.end));
        }
      }
      this.verified = createHash("sha256").update(token).digest("hex");
      const recent = result.admin ? recentAllocations(this.ledger, c, result.windows, local) : undefined;
      const barrier = nextBarrier(before, c, result);
      const matchedInvite = db.transaction(() => {
        // Clear the marker only in the same commit as the new receipts.
        this.ledger.set("admissionBarrier", barrier);
        // A withdrawn subscription must not leave a stale local allocation
        // or continue sending usage when it later becomes visible again.
        if (result.catalogV1 && result.roster)
          for (const sub of this.ledger.subscriptions()) {
            const pool = sub.policy.pool;
            if (
              pool &&
              c.roster?.some((r) => r.pool === pool && r.publisher && r.publisher !== c.member) &&
              !result.roster.some(
                (r) =>
                  r.pool === pool &&
                  r.provider === sub.provider &&
                  (!c.bindings || !Object.hasOwn(c.bindings, pool) || r.match === c.bindings[pool]),
              )
            ) {
              const listed = result.roster.find((r) => r.pool === pool && r.provider === sub.provider);
              if (listed && !listed.match && c.bindings?.[pool]) {
                // Pause until this same published account can be verified again.
                c.autoPools = [...(c.autoPools ?? []), pool];
              } else if (c.bindings) delete c.bindings[pool];
              this.ledger.configure(sub.key, { ...sub.policy, pool: "", shareDesktop: false });
            }
          }
        const remove = db.prepare("DELETE FROM aq_pending WHERE k=? AND body=?");
        for (const r of queued) remove.run(r.k, r.body);
        // Unmatched reports are read-only. Never use a peer's other reset,
        // plan or budget for this computer's dispatch or remaining quota.
        const unmatched: NonNullable<Connection["remote"]> = [];
        let count = 0,
          conflict = false;
        for (const sw of result.windows) {
          const key = windowKey(sw.pool, sw.window, sw.end);
          if (deferred.has(key)) continue;
          const w = local.get(key);
          if (!w || !sent.has(key)) {
            if (sw.members.some((m) => m.member !== c.member && m.lastSeen !== null))
              unmatched.push({
                pool: sw.pool,
                window: sw.window,
                end: sw.end,
                ...(sw.meter != null && { meter: sw.meter }),
                ...(sw.preview && { preview: sw.preview }),
                ...(sw.split && { split: sw.split }),
                members: sw.members.map(({ models, ...summary }) => summary),
              });
            if (
              windows.some(
                (x) =>
                  x.policy.pool === sw.pool &&
                  x.end === sw.end &&
                  publicLabel(x.label, 100) === sw.window.replace(/ · (?:T[0-9]+|W[0-9]+-[0-9a-f]{16})$/, ""),
              )
            )
              conflict = true;
            continue;
          }
          const slot = "hubwin:" + windowKey(sw.pool, w.label, w.end!);
          const previous = this.ledger.get<SharedWindow>(slot);
          if ((previous?.version ?? 0) > sw.version) continue;
          const { meter, preview, activity, ...matched } = sw;
          // Keep display weights out of ledger estimates, dated splits and guards.
          const shares = matched.members.map(m => m.independent ?? 0);
          if (activity) {
            matched.members = matched.members.map(({ independent, partialEstimate, projected, ...m }) => m);
          }
          const apps = breakdown.get(key);
          const remoteUsage = remote.get(key);
          if (remoteUsage?.preview &&
              (!result.admin || !reportsSent || !result.receipt?.accepted || rejected.has(key) ||
                !result.hermes?.some((h) => h.id === c.hermesQuota?.id && hermesContact(h, w.start, Date.now()))))
            delete remoteUsage.preview;
          if (
            remoteUsage?.memberZeroConfirmed &&
            (!reportsSent || !result.receipt?.accepted || rejected.has(key) || sw.meter !== 0)
          )
            delete remoteUsage.memberZeroConfirmed;
          // The roster can change between fetching the period and getting
          // the receipt, including in the sync immediately after Disconnect.
          if (apps?.hermes === 0) {
            const agent = result.hermes?.find((h) => h.id === c.hermesQuota?.id);
            if (!hermesContact(agent, w.start, Date.now())) delete apps.hermes;
          }
          // Hubs omit split for a single seat. Accept a calibrated local
          // breakdown only if the acknowledged member total agrees with it.
          if (!matched.split && sw.members.length === 1 && w.policy.shareCalibrated && c.reportsEnabled) {
            const only = sw.members[0];
            const report = packet.reports?.find((r) => windowKey(r.pool, r.window, r.end) === key);
            if (
              report &&
              only.member === c.member &&
              sw.deviceShare === 100 &&
              (w.tokens > 0 || only.used !== 0 || remoteUsage?.tokens)
            ) {
              const agrees =
                apps &&
                report.points != null &&
                only.used != null &&
                only.tokens === w.tokens &&
                only.used <= (w.total ?? 0) &&
                !rejected.has(key) &&
                Math.abs(only.used - apps.bb - apps.desktop - (apps.hermes ?? 0)) < 1e-8;
              matched.split = agrees ? (report.partial ? "partial" : "weighted") : "waiting";
            }
          }
          const linked = c.hermesQuota?.subscription === w.subscription && c.hermesQuota.pool === w.policy.pool;
          const mine = shares[matched.members.findIndex(m => m.member === c.member)];
          const next: SharedWindow = {
            ...matched,
            ...(activity && reportsSent && !!result.receipt?.accepted && !rejected.has(key) &&
              matched.split === "waiting" && w.asOf && meter === w.total && activity.meter === meter &&
              shares.every(n => n > 0) && shares.reduce((a,b) => a+b, 0) <= meter + 1e-8 &&
              (linked ? result.admin && activity.hermes && activity.hermes < mine && remoteUsage?.tokens &&
                result.hermes?.some(h => h.id === c.hermesQuota?.id && hermesContact(h, w.start, Date.now()))
                : !activity.hermes) && {
                activity: { ...activity, shares, at: w.asOf, start: w.start },
              }),
            ...(remoteUsage && {
              remoteUsage: {
                ...remoteUsage,
                ...(apps?.hermes != null && !rejected.has(key) && { estimate: apps.hermes }),
                ...(apps?.hermes === 0 && !rejected.has(key) && { zeroConfirmed: true }),
              },
            }),
            ...(apps && matched.split && !rejected.has(key) && { apps, appsAt: w.asOf! }),
            window: w.label,
            ...(matched.split &&
              !rejected.has(key) &&
              w.total != null &&
              w.estimate && {
                reading: w.total,
                rate: w.estimate.unitsPerPoint,
              }),
          };
          const prior = previous?.members.find((m) => m.member === c.member);
          if (prior?.ownerZero && (!result.receipt?.accepted || rejected.has(key))) {
            const owner = next.members.find((m) => m.member === c.member);
            if (owner?.lastSeen === prior.lastSeen && owner.used === 0) owner.ownerZero = prior.ownerZero;
          }
          // A missing heartbeat or a scan gap must not overwrite the last
          // usable split. Never carry it across changes of seat or quota.
          if (c.reportsEnabled && matched.split && matched.split !== "incompatible") {
            const sameSeats =
              previous &&
              previous.members.length === sw.members.length &&
              previous.members.every(
                (m, i) => m.member === sw.members[i].member && m.cap === sw.members[i].cap,
              ) &&
              previous.deviceShare === sw.deviceShare &&
              previous.allowance === sw.allowance;
            const last = sameSeats ? savedSplit(previous, c.member) : undefined;
            const accepted = !rejected.has(key) && !!result.receipt?.accepted &&
              !!reportsSent?.some((r) => windowKey(r.pool, r.window, r.end) === key);
            if (w.deviceShare === 100 && sw.deviceShare === 100 && !w.budget && w.policy.automatic !== false)
              rememberEstimates(next, sameSeats ? previous : undefined, w, c.member,
                result.roster?.find((r) => r.pool === sw.pool)?.publisher, accepted, linked);
            // A meter can tick on one device before the other. Only the
            // panels see this fallback, with the time of the matched poll.
            if (next.activity) {
              const { at, meter: total, shares, hermes } = next.activity;
              next.lastActivity = { at, total, shares, activity: hermes ? { hermes } : {} };
            } else if (sameSeats && matched.split === "waiting" && previous.lastActivity &&
                !!previous.lastActivity.activity?.hermes === linked &&
                (w.total == null || w.total >= previous.lastActivity.total)) {
              next.lastActivity = previous.lastActivity;
            }
            const reading = savedSplit(next, c.member);
            if (reading && w.asOf && !rejected.has(key)) {
              // Disconnect can remove the live estimate while repeating
              // exactly the same dated reading. Keep its measured zero.
              const keepZero =
                last?.hermesZeroConfirmed &&
                last.apps?.hermes === 0 &&
                (last.apps.hermesTokens ?? 0) > 0 &&
                last.at === w.asOf &&
                last.total === reading.total &&
                reading.shares.every((v, i) => v === last.shares[i]) &&
                reading.counts?.every((v, i) => v === last.counts?.[i]) &&
                apps &&
                apps.hermes == null &&
                apps.bb === last.apps.bb &&
                apps.desktop === last.apps.desktop &&
                apps.hermesTokens === last.apps.hermesTokens;
              next.savedSplit = {
                ...reading,
                at: w.asOf,
                ...(apps && { apps: keepZero ? last.apps : apps }),
                ...((apps?.hermes === 0 || keepZero) && { hermesZeroConfirmed: true }),
              };
              for (const m of next.members) delete m.lastEstimate;
            } else if (last && (w.total == null || w.total >= last.total)) {
              next.savedSplit = last;
            }
          }
          this.ledger.set(slot, next);
          if (!rejected.has(key)) {
            this.ledger.set("synced:" + w.id, sent.get(key) === w.tokens ? w.used : null);
            this.ledger.set("tokensSynced:" + w.id, sent.get(key));
          }
          count++;
        }
        const { hermesQuota, ...connection } = c;
        const matchedInvite = this.matchInvites(connection, result);
        const lastSync = Date.now();
        // Only a drained queue gives a safe restart point. Otherwise a
        // rollback could replay an old packet without advancing its sequence.
        this.ledger.set(
          "admissionCheckpoint",
          result.admin && result.receipt && !db.prepare("SELECT 1 FROM aq_pending LIMIT 1").get()
            ? { at: lastSync, seq: this.ledger.get<number>("seq") ?? 0 }
            : undefined,
        );
        this.ledger.set("connection", {
          ...connection,
          ...(hermesQuota && result.hermes?.some((h) => h.id === hermesQuota.id) && { hermesQuota }),
          lastSync,
          checkedAt: Date.now(),
          reachable: true,
          keyStatus: "accepted",
          catalogV1: !!result.catalogV1,
          matchV1: !!result.matchV1,
          activityV1: !!result.activityV1,
          contacts: result.contacts,
          weightedV1: !!result.weightedV1,
          issue: empty,
          roster: result.roster?.map(({ match, scope, ...row }) => row),
          receipt: result.receipt,
          remote: unmatched.sort(
            (a, b) =>
              Math.max(...b.members.map((m) => m.lastSeen ?? 0)) -
              Math.max(...a.members.map((m) => m.lastSeen ?? 0)),
          ),
          inviteTargets: result.inviteTargets,
          quotas: result.quotas,
          names: result.names,
          admin: result.admin,
          recentAllocations: recent,
          hermes: result.hermes,
          hermesDownload: result.hermesDownload,
          hermesUnavailable,
          error: result.receipt?.excluded
            ? "Hub declined usage. Check the pool and this device’s allocation."
            : result.receipt?.outdated
              ? "Hub has newer or higher counters. Check for a reused device key or a restored ledger."
              : conflict
                ? "Pool budgets or units differ."
                : !empty && count < windows.length - deferred.size
                  ? "Check pool ID and device allocation. Local limits apply to unmatched periods."
                  : null,
        });
        return matchedInvite;
      })();
      this.receiptGap = false;
      // Send the current window and receive the assigned cap in the same
      // action, even if BB first discovered the account after joining.
      if (matchedInvite && retryMatch && epoch === this.epoch) return this.perform(false);

      // A successful heartbeat alone says nothing about a deferred, skipped
      // or rejected window. Only this exchange can authorize the next action.
      const binding = c.hermesQuota;
      if (!binding || !result.admin || !result.weightedV1 || !result.receipt) return;
      return (key, pool, cap) => {
        if (key !== token || pool !== binding.pool || epoch !== this.epoch || this.pending) return false;
        if (barrier !== undefined || this.ledger.get("admissionBarrier") !== undefined)
          throw Error("Refresh usage and retry just over two minutes after the Hub reconnects.");
        const reducesQuota = (members: SharedWindow["members"]) =>
          members.reduce((sum, m) => sum + m.cap, cap) > 100 + 1e-9;
        const accepted = new Map<string, LocalWindow>();
        for (const sw of result.windows) {
          if (sw.pool !== pool || !reducesQuota(sw.members)) continue;
          const id = windowKey(pool, sw.window, sw.end);
          const sample = local.get(id);
          if (!sample) continue;
          if (!result.receipt?.accepted || rejected.has(id) || sent.get(id) !== sample.tokens) return false;
          // A fixed budget uses the acknowledged raw counters. It has no
          // calibrated plan report even when another period uses Hermes.
          if (!sample.budget) {
            const report = reportsSent?.find((r) => windowKey(r.pool, r.window, r.end) === id);
            if (!report || !remote.has(id) || (sw.members.length === 1 && sw.meter !== report.meter))
              return false;
          }
          accepted.set(id, sample);
        }
        // No later upload for another reset can authorize a still-fresh
        // old one. A superseded budget stops blocking after two minutes.
        if (recent?.some((r) => r.pool === pool && r.allocated + cap > 100 + 1e-9 && !accepted.has(r.id)))
          return false;
        return this.ledger.windows(Date.now(), c.member, binding.subscription).every((w) => {
          if (w.policy.pool !== pool || !w.end || (w.shared && !reducesQuota(w.members))) return true;
          const sample = accepted.get(windowKey(pool, wireLabel(w), w.end));
          if (!sample) return false;
          if (w.budget) return sample.budget === w.budget && sample.tokens === w.tokens;
          return sample.asOf === w.asOf && sample.total === w.total && !w.stale;
        });
      };
    } catch (e) {
      if (this.epoch === epoch)
        this.ledger.set("connection", {
          ...c,
          checkedAt: Date.now(),
          keyStatus:
            e instanceof Error && e.message === "secret"
              ? "missing"
              : e instanceof Error && e.message === "HTTP 401"
                ? "rejected"
                : "unverified",
          reachable: e instanceof Error && (/^HTTP 4\d\d$/.test(e.message) || e.message === "identity"),
          error: failure(e),
        });
    }
  }
}
