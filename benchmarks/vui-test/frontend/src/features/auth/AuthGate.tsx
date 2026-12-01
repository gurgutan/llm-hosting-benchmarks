import { lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";

import { AuthContext } from "./AuthContext";
import { discoverSession, getAuthState, revalidateSession, subscribeAuth } from "./sessionApi";
import "./auth.css";

export { useAuth } from "./AuthContext";

const LocalAuth = lazy(() => import("./LocalAuth"));
const checkingSession = <main className="auth-center"><p role="status">Проверяем сеанс…</p></main>;

export function AuthGate({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(subscribeAuth, getAuthState);
  useEffect(() => { void discoverSession(); }, []);
  useEffect(() => {
    const check = () => { if (document.visibilityState === "visible") void revalidateSession(); };
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  if (state.status === "loading") return checkingSession;
  if (state.status === "unavailable") return <main className="auth-center"><section className="auth-card">
    <h1>Сеанс недоступен</h1><p>Не удалось проверить сеанс. Проверьте подключение и повторите попытку.</p>
    <button type="button" onClick={() => void discoverSession(true)}>Повторить</button>
  </section></main>;
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  if (!snapshot.enabled) return <AuthContext.Provider value={{ enabled: false, snapshot, searchHeaderActions: null }}>{children}</AuthContext.Provider>;
  return <Suspense fallback={checkingSession}>
    <LocalAuth snapshot={snapshot} notice={state.notice}>{children}</LocalAuth>
  </Suspense>;
}
