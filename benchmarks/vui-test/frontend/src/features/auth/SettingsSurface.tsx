import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { AccessAdmin } from "./AccessAdmin";
import { SearchAdmin } from "./SearchAdmin";
import { managementGroups, type ManagementSection } from "./managementSections";
import { SettingsHeader } from "./SettingsUi";
import type { AuthSessionSnapshot } from "./sessionApi";
import "./settings.css";

const railQuery = "(min-width: 48rem)";

export function SettingsSurface({ snapshot }: { snapshot: AuthSessionSnapshot }) {
  const permissions: readonly string[] = snapshot.permissions;
  const permissionKey = permissions.join(",");
  const groups = managementGroups.map((group) => ({
    name: group.name,
    sections: group.sections.filter((item) => item.permissions.some((permission) => permissions.includes(permission))),
  })).filter((group) => group.sections.length);
  const available = groups.flatMap((group) => group.sections);
  const [selected, setSelected] = useState<ManagementSection | undefined>(available[0]?.id);
  const [focused, setFocused] = useState<ManagementSection | null>(null);
  const [vertical, setVertical] = useState(() => window.matchMedia?.(railQuery).matches ?? false);
  const navId = useId();
  const current = available.find((item) => item.id === selected) ?? available[0];

  useEffect(() => {
    const media = window.matchMedia?.(railQuery);
    if (!media) return;
    const update = () => setVertical(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const previousKey = vertical ? "ArrowUp" : "ArrowLeft";
    const nextKey = vertical ? "ArrowDown" : "ArrowRight";
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const position = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (position < 0) return;
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : event.key === previousKey ? (position - 1 + tabs.length) % tabs.length
        : event.key === nextKey ? (position + 1) % tabs.length : null;
    if (target === null) return;
    event.preventDefault();
    tabs[target]?.focus();
  }

  return <main className="vui-settings management-settings" aria-label="Управление приложением">
    <SettingsHeader title="Управление приложением" />
    {current && <div className="settings-layout">
      <div className="settings-nav" role="tablist" aria-label="Разделы управления"
        aria-orientation={vertical ? "vertical" : "horizontal"} onKeyDown={moveFocus}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}>
        {groups.map((group) => <div className="settings-nav-group" role="group" aria-label={group.name} key={group.name}>
          <span aria-hidden="true">{group.name}</span>
          <div>{group.sections.map(({ id, name, Icon }) => <button key={id} type="button" role="tab"
            id={`${navId}-${id}`} aria-controls={`${navId}-${id}-panel`}
            aria-selected={current.id === id} tabIndex={(focused ?? current.id) === id ? 0 : -1}
            onFocus={() => setFocused(id)} onClick={() => setSelected(id)}>
            <Icon size={16} aria-hidden="true" />{name}
          </button>)}</div>
        </div>)}
      </div>
      <div className="settings-workarea">
        {available.map(({ id }) => <div key={id} role="tabpanel" hidden={current.id !== id}
          id={`${navId}-${id}-panel`} aria-labelledby={`${navId}-${id}`} tabIndex={0}>
          {current.id === id && (id === "sources" || id === "settings"
            ? <SearchAdmin key={permissionKey} permissions={permissions} section={id} />
            : <AccessAdmin key={permissionKey} permissions={permissions} section={id} />)}
        </div>)}
      </div>
    </div>}
  </main>;
}
