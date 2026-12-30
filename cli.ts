import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { distribution } from "./distribution.js";
import { history } from "./history.js";
import type { Ledger } from "./ledger.js";
import type { Dashboard, Stat } from "./types.js";
import { count, percent, portionPercent, ratio, resetIn } from "./ui/format.js";

const json = { type: "boolean", description: "Print JSON" } as const;

// Adapter labels are free text. Only show short names and common plan tiers.
// Never serialize raw sessions, subscriptions, peer details or error strings.
function name(value: string) {
  const normalized = value.replace(/claude *\/ *gpt/gi, "Claude+GPT");
  return /^[\p{L}\p{N}][\p{L}\p{N} ._+()·-]{0,79}$/u.test(normalized) &&
    !/(?:^| )(?:sk-|ghp_|bearer |thr_|sess_|key[-_ ]|token[-_ ]|secret\b|api[-_ ]?key\b)|[\da-f]{20,}/i.test(
      normalized,
    )
    ? value
    : "—";
}
function plan(label?: string | null) {
  return (
    label
      ?.match(/\b(?:ultra|pro|plus|max(?:\s*(?:5|20)x)?|team|business|enterprise|free)\b/i)?.[0]
      .replace(/\s+/g, " ") ?? null
  );
}
function breakdown(models: Stat[]) {
  return models.map(({ model, tokens, input, output, cacheRead, cacheWrite, reasoning }) => ({
    model: name(model),
    tokens,
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
  }));
}

export function registerCli(bb: BbPluginApi, ledger: Ledger, snapshot: () => Dashboard, panel = snapshot) {
  bb.cli.register(
    defineCli({
      name: "quota-share-peers",
      summary: "Local BB usage and quotas",
      commands: {
        status: cliCommand({
          summary: "Show current plan and personal usage",
          options: { json },
          run({ options }) {
            const data = options.json ? snapshot() : panel();
            const windows = data.windows.map((w) => ({
              provider: name(w.provider),
              plan: plan(ledger.find(w.subscription)?.planLabel),
              label: name(w.label),
              asOf: w.asOf,
              start: w.start,
              end: w.end,
              total: w.total,
              personalUsed: w.source === "unknown" && !(w.shared && w.personalUsed) ? null : w.personalUsed,
              ...(!w.stale && w.localEstimate != null && { localEstimate: w.localEstimate }),
              cap: w.cap,
              allowance: w.allowance,
              tokens: w.tokens,
              ...(w.mac && { mac: w.mac }),
              source: w.source,
              budget: w.budget ?? w.policy.budget,
              unit: w.policy.unit ?? "tokens",
              action: w.policy.action ?? "wait",
              split: w.split,
              weighted: w.weighted,
              personalForecast: w.stale ? undefined : w.personalForecast,
              estimate: w.estimate && {
                unitsPerPoint: w.estimate.unitsPerPoint,
                method: w.estimate.method,
                samples: w.estimate.samples,
                points: w.estimate.points,
                reliable: w.estimate.reliable,
              },
              forecast:
                w.forecast && !w.stale
                  ? {
                      perHour: w.forecast.perHour,
                      projected: w.forecast.projected,
                      exhaustion: w.forecast.exhaustion,
                    }
                  : undefined,
              incomplete: !!w.incomplete,
              stale: w.stale,
              warning: !!w.warning,
              blocked: w.blocked,
              models: breakdown(w.models),
            }));
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify({ now: data.now, unassigned: data.unassigned, windows }),
              };
            const lines = windows.map((w, i) => {
              const row = data.windows[i];
              const pending = row.split === "waiting" ? distribution({ w: row, now: data.now, hub: data.hub }) : undefined;
              const estimate = pending?.me ?? w.localEstimate;
              const partial = pending && "ownPartialEstimate" in pending
                ? pending.ownPartialEstimate
                : row.partialLocal;
              const appsPartial = partial || row.partialLocal;
              const parts = pending?.apps ?? row.apps;
              const apps = !row.stale && !data.hub?.error && parts &&
                (pending?.me == null || Math.abs(pending.me - parts.bb - parts.desktop - (parts.hermes ?? 0)) < 1e-8)
                ? parts
                : undefined;
              return [
                w.provider,
                w.plan,
                w.label,
                "plan " + percent(row.latestTotal ?? w.total),
                apps
                  ? (appsPartial ? "this device partial estimate " : "this device ") +
                    portionPercent(apps.bb + apps.desktop, true)
                  : (estimate != null
                      ? partial
                        ? "partial estimate "
                        : "personal estimate "
                      : w.source === "budget"
                        ? "my budget "
                        : "my usage ") +
                    percent(estimate ?? w.personalUsed, w.source !== "budget") +
                    " of " +
                    percent(w.cap),
                apps?.hermes != null && "Hermes " + portionPercent(apps.hermes, true),
                apps &&
                  (appsPartial ? "my quota partial estimate " : "my quota ") +
                    portionPercent(apps.bb + apps.desktop + (apps.hermes ?? 0), true) +
                    " of " +
                    percent(w.cap),
                w.estimate?.method === "plan"
                  ? "plan estimate"
                  : w.estimate?.method === "observed"
                    ? "observed rate"
                    : null,
                resetIn(w.end, data.now),
                w.incomplete && "partial",
                w.stale && "stale",
                w.blocked ? (w.action === "reject" ? "rejected" : "paused") : w.warning ? "near cap" : null,
              ]
                .filter(Boolean)
                .join(" · ");
            });
            return { exitCode: 0, stdout: lines.join("\n") || "No plans yet." };
          },
        }),
        history: cliCommand({
          summary: "BB history for 7 or 30 calendar days, excluding Codex outside BB",
          options: {
            days: {
              type: "enum",
              values: ["7", "30"],
              default: "7",
              description: "Days including today",
            },
            json,
          },
          run({ options }) {
            const now = Date.now();
            const days = Number(options.days);
            const subscriptions = ledger.subscriptions().map((s) => {
              const h = history(ledger, s.key, days === 30 ? "30d" : "7d", now);
              return {
                provider: name(s.provider),
                plan: plan(s.planLabel),
                active: s.active,
                start: h.start,
                since: h.since,
                incomplete: h.incomplete,
                tokens: h.tokens,
                sessionCount: new Set(h.sessions.map((r) => JSON.stringify([r.threadId, r.session]))).size,
                days: h.days,
                models: breakdown(h.models),
              };
            });
            const tokens = subscriptions.reduce((sum, s) => sum + s.tokens, 0);
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify({ now, days, tokens, subscriptions, scope: "bb" }),
              };
            const lines = ["BB · Last " + days + " days · " + count(tokens) + " tokens"];
            for (const s of subscriptions) {
              lines.push(
                [
                  s.provider,
                  s.plan,
                  !s.active && "inactive",
                  percent(ratio(s.tokens, tokens)) + " of BB tokens",
                  count(s.tokens) + " tokens",
                  s.incomplete && "partial",
                ]
                  .filter(Boolean)
                  .join(" · "),
              );
              for (const m of s.models)
                lines.push(
                  "  " +
                    m.model +
                    " · " +
                    percent(ratio(m.tokens, s.tokens)) +
                    " of subscription tokens · " +
                    count(m.tokens) +
                    " tokens",
                );
            }
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
      },
    }),
  );
}
