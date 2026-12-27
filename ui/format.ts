const integer = new Intl.NumberFormat("en-US");
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const hundredths = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export const count = (value: number) => integer.format(value);
export const dateTime = (ms: number | null) => (ms ? date.format(ms) : "—");

export function shortCount(value: number) {
  if (value < 10_000) return count(value);
  if (value < 1_000_000) return decimal.format(value / 1_000) + "K";
  return decimal.format(value / 1_000_000) + "M";
}

export function percent(value: number | null, estimate = false) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value > 0 && value < 0.1) return "<0.1%";
  if (value > 99.95 && value < 100) return "<100%";
  return (estimate && value !== 0 ? "≈" : "") + decimal.format(value) + "%";
}

// A small session can consume much less than a tenth of the whole plan.
export function portionPercent(value: number | null, estimate: boolean) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value > 0 && value < 0.01) return "<0.01%";
  if (value >= 99.995 && value < 100) return "<100%";
  return (estimate && value !== 0 ? "≈" : "") + hundredths.format(value) + "%";
}

export function ratio(used: number | null, limit: number | null) {
  return used === null || limit === null || limit <= 0 ? null : (used / limit) * 100;
}

export function resetIn(end: number | null, now: number): string {
  if (!end) return "Reset unknown";
  const minutes = Math.ceil((end - now) / 60_000);
  if (minutes <= 0) return "Reset pending";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const duration = days
    ? days + "d " + (hours % 24) + "h"
    : hours
      ? hours + "h " + (minutes % 60) + "m"
      : minutes + "m";
  return "Resets in " + duration;
}
