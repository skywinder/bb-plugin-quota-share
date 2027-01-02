import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Row = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
export type ChildLaunch = { session: string; parentTurn?: string; childRef?: string; model?: string };

// Model ids, never presentation text, instructions, tool results or a parent's default.
function modelId(value: unknown) {
  if (typeof value !== "string") return;
  const id = value.trim();
  if (/^[a-z0-9][a-z0-9._:/-]{0,95}$/i.test(id) && !/^(unknown|auto|default|inherit)$/i.test(id)) return id;
}

// Only look up a short tail of launch metadata when BB actually opens a child.
// Normalized Codex delegations usually expose a child reference but no model.
export async function childLaunches(bb: BbPluginApi, threadId: string, rows: Row[], signal: AbortSignal) {
  const launches = new Map<number, ChildLaunch>();
  let starts: Row[] = [];
  let before = 0;
  for (const row of [...rows].reverse()) {
    if (row.type !== "turn/started" || row.scope.kind !== "turn" || !row.data.parentToolCallId) continue;
    const { parentToolCallId, providerThreadId: session } = row.data;
    const launch: ChildLaunch = { session };
    launches.set(row.seq, launch);
    if (!session || signal.aborted) continue;
    if (!before || (starts.length === 32 && starts[31].seq >= row.seq)) {
      before = row.seq;
      try {
        starts = await bb.sdk.threads.events.list({
          threadId,
          beforeSeq: before,
          order: "desc",
          limit: 32,
          types: ["item/started"],
          signal,
        });
      } catch {
        // A missing launch is not a reason to lose a usage event.
        break;
      }
    }
    const matches = starts.filter(
      (e) =>
        e.type === "item/started" &&
        e.seq < row.seq &&
        e.data.providerThreadId === session &&
        e.data.item.id === parentToolCallId,
    );
    const start = matches[0];
    if (
      matches.length !== 1 ||
      start.type !== "item/started" ||
      start.scope.kind !== "turn" ||
      start.scope.turnId === row.scope.turnId
    )
      continue;
    launch.parentTurn = start.scope.turnId;
    const item = start.data.item;
    if (
      item.type === "delegation" &&
      !!item.childRef &&
      item.childRef !== session &&
      /^[a-z0-9._:-]{1,128}$/i.test(item.childRef)
    )
      launch.childRef = item.childRef;
    if (
      item.type === "toolCall" &&
      !item.server &&
      ["spawnAgent", "spawn_agent", "collaboration.spawn_agent"].includes(item.tool)
    )
      launch.model = modelId(item.arguments?.model);
  }
  return launches;
}

// The outer session can be the parent. A context snapshot must identify
// the delegated session AND the same child turn to be usable.
export function childResponse(row: Row, launch: ChildLaunch) {
  if (row.scope.kind !== "turn" || !launch.session) return;
  if (row.type === "provider/modelFallback" && row.data.providerThreadId === launch.session)
    return modelId(row.data.fallbackModel);
  if (
    row.type !== "thread/contextWindowUsage/updated" ||
    !launch.childRef ||
    row.data.providerThreadId !== launch.session
  )
    return;
  const snapshot = row.data.contextWindowUsage.snapshot;
  if (
    snapshot &&
    snapshot.estimated === false &&
    !row.data.contextWindowUsage.estimated &&
    snapshot.providerSessionId === launch.childRef &&
    snapshot.providerTurnId === row.scope.turnId
  )
    return modelId(snapshot.model);
}
