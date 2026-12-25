import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { history } from "./history.js";
import type { Ledger } from "./ledger.js";
import type { Dashboard, Stat } from "./types.js";
import { count, percent, resetIn } from "./ui/format.js";

const json = { type: "boolean", description: "Вывести JSON" } as const;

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

export function registerCli(bb: BbPluginApi, ledger: Ledger, snapshot: () => Dashboard) {
  bb.cli.register(
    defineCli({
      name: "quota-share-peers",
      summary: "Локальные квоты и расход токенов в BB",
      commands: {
        status: cliCommand({
          summary: "Последние показания подписок и личных квот",
          options: { json },
          run({ options }) {
            const data = snapshot();
            const windows = data.windows.map((w) => ({
              provider: name(w.provider),
              plan: plan(ledger.find(w.subscription)?.planLabel),
              label: name(w.label),
              asOf: w.asOf,
              start: w.start,
              end: w.end,
              total: w.total,
              personalUsed:
                w.source === "unknown" && !(w.shared && w.personalUsed) ? null : w.personalUsed,
              cap: w.cap,
              allowance: w.allowance,
              tokens: w.tokens,
              ...(w.mac && { mac: w.mac }),
              source: w.source,
              budget: w.budget ?? w.policy.budget,
              unit: w.policy.unit ?? "tokens",
              action: w.policy.action ?? "wait",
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
            const lines = windows.map((w) =>
              [
                w.provider,
                w.plan,
                w.label,
                "всего " + percent(w.total),
                (w.source === "budget" ? "мой бюджет " : "мой расход ") +
                  percent(w.personalUsed, w.source !== "budget") +
                  " из " +
                  percent(w.cap),
                w.estimate?.method === "plan"
                  ? "оценка тарифа"
                  : w.estimate?.method === "observed"
                    ? "по наблюдениям"
                    : null,
                count(w.tokens) + " ток.",
                w.mac &&
                  "BB " +
                    count(w.mac.bbTokens) +
                    " · Codex Desktop " +
                    (w.mac.checkedAt ? count(w.mac.desktopTokens) : "—") +
                    " · " +
                    w.mac.status,
                resetIn(w.end, data.now),
                w.incomplete && "неполные данные",
                w.stale && "устарело",
                w.blocked
                  ? w.action === "reject"
                    ? "отклонение"
                    : "пауза"
                  : w.warning
                    ? "близко к лимиту"
                    : null,
              ]
                .filter(Boolean)
                .join(" · "),
            );
            return { exitCode: 0, stdout: lines.join("\n") || "Нет данных о подписках." };
          },
        }),
        history: cliCommand({
          summary: "Журнал BB за 7 или 30 календарных дней без Codex Desktop",
          options: {
            days: {
              type: "enum",
              values: ["7", "30"],
              default: "7",
              description: "Число дней, включая сегодня",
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
                sessionCount: new Set(h.sessions.map((r) => JSON.stringify([r.threadId, r.session])))
                  .size,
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
            const lines = ["BB · За " + days + " дн. · " + count(tokens) + " ток."];
            for (const s of subscriptions) {
              lines.push(
                [
                  s.provider,
                  s.plan,
                  !s.active && "неактивна",
                  count(s.tokens) + " ток.",
                  s.incomplete && "неполные данные",
                ]
                  .filter(Boolean)
                  .join(" · "),
              );
              for (const m of s.models) lines.push("  " + m.model + " · " + count(m.tokens) + " ток.");
            }
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
      },
    }),
  );
}
