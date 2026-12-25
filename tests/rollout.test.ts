import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseRollout } from "../rollout.js";

const identity = { id: "child", account: "private-account", originator: "bb" };
const timestamp = "2030-01-01T00:15:03.678Z";
const record = (type: string, payload: object) => JSON.stringify({ timestamp, type, payload });
const meta = record("session_meta", {
  id: identity.id,
  originator: identity.originator,
  creator_account_id: identity.account,
  forked_from_id: "parent",
  instructions: "private text",
});
function turn(id: string, model: string, trigger: string | null = null) {
  return [
    record("event_msg", {
      type: "task_started",
      turn_id: id,
      turn_attribution: { turn_trigger: trigger },
    }),
    record("turn_context", { turn_id: id, model }),
  ];
}
const task = turn("private-turn", "gpt-6.2-sol");
const plan = {
  limit_id: "codex",
  plan_type: "Pro",
  primary: { window_minutes: 300, resets_at: 1893477600 },
  secondary: { window_minutes: 10080, resets_at: 1894060800 },
};
function usage(total: number, rate: unknown = plan, overrides = {}) {
  return record("event_msg", {
    type: "token_count",
    rate_limits: rate,
    info: {
      total_token_usage: { total_tokens: total },
      last_token_usage: {
        total_tokens: 120,
        input_tokens: 100,
        cached_input_tokens: 80,
        output_tokens: 20,
        reasoning_output_tokens: 9,
        ...overrides,
      },
    },
  });
}

async function parse(lines: string[], meta = identity, signal = new AbortController().signal) {
  const dir = await mkdtemp(join(tmpdir(), "quota-share-rollout-"));
  const file = await open(join(dir, "events"), "wx+");
  try {
    await file.writeFile(lines.join("\n"));
    return await parseRollout(file, meta, signal);
  } finally {
    try {
      expect((await file.stat()).isFile()).toBe(true);
    } finally {
      await file.close();
      await rm(dir, { recursive: true });
    }
  }
}

it("retains only meter fields, the active turn model and a non-identifying turn key", async () => {
  const r = await parse([
    meta,
    record("session_meta", { id: "parent" }),
    ...task,
    usage(120),
    record("event_msg", { type: "task_complete" }),
    ...turn("session-2", "gpt-6.3-astra", "composer"),
    usage(240),
  ]);
  expect(r).toMatchObject({ invalid: 0, duplicates: 0, partial: 0 });
  expect(r.steps).toHaveLength(2);
  expect(r.steps[0]).toEqual({
    model: "gpt-6.2-sol",
    turn: expect.stringMatching(/^[\da-f]{24}$/),
    trigger: null,
    at: Date.parse(timestamp),
    plan: "pro",
    total: 120,
    tokens: 120,
    input: 20,
    cacheRead: 80,
    cacheWrite: 0,
    output: 20,
    reasoning: 9,
    resets: [
      { minutes: 300, end: 1893477600000 },
      { minutes: 10080, end: 1894060800000 },
    ],
  });
  expect(r.steps[1]).toMatchObject({ model: "gpt-6.3-astra", trigger: "composer", total: 240 });
  expect(r.steps[1].turn).not.toEqual(r.steps[0].turn);
  expect(JSON.stringify(r)).not.toMatch(/private|child|parent/);
});

it("advances the watermark even without rates and never replays across models or resets", async () => {
  const r = await parse([
    meta,
    ...task,
    usage(120, null),
    usage(120),
    usage(100),
    usage(470, { ...plan, limit_id: "other" }),
    record("event_msg", { type: "token_count", info: null }),
    ...turn("two", "codex-auto-review", "guardian_review"),
    usage(470),
    usage(590),
  ]);
  expect(r).toMatchObject({
    invalid: 1,
    duplicates: 2,
    partial: 1,
    duplicateTimes: [Date.parse(timestamp), Date.parse(timestamp)],
    partialTimes: [Date.parse(timestamp)],
  });
  expect(r.steps.map((s) => [s.plan, s.resets.length, s.tokens])).toEqual([
    ["", 0, 120],
    ["", 0, 120],
    ["pro", 2, 120],
  ]);
});

it("requires the file header to match the index, including the account and originator", async () => {
  for (const key of ["account", "id", "originator"]) {
    await expect(parse([meta, ...task, usage(120)], { ...identity, [key]: "another" })).rejects.toThrow(
      "Unverified",
    );
  }
  await expect(parse([...task, meta, usage(120)])).rejects.toThrow("Unverified");
  await expect(parse([])).rejects.toThrow("Unverified");
  await expect(parse([meta], identity, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("rejects invalid totals and categories even when a later row repeats the same cumulative value", async () => {
  const r = await parse([
    meta,
    ...task,
    usage(120, plan, { cached_input_tokens: 101 }),
    usage(120),
    usage(240, plan, { reasoning_output_tokens: 21 }),
    usage(360, plan, { input_tokens: 101 }),
    usage(480, plan, { total_tokens: 121 }),
    usage(600, plan, { output_tokens: -1 }),
    usage(720, plan, { cache_write_input_tokens: 2, cached_input_tokens: 78 }),
  ]);
  expect(r).toMatchObject({ invalid: 5, duplicates: 1 });
  expect(r.steps).toHaveLength(1);
  expect(r.steps[0]).toMatchObject({
    input: 20,
    cacheRead: 78,
    cacheWrite: 2,
    reasoning: 9,
    output: 20,
    tokens: 120,
  });
});

it("does not use the previous model before the next turn has a matching context", async () => {
  const next = turn("id-2", "gpt-6.1-terra");
  const r = await parse([
    meta,
    ...task,
    usage(120),
    next[0],
    usage(240),
    task[1],
    usage(360),
    next[1],
    usage(480),
  ]);
  expect(r.steps.map((s) => [s.model, s.total])).toEqual([
    ["gpt-6.2-sol", 120],
    ["gpt-6.1-terra", 480],
  ]);
});

it("streams past large attachments and handles split rows and an incomplete tail", async () => {
  const fake = record("response_item", { type: "token_count", text: "x".repeat(1300000) });
  const partial = usage(240).slice(0, -8);
  const prefix = [meta, ...task, fake].join("\n") + "\n";
  const pad = "x".repeat(6 * 256 * 1024 - prefix.length - 7);
  const r = await parse([prefix + pad, usage(120), partial]);
  expect(r.invalid).toBe(1);
  expect(r.steps.map((s) => s.total)).toEqual([120]);
});
