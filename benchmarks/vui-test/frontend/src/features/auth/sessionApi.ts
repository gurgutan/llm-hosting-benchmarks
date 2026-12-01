import type { components } from "../../shared/api/schema";

export type AuthSessionSnapshot = components["schemas"]["AuthSessionSnapshot"];
export type AuthState = {
  status: "loading" | "ready" | "unavailable";
  snapshot: AuthSessionSnapshot | null;
  notice: string | null;
};

const anonymous: AuthSessionSnapshot = { enabled: true, user: null, session_id: null, permissions: [] };
let state: AuthState = { status: "loading", snapshot: null, notice: null };
let generation = 0;
let sessionAbort = new AbortController();
let discovery: Promise<void> | null = null;
let revalidation: Promise<void> | null = null;
let refreshing: { sessionId: string; promise: Promise<boolean> } | null = null;
let localLock: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("vui-auth-session");

export function getAuthState(): AuthState { return state; }
export function getAuthSnapshot(): AuthSessionSnapshot | null { return state.snapshot; }
export function subscribeAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: AuthState) {
  const before = state.snapshot?.session_id ?? null;
  const after = next.snapshot?.session_id ?? null;
  if (before !== after) {
    generation += 1;
    sessionAbort.abort();
    sessionAbort = new AbortController();
    if (before) clearSensitiveLocation();
  }
  state = next;
  listeners.forEach((listener) => listener());
}

