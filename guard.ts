import type {
  BbPluginApi,
  MessageDispatchHookContext,
  MessageDispatchHookDecision,
} from "@get-bb/plugin-sdk";
import { Ledger, matches, subKey, type LocalWindow } from "./ledger.js";
import type { Pause, UsageEvent } from "./types.js";

type Hold = { info: Pause; window: string; ids: string[]; turnId?: string; permitUntil?: number };
type Allowed = { subscription: string; turnId?: string; at: number };
// A fresh dispatch may have no provider default yet. Queue rows retain the
// requested model; never infer it from a previous turn (including fallbacks).
function dispatchModel(ctx: MessageDispatchHookContext) {
  const known = (value: string | null) => {
    const model = value?.trim();
    return model && !/^(unknown|auto|default)$/i.test(model) ? model : undefined;
  };
  const explicit = known(ctx.requestedExecution.model);
  if (explicit) return explicit;
  const queued = known(ctx.queuedMessages[0]?.model);
  return queued && ctx.queuedMessages.every((m) => known(m.model) === queued) ? queued : undefined;
}

function activeLimit(w: LocalWindow) {
  if (w.source === "automatic" || w.policy.stopActive === false || w.policy.action === "notify")
    return false;
  const grace = w.policy.stopGrace ?? 0;
  if (!grace) return true;
  // A missing rate on one model must not hide a confirmed overrun on another.
  const device = w.used ?? w.minimum ?? 0;
  const personal = w.personalUsed ?? w.personalMinimum ?? 0;
  return device + 1e-9 >= w.allowance + grace || personal + 1e-9 >= w.cap + grace;
}

const blockedReason = (w: LocalWindow) => {
  const mark = w.source === "budget" ? "" : "≈";
  const n = (value: number) => mark + Number(value.toFixed(2)) + "%";
  const detail =
    w.used == null
      ? "порог достигнут по учтённым моделям · полная оценка пока недоступна"
      : w.personalUsed != null && w.personalUsed >= w.cap
        ? "личная квота " + n(w.personalUsed) + " из " + w.cap + "%"
        : "этот компьютер " + n(w.used ?? 0) + " из " + Number(w.allowance.toFixed(2)) + "%";
  return (
    "Quota Share · " +
    w.provider +
    " · " +
    w.label +
    (w.mac?.checkedAt ? " · BB + Codex Desktop" : "") +
    " · " +
    detail +
    (w.source === "budget"
      ? w.policy.unit === "weighted"
        ? " взвешенного бюджета"
        : " бюджета токенов"
      : "") +
    (w.estimate ? " · автооценка" + (w.estimate.reliable ? "" : " с низкой точностью") : "") +
    (w.stale ? " · данные требуют обновления" : "")
  );
};

