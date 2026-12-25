const integer = new Intl.NumberFormat("ru-RU");
const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export const count = (value: number) => integer.format(value);
export const dateTime = (ms: number | null) => (ms ? date.format(ms) : "нет данных");

export function shortCount(value: number) {
  if (value < 10_000) return count(value);
  if (value < 1_000_000) return decimal.format(value / 1_000) + " тыс.";
  return decimal.format(value / 1_000_000) + " млн";
}

export function percent(value: number | null, estimate = false) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value > 0 && value < 0.1) return "<0,1%";
  if (value > 99.95 && value < 100) return "<100%";
  return (estimate && value !== 0 ? "≈" : "") + decimal.format(value) + "%";
}

export function ratio(used: number | null, limit: number | null) {
  return used === null || limit === null || limit <= 0 ? null : (used / limit) * 100;
}

export function resetIn(end: number | null, now: number): string {
  if (!end) return "Сброс неизвестен";
  const minutes = Math.ceil((end - now) / 60_000);
  if (minutes <= 0) return "Ожидается сброс";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const duration = days
    ? days + " дн. " + (hours % 24) + " ч"
    : hours
      ? hours + " ч " + (minutes % 60) + " мин"
      : minutes + " мин";
  return "Сброс через " + duration;
}