function clearSensitiveLocation() {
  if (typeof window === "undefined") return;
  const eventId = window.location.hash.match(/^#event=([-\w]+)$/)?.[1];
  if (eventId) {
    try { window.sessionStorage.removeItem(`vui:event:${eventId}`); } catch { /* Storage may be unavailable. */ }
  }
  const hash = window.location.hash.startsWith("#event") ? "#event" : "";
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${hash}`);
}

function closeSession(notice: string | null = null) {
  publish({ status: "ready", snapshot: anonymous, notice });
}

function announce(type: "ended" | "started", sessionId: string) {
  channel?.postMessage({ type, sessionId });
}

function sessionChanged(sessionId: string) {
  if (state.snapshot?.session_id !== sessionId) return;
  closeSession("Сеанс изменился. Проверяем текущего пользователя.");
  announce("ended", sessionId);
  void discoverSession(true);
}

class SessionChanged extends Error {}

async function checkSessionResponse(response: Response, sessionId: string) {
  const actual = response.headers.get("X-VUI-Session");
  if (actual && actual !== sessionId) throw new SessionChanged();
  if (response.status !== 409) return;
  const body = await response.clone().json().catch(() => null) as { error_details?: { code?: string } } | null;
  if (body?.error_details?.code === "AUTH_SESSION_CHANGED") throw new SessionChanged();
}

if (channel) channel.onmessage = (event: MessageEvent<unknown>) => {
  const message = event.data as { type?: unknown; sessionId?: unknown } | null;
  if (!message || typeof message.sessionId !== "string") return;
  const current = state.snapshot?.session_id;
  if (message.type === "ended" && current === message.sessionId) {
    closeSession("Сеанс завершён.");
  } else if (message.type === "started" && current !== message.sessionId) {
    if (current) closeSession("Сеанс изменился в другой вкладке.");
    void discoverSession(true);
  }
};

async function withSessionLock<T>(action: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request("vui-auth-session", action);
  }
  const result = localLock.then(action);
  localLock = result.then(() => {}, () => {});
  return result;
}

function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if ((init.method ?? "GET").toUpperCase() !== "GET") headers.set("X-VUI-Request", "1");
  return fetch(`/api/v1/auth/${path}`, { ...init, headers, credentials: "same-origin", cache: "no-store" });
}

async function readSnapshot(response: Response): Promise<AuthSessionSnapshot> {
  if (!response.ok) throw new Error("Хранилище сеансов недоступно");
  const snapshot = await response.json() as AuthSessionSnapshot;
  if (typeof snapshot.enabled !== "boolean" || !Array.isArray(snapshot.permissions)
    || (snapshot.session_id !== null && typeof snapshot.session_id !== "string")
    || (snapshot.user === null) !== (snapshot.session_id === null)) {
    throw new Error("Не удалось проверить сеанс");
  }
  const actual = response.headers.get("X-VUI-Session");
  if (actual && actual !== snapshot.session_id) throw new Error("Не удалось проверить сеанс");
  return snapshot;
}

async function currentSnapshot(): Promise<AuthSessionSnapshot> {
  return readSnapshot(await request("session"));
}

async function refreshLocked(expectedSession: string | null): Promise<AuthSessionSnapshot | null> {
  const current = await currentSnapshot();
  if (!current.enabled) return expectedSession ? null : current;
  if (current.session_id) {
    if (expectedSession && current.session_id !== expectedSession) throw new SessionChanged();
    return current;
  }
  const response = await request("refresh", {
    method: "POST", headers: expectedSession ? { "X-VUI-Session": expectedSession } : undefined,
  });
  if (expectedSession) await checkSessionResponse(response, expectedSession);
  if (response.status === 401) return null;
  const refreshed = await readSnapshot(response);
  return refreshed.session_id && (!expectedSession || refreshed.session_id === expectedSession) ? refreshed : null;
}

export function discoverSession(force = false): Promise<void> {
  if (discovery) return force ? discovery.then(() => discoverSession(true)) : discovery;
  if (!force && state.status !== "loading") return Promise.resolve();
  const started = generation;
  discovery = (async () => {
    try {
      let snapshot = await currentSnapshot();
      if (snapshot.enabled && !snapshot.session_id) {
        snapshot = await withSessionLock(() => refreshLocked(null)) ?? anonymous;
      }
      if (started === generation) publish({ status: "ready", snapshot, notice: state.notice });
    } catch {
      if (started === generation) publish({ status: "unavailable", snapshot: null, notice: null });
    }
  })().finally(() => { discovery = null; });
  return discovery;
}

async function refreshSession(sessionId: string): Promise<boolean> {
  if (refreshing?.sessionId === sessionId) return refreshing.promise;
  const started = generation;
  const promise = (async () => {
    try {
      const snapshot = await withSessionLock(() => refreshLocked(sessionId));
      if (started !== generation || state.snapshot?.session_id !== sessionId) return false;
      if (snapshot?.session_id === sessionId) {
        publish({ status: "ready", snapshot, notice: null });
        return true;
      }
    } catch (reason) {
      if (reason instanceof SessionChanged) { sessionChanged(sessionId); return false; }
      /* A session that cannot be checked must no longer expose its UI. */
    }
    if (started === generation && state.snapshot?.session_id === sessionId) {
      closeSession("Сеанс завершён. Войдите снова.");
      announce("ended", sessionId);
    }
    return false;
  })().finally(() => { if (refreshing?.promise === promise) refreshing = null; });
  refreshing = { sessionId, promise };
  return promise;
}

export function revalidateSession(): Promise<void> {
  if (revalidation) return revalidation;
  const sessionId = state.snapshot?.session_id;
  if (!sessionId || state.status !== "ready") return Promise.resolve();
  const started = generation;
  revalidation = (async () => {
    try {
      const snapshot = await currentSnapshot();
      if (started !== generation) return;
      if (!snapshot.enabled) {
        publish({ status: "ready", snapshot, notice: null });
      } else if (!snapshot.session_id) {
        await refreshSession(sessionId);
      } else if (snapshot.session_id !== sessionId) {
        sessionChanged(sessionId);
      } else {
        publish({ status: "ready", snapshot, notice: null });
      }
    } catch {
      if (started === generation) publish({ status: "unavailable", snapshot: null, notice: null });
    }
  })().finally(() => { revalidation = null; });
  return revalidation;
}

function aborted(): DOMException { return new DOMException("Сеанс изменился", "AbortError"); }

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  if (url.origin !== window.location.origin) throw new TypeError("Доступен только тот же источник");
  const sessionId = state.snapshot?.enabled ? state.snapshot.session_id : null;
  const started = generation;
  const original = input instanceof Request ? input.clone() : input;
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers.set("X-VUI-Request", "1");
  if (sessionId) headers.set("X-VUI-Session", sessionId);
  const signal = sessionId
    ? AbortSignal.any([sessionAbort.signal, ...(init.signal ? [init.signal] : []), ...(input instanceof Request ? [input.signal] : [])])
    : init.signal;
  const options = { ...init, headers, signal, credentials: "same-origin" as const, cache: sessionId ? "no-store" as const : init.cache };
  let response = await fetch(input, options);
  if (sessionId && started !== generation) throw aborted();
  if (sessionId) {
    try { await checkSessionResponse(response, sessionId); }
    catch { sessionChanged(sessionId); throw aborted(); }
  }
  if (response.status !== 401 || !sessionId) return response;
  if (!await refreshSession(sessionId)) throw aborted();
  if (started !== generation) throw aborted();
  response = await fetch(original, options);
  if (started !== generation) throw aborted();
  try { await checkSessionResponse(response, sessionId); }
  catch { sessionChanged(sessionId); throw aborted(); }
  if (response.status === 401) {
    closeSession("Сеанс завершён. Войдите снова.");
    announce("ended", sessionId);
  }
  return response;
}

export async function login(loginName: string, password: string): Promise<void> {
  const started = generation;
  await withSessionLock(async () => {
    if (started !== generation) throw aborted();
    const response = await request("login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login: loginName, password }),
    });
    if (response.status === 401) throw new Error("Неверный логин или пароль");
    if (response.status === 429) throw new Error("Слишком много попыток входа. Попробуйте позже.");
    const snapshot = await readSnapshot(response);
    if (!snapshot.enabled || !snapshot.session_id || started !== generation) throw aborted();
    publish({ status: "ready", snapshot, notice: null });
    announce("started", snapshot.session_id);
  });
}

export async function logout(): Promise<void> {
  const sessionId = state.snapshot?.session_id;
  if (!sessionId) return;
  closeSession("Вы вышли из системы.");
  announce("ended", sessionId);
  try {
    await withSessionLock(async () => {
      const response = await request("logout", { method: "POST", headers: { "X-VUI-Session": sessionId } });
      try { await checkSessionResponse(response, sessionId); }
      catch { if (!state.snapshot?.session_id) void discoverSession(true); return; }
      if (!response.ok) throw new Error("Не удалось завершить сеанс на сервере");
    });
  } catch (reason) {
    if (!state.snapshot?.session_id) closeSession("Не удалось завершить сеанс на сервере. Проверьте подключение.");
    throw reason;
  }
}

export class PasswordChangeError extends Error {}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const sessionId = state.snapshot?.session_id;
  if (!sessionId) throw aborted();
  const started = generation;
  await withSessionLock(async () => {
    if (started !== generation) throw aborted();
    const send = () => request("password", {
      method: "POST", headers: { "Content-Type": "application/json", "X-VUI-Session": sessionId },
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
    let response = await send();
    try {
      await checkSessionResponse(response, sessionId);
      if (response.status === 401 && await refreshLocked(sessionId)) {
        response = await send();
        await checkSessionResponse(response, sessionId);
      }
    } catch (reason) {
      if (reason instanceof SessionChanged) { sessionChanged(sessionId); throw aborted(); }
      throw reason;
    }
    if (started !== generation) throw aborted();
    if (response.status === 401) {
      closeSession("Сеанс завершён. Войдите снова.");
      announce("ended", sessionId);
      throw aborted();
    }
    if (response.status === 400) {
      const body = await response.json().catch(() => null) as { error_details?: { code?: string } } | null;
      if (body?.error_details?.code === "AUTH_PASSWORD") throw new PasswordChangeError("Текущий пароль не подтверждён.");
    }
    if (!response.ok) throw new Error("Не удалось изменить пароль");
    closeSession("Пароль изменён. Войдите снова.");
    announce("ended", sessionId);
  });
}