export class Guard {
  private limits: LocalWindow[] = [];
  private activeCount = new Map<string, number>();
  private holds = new Map<string, Hold>();
  private allowed = new Map<string, Allowed>();
  private stopping = new Map<string, { turnId: string }>();
  private disposed = false;
  constructor(
    private bb: BbPluginApi,
    private ledger: Ledger,
    private update: () => void,
  ) {
    for (const h of ledger.list<Hold>("hold:")) {
      if (h.info.state === "pending") h.info.state = h.ids.length ? "queued" : "stopped";
      if (h.info.state === "stopping") h.info.state = "unconfirmed";
      delete h.permitUntil;
      this.holds.set(h.info.threadId, h);
    }
  }
  dispose() {
    this.disposed = true;
  }
  private remember(id: string, h?: Hold) {
    if (this.disposed) return;
    if (!h && !this.holds.has(id)) return;
    if (h) this.holds.set(id, h);
    else this.holds.delete(id);
    this.ledger.set("hold:" + id, h);
    this.update();
  }
  refresh(windows: LocalWindow[]) {
    const active = this.ledger.subscriptions().filter((s) => s.active);
    const keys = new Set(active.map((s) => s.key));
    this.activeCount.clear();
    for (const { provider } of active)
      this.activeCount.set(provider, (this.activeCount.get(provider) ?? 0) + 1);
    // Resolve the priority before dispatch. Advisory windows never queue,
    // refuse or interrupt work, even if their threshold has been reached.
    this.limits = windows
      .filter((w) => w.blocked && keys.has(w.subscription) && w.policy.action !== "notify")
      .sort((a, b) => Number(b.policy.action === "reject") - Number(a.policy.action === "reject"));
    const now = Date.now();
    for (const [id, h] of this.holds) {
      const w = this.limits.find((w) => w.id === h.window);
      if (!w || (w.end !== null && w.end <= now) || (w.policy.action === "reject" && h.info.count > 0)) {
        this.remember(id);
        continue;
      }
      if (h.permitUntil && h.permitUntil < now) {
        delete h.permitUntil;
        h.info.state = h.ids.length ? "queued" : "stopped";
        this.remember(id, h);
      }
    }
  }
  get paused() {
    return [...this.holds.values()].map((h) => h.info);
  }
  // No I/O over the network or scanning of session history in BB's dispatch lock.
  dispatch(ctx: MessageDispatchHookContext): MessageDispatchHookDecision {
    const id = ctx.thread.id,
      now = Date.now();
    const { providerId } = ctx.requestedExecution;
    const model = dispatchModel(ctx);
    const host = ctx.host?.id;
    const singleHost = !host && this.activeCount.get(providerId) === 1;
    const matching = this.limits.filter(
      (w) =>
        w.provider === providerId &&
        (singleHost || w.host === (host ?? "local")) &&
        (!w.end || w.end > now) &&
        (!model || matches(model, w.group)),
    );
    const w = matching[0];
    const ids = ctx.queuedMessages.map((m) => m.id),
      h = this.holds.get(id);
    if (
      w &&
      ids.length <= 1 &&
      /^\/compact$/i.test(ctx.input.text.trim()) &&
      ctx.input.blocks.every((b) => b.type === "text") &&
      matching.every((x) => x.policy.allowCompact !== false)
    )
      return { action: "proceed" };
    const sameQueue = h && h.ids.length === ids.length && h.ids.every((v, i) => v === ids[i]);
    if (!w) {
      // A retry may now have an explicit model outside the exhausted family.
      if (ids.length && sameQueue) this.remember(id);
      return { action: "proceed" };
    }
    const same = sameQueue && h.window === w.id;
    if (same && h.permitUntil && h.permitUntil >= now && (ids.length > 0 || ctx.initiator === "user")) {
      this.allowed.set(id, { subscription: w.subscription, at: now });
      this.remember(id);
      return { action: "proceed" };
    }
    const reject = w.policy.action === "reject";
    const reason =
      !model && w.group
        ? blockedReason(w) +
          " · модель не определена. " +
          (reject ? "Уточните модель." : "Уточните модель или разрешите отправку один раз.")
        : blockedReason(w);
    if (reject) {
      // The host refuses this attempt outright. A queued approval cannot
      // be reused for another send after a stricter window takes priority.
      if (sameQueue && h.info.count > 0) this.remember(id);
      return { action: "reject", message: reason };
    }
    // A concurrent unrelated send cannot consume the user's queued approval.
    if (!h?.permitUntil || h.permitUntil < now) {
      if (
        !h ||
        h.window !== w.id ||
        h.info.state !== "queued" ||
        h.info.reason !== reason ||
        (!h.ids.length && ids.length)
      ) {
        this.remember(id, {
          window: w.id,
          ids,
          info: {
            threadId: id,
            title: ctx.thread.title ?? "",
            reason,
            state: "queued",
            count: ids.length || 1,
          },
        });
      }
    }
    return { action: "wait", reason, recheckAt: w.end ?? now + 60_000 };
  }
  async resume(threadId: string) {
    const h = this.holds.get(threadId);
    if (!h || !["queued", "stopped"].includes(h.info.state))
      throw Error("Ожидание не найдено. Обновите данные.");
    const queued = h.info.state === "queued";
    if (queued) {
      const rows = await this.bb.sdk.threads.queuedMessages.list({ threadId });
      const group: string[] = [];
      for (const row of rows) {
        group.push(row.id);
        if (!row.groupWithNext) break;
      }
      if (!group.length) {
        this.remember(threadId);
        throw Error("Сообщение больше не в очереди.");
      }
      if (this.holds.get(threadId) !== h) throw Error("Очередь изменилась, повторите проверку.");
      if (
        (h.ids.length > 0 && JSON.stringify(group) !== JSON.stringify(h.ids)) ||
        group.length !== h.info.count
      ) {
        this.remember(threadId, { ...h, ids: group, info: { ...h.info, count: group.length } });
        throw Error("Состав очереди изменился. Проверьте группу в треде перед отправкой.");
      }
      h.ids = group;
    }
    h.permitUntil = Date.now() + 5 * 60_000;
    h.info.state = "pending";
    this.remember(threadId, h);
    if (queued) await this.bb.experimental_hooks.recheck("message.dispatch");
  }
  finished(threadId: string, turnId?: string) {
    const probe = this.stopping.get(threadId);
    if (probe && (!turnId || probe.turnId === turnId)) this.stopping.delete(threadId);
    const a = this.allowed.get(threadId);
    if (!a?.turnId || !turnId || a.turnId === turnId) this.allowed.delete(threadId);
    const h = this.holds.get(threadId);
    if (
      h &&
      (!turnId || !h.turnId || h.turnId === turnId) &&
      ["unconfirmed", "stopping"].includes(h.info.state)
    ) {
      h.info.state = "stopped";
      this.remember(threadId, h);
    }
  }
  async onUsage(e: UsageEvent) {
    const id = e.threadId;
    // Historical reconciliation is not a signal to interrupt today's turn.
    // BB can only stop an entire thread. Missing evidence leaves the dispatch
    // hold in force without interrupting a possibly unrelated active turn.
    if (
      this.disposed ||
      e.ambiguous ||
      e.incomplete ||
      !e.turnId?.trim() ||
      this.stopping.has(id) ||
      Math.abs(Date.now() - e.at) > 60_000
    )
      return;
    const key = subKey(e),
      a = this.allowed.get(id);
    if (a && a.subscription === key && e.at >= a.at - 1000) {
      if (!a.turnId) a.turnId = e.turnId;
      if (a.turnId === e.turnId && Date.now() - a.at < 3_600_000) return;
      this.allowed.delete(id);
    }
    const w = this.limits.find(
      (x) =>
        x.subscription === key &&
        activeLimit(x) &&
        matches(e.model, x.group) &&
        x.start <= e.at &&
        (!x.end || e.at < x.end),
    );
    if (!w) return;
    const probe = { turnId: e.turnId };
    this.stopping.set(id, probe);
    const canStop = () =>
      !this.disposed &&
      this.stopping.get(id) === probe &&
      Math.abs(Date.now() - e.at) <= 60_000 &&
      this.limits.some(
        (row) =>
          row.id === w.id && activeLimit(row) && row.start <= e.at && (!row.end || row.end > Date.now()),
      );

    const info: Pause = {
      threadId: id,
      title: e.title ?? "",
      reason: blockedReason(w),
      state: "stopping",
      count: 0,
    };
    try {
      const t = await this.bb.sdk.threads.get({ threadId: id });
      if (!canStop() || t.id !== id || t.providerId !== e.provider || t.status !== "active") return;
      const [last] = await this.bb.sdk.threads.events.list({
        threadId: id,
        order: "desc",
        types: ["turn/started", "turn/completed", "system/thread/interrupted", "client/turn/rejected"],
        limit: 1,
      });
      if (
        !canStop() ||
        !last ||
        last.type !== "turn/started" ||
        last.scope.kind !== "turn" ||
        last.scope.turnId !== e.turnId
      )
        return;
      const hold = { info, window: w.id, ids: [], turnId: e.turnId };
      this.remember(id, hold);
      const stopped = await this.bb.sdk.threads.stop({ threadId: id });
      if (this.disposed || this.holds.get(id)?.info !== info || info.state !== "stopping") return;
      info.state = stopped.status === "idle" || stopped.status === "error" ? "stopped" : "unconfirmed";
      this.remember(id, hold);
    } catch {
      // A failed lookup is not an attempted stop. Only surface unconfirmed
      // status if the stop itself failed and the hold is still current.
      if (!this.disposed && this.holds.get(id)?.info === info && info.state === "stopping") {
        info.state = "unconfirmed";
        this.remember(id, { info, window: w.id, ids: [], turnId: e.turnId });
      }
    } finally {
      if (this.stopping.get(id) === probe) this.stopping.delete(id);
    }
  }
}
