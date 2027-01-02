import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { Stat } from "./types.js";

export type RolloutStep = Stat & {
  // In-memory evidence only. A fork can start at the parent's high-water mark.
  cumulative?: Omit<Stat, "model">;
  missingPrefix?: true;
  at: number;
  total: number;
  trigger: string | null;
  turn: string;
  plan: string;
  resets: { minutes: number; end: number; used?: number }[];
};

type Identity = { id: string; account: string; originator: string };

// Read to a fixed EOF using positional reads. The caller owns the open file.
// Bound memory even for very large attachments or unterminated records. Avoid
// decoding non-meter records beyond the short envelope used for selection.
async function readRecords(file: FileHandle, signal: AbortSignal, consume: (line: string) => void) {
  signal.throwIfAborted();
  const { size } = await file.stat();
  const block = Buffer.allocUnsafe(256 * 1024);
  const maxRecord = 1024 * 1024;
  let pending = Buffer.alloc(0);
  let skipping = false;
  for (let offset = 0; offset < size; ) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(block, 0, Math.min(block.length, size - offset), offset);
    if (!bytesRead) throw Error("Codex rollout changed");
    offset += bytesRead;
    const chunk = block.subarray(0, bytesRead);
    let start = 0;
    while (start < bytesRead) {
      const newline = chunk.indexOf(10, start);
      const part = chunk.subarray(start, newline === -1 ? bytesRead : newline);
      if (!skipping) {
        if (pending.length + part.length > maxRecord) {
          // Do not carry a prior turn across an oversized context record.
          if (relevant(pending.length >= 256 ? pending : Buffer.concat([pending, part.subarray(0, 256)])))
            consume("");
          skipping = true;
        } else if (newline === -1 && offset < size) {
          pending = Buffer.concat([pending, part]);
          if (pending.length >= 256 && !relevant(pending)) skipping = true;
          break;
        } else {
          const line = pending.length ? Buffer.concat([pending, part]) : part;
          if (relevant(line)) consume(line.toString("utf8"));
        }
      }
      pending = Buffer.alloc(0);
      if (newline === -1) break;
      skipping = false;
      start = newline + 1;
    }
  }
  signal.throwIfAborted();
}

function relevant(line: Buffer) {
  const prefix = line.toString("latin1", 0, 256);
  const type = /"type"\s*:\s*"([^"]+)"/.exec(prefix)?.[1];
  return (
    type === "session_meta" ||
    type === "turn_context" ||
    (type === "event_msg" && /"(?:task_started|task_complete|turn_aborted|token_count)"/.test(prefix))
  );
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function usage(last: Record<string, unknown>, delta: number) {
  const {
    total_tokens: tokens,
    input_tokens: gross,
    output_tokens: output,
    cached_input_tokens: cached = 0,
    cache_write_input_tokens: cacheWrite = 0,
    reasoning_output_tokens: reasoning = 0,
  } = last;
  if (
    !count(tokens) ||
    !tokens ||
    tokens > delta ||
    !count(gross) ||
    !count(output) ||
    !count(cached) ||
    !count(cacheWrite) ||
    cached > gross ||
    !count(reasoning) ||
    gross + output !== tokens ||
    reasoning > output
  )
    return;
  // A native Codex meter reports cache reads and writes within input.
  // Output already contains reasoning, so it never contributes a second time.
  const cacheRead = last.cache_read_input_tokens ?? cached;
  if (!count(cacheRead) || cacheRead + cacheWrite > gross) return;
  return { tokens, input: gross - cacheRead - cacheWrite, output, cacheRead, cacheWrite, reasoning };
}

function limits(value?: Record<string, unknown>) {
  const resets: RolloutStep["resets"] = [];
  const plan =
    value?.limit_id === "codex" &&
    typeof value.plan_type === "string" &&
    /^[a-z0-9_ -]{1,48}$/i.test(value.plan_type)
      ? value.plan_type.toLowerCase().trim()
      : "";
  // Some BB records have a Codex reset and meter but no tier. Preserve
  // these for matching a local BB step. They cannot establish a profile.
  if (value?.limit_id === "codex" && (plan || value.plan_type == null)) {
    for (const window of [value.primary, value.secondary] as Record<string, unknown>[]) {
      const minutes = window?.window_minutes;
      const seconds = window?.resets_at;
      const used = window?.used_percent;
      if (count(minutes) && minutes && count(seconds) && seconds && count(seconds * 1000))
        resets.push({
          minutes,
          end: seconds * 1000,
          ...(typeof used === "number" && used >= 0 && used <= 100 && { used }),
        });
    }
  }
  return { plan, resets };
}

