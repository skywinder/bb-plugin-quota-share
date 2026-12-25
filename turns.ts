import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { UsageEvent } from "./types.js";

const limit = 200;
export type Turn = {
  at: number;
  tokens: number;
  models: { model: string; tokens: number }[];
};

export function initTurns(db: Database.Database) {
  // Older versions insert into aq_events positionally. Keep its shape intact.
  db.exec("CREATE TABLE IF NOT EXISTS aq_turns (eventId TEXT PRIMARY KEY, turnKey TEXT NOT NULL)");
}

export function linkTurn(
  db: Database.Database,
  event: Pick<UsageEvent, "id" | "threadId" | "turnId" | "ambiguous" | "incomplete">,
) {
  // A recovered delta can span multiple turns. Do not guess missing boundaries.
  if (!event.turnId?.trim() || event.ambiguous || event.incomplete) return;
  const key = createHash("sha256")
    .update(JSON.stringify([event.threadId, event.turnId]))
    .digest("hex");
  db.prepare("INSERT OR IGNORE INTO aq_turns(eventId,turnKey) VALUES(?,?)").run(event.id, key);
}

export function threadTurns(db: Database.Database, threadId: string) {
  // Group by turn before limiting the result. A model fallback or provider session
  // change within the same BB turn does not start a second turn. The NULL group
  // includes legacy events and unresolved updates, without inventing a turn.
  const rows = db
    .prepare(
      `
    WITH per_model AS (
      SELECT t.turnKey, e.model, MAX(e.at) AS last, MAX(e.rowid) AS seq, SUM(e.tokens) AS tokens
      FROM aq_events e LEFT JOIN aq_turns t ON t.eventId=e.id
      WHERE e.threadId=?
      GROUP BY t.turnKey, e.model
    )
    SELECT turnKey IS NULL AS unlinked, MAX(last) AS at, SUM(tokens) AS tokens,
           COUNT(turnKey) OVER () AS turnCount,
           json_group_array(json_object('model',model,'tokens',tokens)) AS models
    FROM per_model
    GROUP BY turnKey
    ORDER BY unlinked DESC, at DESC, MAX(seq) DESC
    LIMIT ?
  `,
    )
    .all(threadId, limit + 1) as {
    unlinked: number;
    at: number;
    tokens: number;
    turnCount: number;
    models: string;
  }[];
  const turns: Turn[] = rows
    .filter((r) => !r.unlinked)
    .slice(0, limit)
    .map((r) => ({
      at: r.at,
      tokens: r.tokens,
      models: (JSON.parse(r.models) as Turn["models"]).sort((a, b) => b.tokens - a.tokens),
    }));
  return {
    turns,
    turnCount: rows[0]?.turnCount ?? 0,
    unlinkedTokens: rows[0]?.unlinked ? rows[0].tokens : 0,
  };
}
