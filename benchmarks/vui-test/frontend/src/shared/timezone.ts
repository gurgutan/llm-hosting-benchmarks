export const TIMEZONE_EXPERIMENT_ENABLED = import.meta.env.VITE_WORKSPACE_TIMEZONE !== "false";

type TimezoneResolution = { zone: string; warning: string | null };
type TimeInputResult = { iso: string | null; error: string | null };

type FormatMode = "full" | "time" | "input";
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string, mode: FormatMode): Intl.DateTimeFormat {
  const key = `${zone}:${mode}`;
  const cached = formatters.get(key);
  if (cached) return cached;
  const instance = new Intl.DateTimeFormat(mode === "input" ? "en-CA" : "ru-RU", {
    timeZone: zone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    ...(mode === "time" ? {} : { year: "numeric", month: "2-digit", day: "2-digit" } as const),
    ...(mode === "full" ? { fractionalSecondDigits: 3 } as const : {}),
    ...(mode === "input" ? { numberingSystem: "latn" } : {}),
  });
  if (formatters.size >= 64) formatters.delete(formatters.keys().next().value!);
  formatters.set(key, instance);
  return instance;
}

export function resolveTimezone(selection = "browser", enabled = TIMEZONE_EXPERIMENT_ENABLED): TimezoneResolution {
  if (!enabled) return { zone: "UTC", warning: null };
  try {
    const zone = selection === "browser" ? Intl.DateTimeFormat().resolvedOptions().timeZone : selection;
    new Intl.DateTimeFormat("ru-RU", { timeZone: zone }).format();
    if (!zone) throw new RangeError("Missing timezone");
    return { zone, warning: null };
  } catch {
    return { zone: "UTC", warning: "Часовой пояс недоступен. Используется UTC." };
  }
}

function timestamp(value: unknown): Date {
  return typeof value === "string" || typeof value === "number" ? new Date(value) : new Date(NaN);
}

export function formatTimestamp(value: unknown, zone: string, timeOnly = false): string {
  const date = timestamp(value);
  if (value === null || value === undefined) return "—";
  if (!Number.isFinite(date.getTime())) return String(value);
  return formatter(zone, timeOnly ? "time" : "full").format(date);
}

function civilInput(date: Date, zone: string): string {
  const parts = formatter(zone, "input").formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const fraction = String(date.getUTCMilliseconds()).padStart(3, "0");
  return `${fields.year.padStart(4, "0")}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}:${fields.second}.${fraction}`;
}

export function toZonedInput(iso: string, zone: string): string {
  const date = timestamp(iso);
  return Number.isFinite(date.getTime()) ? civilInput(date, zone) : "";
}

function normalizedInput(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match) return null;
  const normalized = `${match[1]}:${match[2] ?? "00"}.${(match[3] ?? "").padEnd(3, "0")}`;
  const date = new Date(`${normalized}Z`);
  return Number.isFinite(date.getTime()) && date.toISOString() === `${normalized}Z` ? normalized : null;
}

function matchingInstants(civil: string, zone: string): number[] {
  const target = Date.parse(`${civil}Z`);
  const offsets = new Set<number>();
  for (let hours = -48; hours <= 48; hours += 6) {
    const probe = target + hours * 3_600_000;
    offsets.add(Date.parse(`${civilInput(new Date(probe), zone)}Z`) - probe);
  }
  return [...offsets].map((offset) => target - offset)
    .filter((instant) => civilInput(new Date(instant), zone) === civil);
}

export function parseZonedInput(value: string, zone: string): TimeInputResult {
  const civil = normalizedInput(value);
  if (!civil) return { iso: null, error: "Укажите корректные дату и время." };
  const matches = matchingInstants(civil, zone);
  if (!matches.length) return { iso: null, error: "Это время не существует из-за перевода часов. Выберите другое время." };
  if (matches.length > 1) return { iso: null, error: "Это время неоднозначно из-за перевода часов. Выберите другое время." };
  return { iso: new Date(matches[0]).toISOString(), error: null };
}

export function timezoneOptions(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const fallback = ["UTC", "Europe/Moscow", "Asia/Yekaterinburg"];
  return [...new Set([...fallback, ...(intl.supportedValuesOf?.("timeZone") ?? [])])];
}