export async function parseRollout(file: FileHandle, meta: Identity, signal: AbortSignal) {
  const steps: RolloutStep[] = [];
  const duplicateTimes: number[] = [],
    partialTimes: number[] = [];
  let verified = false,
    watermark = 0,
    invalid = 0;
  let task: string | undefined,
    forkedFrom: string | undefined,
    turn = "",
    model = "",
    trigger: string | null = null;
  const reset = () => {
    task = undefined;
    turn = model = "";
    trigger = null;
  };
  const fail = () => {
    throw Error("Unverified Codex rollout");
  };
  await readRecords(file, signal, (line) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      if (!verified) return fail();
      reset();
      invalid++;
      return;
    }
    const p = row?.payload;
    // Forks may include the parent's metadata after the child's header. Never
    // rebind the file or reset the high-water mark upon seeing another header.
    if (!verified) {
      if (
        row?.type !== "session_meta" ||
        !meta.id ||
        !meta.account ||
        !meta.originator ||
        p?.id !== meta.id ||
        p.creator_account_id !== meta.account ||
        p.originator !== meta.originator
      )
        return fail();
      if (typeof p.forked_from_id === "string" && /^[a-z0-9-]{1,96}$/i.test(p.forked_from_id))
        forkedFrom = p.forked_from_id;
      verified = true;
      return;
    }
    if (row?.type === "turn_context") {
      turn = model = "";
      if (
        typeof p?.turn_id !== "string" ||
        !p.turn_id ||
        (task && p.turn_id !== task) ||
        typeof p.model !== "string" ||
        !/^[a-z0-9][a-z0-9._:/-]{0,95}$/i.test(p.model)
      ) {
        invalid++;
        return;
      }
      turn = p.turn_id;
      model = p.model;
      return;
    }
    if (row?.type !== "event_msg") return;
    if (p?.type === "task_started") {
      reset();
      const raw = p.turn_attribution?.turn_trigger;
      if (
        typeof p.turn_id !== "string" ||
        !p.turn_id ||
        (raw != null && (typeof raw !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(raw)))
      ) {
        invalid++;
        return;
      }
      task = p.turn_id;
      trigger = raw ?? null;
      return;
    }
    if (p?.type === "task_complete" || p?.type === "turn_aborted") {
      reset();
      return;
    }
    if (p?.type !== "token_count" || p.info == null) return;
    const at =
      typeof row.timestamp === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(row.timestamp)
        ? Date.parse(row.timestamp)
        : NaN;
    const total = p.info.total_token_usage?.total_tokens;
    if (!count(total) || total < watermark) {
      invalid++;
      return;
    }
    if (total === watermark) {
      if (count(at) && at) duplicateTimes.push(at);
      else invalid++;
      return;
    }
    // Always advance, even without a usable rate window. A later snapshot of
    // the same work cannot be credited to a new plan, turn or reset.
    const delta = total - watermark;
    watermark = total;
    const last = usage(p.info.last_token_usage ?? {}, delta);
    if (!turn || !model || (p.turn_id != null && p.turn_id !== turn) || !count(at) || !at || !last) {
      invalid++;
      return;
    }
    if (last.tokens < delta) partialTimes.push(at);
    const cumulative = usage(p.info.total_token_usage, total);
    steps.push({
      ...(cumulative && { cumulative }),
      ...last,
      ...(last.tokens < delta && { missingPrefix: true as const }),
      at,
      total,
      model,
      trigger,
      turn: createHash("sha256").update(turn).digest("hex").slice(0, 24),
      ...limits(p.rate_limits),
    });
  });
  if (!verified) fail();
  return {
    ...(forkedFrom && steps[0]?.missingPrefix && steps[0].cumulative && { forkedFrom }),
    steps,
    invalid,
    duplicates: duplicateTimes.length,
    partial: partialTimes.length,
    duplicateTimes,
    partialTimes,
  };
}
