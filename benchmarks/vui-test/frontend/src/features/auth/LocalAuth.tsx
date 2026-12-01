import { FileText, Search, Settings2 } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { isEventPage } from "../event/transfer";
import { AccountMenu, type AccountPage, type SessionUser } from "./AccountMenu";
import { AuthContext } from "./AuthContext";
import { canOpenManagement } from "./managementSections";
import { OwnAccess } from "./OwnAccess";
import { PasswordForm } from "./PasswordForm";
import { login, logout, type AuthSessionSnapshot } from "./sessionApi";
import { SettingsSkeleton } from "./SettingsUi";

const SettingsSurface = lazy(async () => ({ default: (await import("./SettingsSurface")).SettingsSurface }));

export default function LocalAuth({ children, snapshot, notice }: {
  children: ReactNode;
  snapshot: AuthSessionSnapshot;
  notice: string | null;
}) {
  if (!snapshot.session_id || !snapshot.user) return <LoginForm notice={notice} />;
  return <SignedIn key={snapshot.session_id} snapshot={snapshot} user={snapshot.user}>{children}</SignedIn>;
}

function SignedIn({ children, snapshot, user }: {
  children: ReactNode;
  snapshot: AuthSessionSnapshot;
  user: SessionUser;
}) {
  const [screen, setScreen] = useState<"app" | "settings" | AccountPage>("app");
  const [passwordReturn, setPasswordReturn] = useState<"app" | "profile">("app");
  const [searchHeaderActions, setSearchHeaderActions] = useState<HTMLDivElement | null>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const mayAdmin = canOpenManagement(snapshot.permissions);
  const activeScreen = screen === "settings" && !mayAdmin ? "app" : screen;
  const eventTab = isEventPage(window.location.hash);

  useEffect(() => {
    if (screen === "settings" && !mayAdmin) setScreen("app");
  }, [mayAdmin, screen]);

  useLayoutEffect(() => {
    if (activeScreen !== "app" || !opener.current) return;
    const target = opener.current.isConnected ? opener.current : searchButton.current;
    target?.focus({ preventScroll: true });
    opener.current = null;
  }, [activeScreen]);

  function openScreen(next: "settings" | AccountPage, button: HTMLButtonElement | null) {
    if (activeScreen === "app") opener.current = button;
    if (next === "password" && activeScreen !== "password") setPasswordReturn(activeScreen === "profile" ? "profile" : "app");
    setScreen(next);
  }

  return <AuthContext.Provider value={{ enabled: true, snapshot, searchHeaderActions }}>
    <div className="auth-shell">
      <header className="app-header auth-toolbar">
        <div className="app-brand"><span className="brand-mark" aria-hidden="true">V</span><strong>Log Explorer</strong></div>
        <nav className="auth-nav" aria-label="Основная навигация">
          <button ref={searchButton} type="button" aria-current={activeScreen === "app" ? "page" : undefined}
            onClick={() => { opener.current = null; setScreen("app"); }}>
            {eventTab ? <><FileText size={16} aria-hidden="true" />Событие</> : <><Search size={16} aria-hidden="true" />Поиск</>}
          </button>
          {mayAdmin && <button type="button" aria-current={activeScreen === "settings" ? "page" : undefined}
            onClick={(event) => openScreen("settings", event.currentTarget)}>
            <Settings2 size={16} aria-hidden="true" />Управление
          </button>}
        </nav>
        <div className="auth-toolbar-end">
          <div ref={setSearchHeaderActions} className="auth-search-actions" hidden={activeScreen !== "app"} />
          <AccountMenu user={user} trigger={accountTrigger}
            current={activeScreen === "app" || activeScreen === "settings" ? null : activeScreen}
            onNavigate={(page) => openScreen(page, accountTrigger.current)} onLogout={() => void logout().catch(() => {})} />
        </div>
      </header>
      <div className="auth-content">
        <div className="auth-main" hidden={activeScreen !== "app"}>{children}</div>
        {activeScreen === "password" && <PasswordForm onClose={() => setScreen(passwordReturn)} />}
        {(activeScreen === "access" || activeScreen === "profile") && <OwnAccess key={activeScreen} user={user}
          permissions={snapshot.permissions} page={activeScreen}
          onChangePassword={() => openScreen("password", accountTrigger.current)} />}
        {activeScreen === "settings" && <Suspense fallback={<main className="vui-settings">
          <SettingsSkeleton label="Загрузка управления…" />
        </main>}><SettingsSurface snapshot={snapshot} /></Suspense>}
      </div>
    </div>
  </AuthContext.Provider>;
}

function LoginForm({ notice }: { notice: string | null }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try { await login(name, password); }
    catch (reason) { setError(reason instanceof Error && reason.name !== "AbortError" ? reason.message : "Не удалось войти"); }
    finally { setPassword(""); setBusy(false); }
  }
  return <main className="auth-center"><form className="auth-card" onSubmit={(event) => void submit(event)}>
    <h1>Вход в VUI</h1>
    {notice && <p role="status">{notice}</p>}
    <label>Логин<input autoComplete="username" autoFocus required maxLength={128} value={name} onChange={(event) => setName(event.target.value)} /></label>
    <label>Пароль<input type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={busy}>{busy ? "Входим…" : "Войти"}</button>
  </form></main>;
}
