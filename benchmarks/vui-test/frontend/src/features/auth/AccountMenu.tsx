import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, KeyRound, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { useRef, type Ref } from "react";

import type { AuthSessionSnapshot } from "./sessionApi";

export type AccountPage = "profile" | "access" | "password";
export type SessionUser = NonNullable<AuthSessionSnapshot["user"]>;

export function accountInitials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toLocaleUpperCase();
}

export function AccountMenu({ user, current, trigger, onNavigate, onLogout }: {
  user: SessionUser;
  current: AccountPage | null;
  trigger: Ref<HTMLButtonElement>;
  onNavigate: (page: AccountPage) => void;
  onLogout: () => void;
}) {
  const navigating = useRef(false);
  const name = user.display_name || user.login;

  function select(page: AccountPage) {
    navigating.current = current !== page;
    onNavigate(page);
  }

  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger ref={trigger} className="account-trigger" aria-label={`Меню аккаунта: ${user.login}`}>
      <span className="account-avatar" aria-hidden="true">{accountInitials(name)}</span>
      <span className="account-trigger-name">{user.login}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="account-menu" align="end" sideOffset={7} collisionPadding={8}
        onCloseAutoFocus={(event) => {
          if (navigating.current) event.preventDefault();
          navigating.current = false;
        }}>
        <DropdownMenu.Item onSelect={() => select("profile")} aria-current={current === "profile" ? "page" : undefined}>
          <UserRound size={16} aria-hidden="true" />Профиль
        </DropdownMenu.Item>
        <DropdownMenu.Item onSelect={() => select("access")} aria-current={current === "access" ? "page" : undefined}>
          <ShieldCheck size={16} aria-hidden="true" />Мои права
        </DropdownMenu.Item>
        {user.provider === "local" && <DropdownMenu.Item onSelect={() => select("password")}
          aria-current={current === "password" ? "page" : undefined}>
          <KeyRound size={16} aria-hidden="true" />Изменить пароль
        </DropdownMenu.Item>}
        <DropdownMenu.Separator className="account-menu-divider" />
        <DropdownMenu.Item onSelect={onLogout} className="account-logout">
          <LogOut size={16} aria-hidden="true" />Выйти
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
