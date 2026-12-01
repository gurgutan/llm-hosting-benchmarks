import { getAuthSnapshot } from "../auth/sessionApi";

const prefix = "vui:event:";

export function isEventPage(hash: string): boolean {
  return hash === "#event" || hash.startsWith("#event=");
}

export function readEvent(hash: string, storage: Pick<Storage, "getItem">, sessionId: string | null = null): Record<string, unknown> | null {
  const id = hash.slice("#event=".length);
  if (!/^[-\w]+$/.test(id)) return null;
  try {
    const value: unknown = JSON.parse(storage.getItem(`${prefix}${id}`) ?? "null");
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (sessionId) {
      const event = record.event;
      return record.__vui_event_transfer === 1 && record.session_id === sessionId && event !== null && typeof event === "object" && !Array.isArray(event)
        ? event as Record<string, unknown> : null;
    }
    return record.__vui_event_transfer === 1 ? null : record;
  } catch { return null; }
}

export function loadEvent(sessionId: string | null = getAuthSnapshot()?.session_id ?? null): Record<string, unknown> | null {
  try { return readEvent(window.location.hash, window.sessionStorage, sessionId); }
  catch { return null; }
}

export function openEvent(event: Record<string, unknown>, sessionId: string | null = getAuthSnapshot()?.session_id ?? null): void {
  const serialized = JSON.stringify(sessionId ? { __vui_event_transfer: 1, session_id: sessionId, event } : event);
  const id = crypto.randomUUID();
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = `event=${id}`;
  const child = window.open("about:blank", "_blank");
  if (!child) throw new Error("Разрешите открытие новой вкладки и повторите попытку.");
  try {
    child.opener = null;
    child.sessionStorage.setItem(`${prefix}${id}`, serialized);
    child.location.replace(url.href);
  } catch {
    child.close();
    throw new Error("Не удалось передать событие. Проверьте доступность хранилища браузера.");
  }
}
