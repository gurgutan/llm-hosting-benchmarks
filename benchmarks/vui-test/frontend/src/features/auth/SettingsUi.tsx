import { useEffect, useId, useLayoutEffect, useRef, type MouseEventHandler, type ReactNode } from "react";
import { ChevronRight, Ellipsis, Search } from "lucide-react";

export function SettingsHeader({ title }: { title: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <header className="vui-settings-heading">
    <h1 ref={heading} tabIndex={-1}>{title}</h1>
  </header>;
}

export function SettingsBreadcrumbs({ section, record, onBack, busy }: {
  section: string;
  record?: string;
  onBack?: () => void;
  busy?: boolean;
}) {
  return <nav className="settings-breadcrumbs" aria-label="Хлебные крошки">
    <ol role="list">
      <li>Управление</li>
      <li><ChevronRight size={13} aria-hidden="true" />
        {onBack ? <button type="button" disabled={busy} onClick={onBack} aria-label={`К списку: ${section}`}>{section}</button>
          : <span aria-current="page">{section}</span>}
      </li>
      {record && <li aria-current="page"><ChevronRight size={13} aria-hidden="true" /><span>{record}</span></li>}
    </ol>
  </nav>;
}

export function SettingsSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return <div className="settings-skeleton" role="status">
    <span className="sr-only">{label}</span>
    {Array.from({ length: rows }, (_, index) => <span aria-hidden="true" key={index} />)}
  </div>;
}

export function SettingsTable({ label, className, children }: { label: string; className: string; children: ReactNode }) {
  const captionId = useId();
  return <div className="settings-table-scroll" role="region" tabIndex={0} aria-labelledby={captionId}>
    <table className={`settings-table ${className}`}>
      <caption className="sr-only" id={captionId}>{label}</caption>
      {children}
    </table>
  </div>;
}

export function SettingsFilter({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return <div className="settings-filter" role="search" aria-label={label}>
    <label>{label}
      <span><Search size={16} aria-hidden="true" />
        <input type="search" value={value} onChange={(event) => onChange(event.target.value)} />
      </span>
    </label>
  </div>;
}

export function matchesFilter(query: string, ...values: (string | undefined)[]) {
  return values.join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

export function providerLabel(provider: string) {
  return provider === "local" ? "Локальный" : provider === "ldap" ? "LDAP" : provider;
}

export function SettingsRecordLabel({ name, detail }: { name: string; detail?: string }) {
  return <span className="settings-record-label">
    <strong>{name}</strong>
    {detail && <> <small>{detail}</small></>}
  </span>;
}

export function SettingsRecord({ title, meta, selected, busy, onClick }: {
  title: string;
  meta: string;
  selected: boolean;
  busy: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  const id = useId();
  return <button className="settings-record" type="button" disabled={busy} aria-expanded={selected}
    aria-labelledby={meta ? `${id}-name ${id}-meta` : `${id}-name`} onClick={onClick}>
    <span><strong id={`${id}-name`}>{title}</strong>{meta && <small id={`${id}-meta`}>{meta}</small>}</span>
    <ChevronRight size={15} aria-hidden="true" />
  </button>;
}

export function useReturnToRecord(open: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  const fallback = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(false);

  useLayoutEffect(() => {
    if (wasOpen.current && !open) {
      const previous = opener.current;
      if (previous?.isConnected && !previous.matches(":disabled")) previous.focus();
      else fallback.current?.focus();
      opener.current = null;
    }
    wasOpen.current = open;
  }, [open]);

  return { opener, fallback };
}

export function SettingsDetail({ title, section, record, onClose, busy, tools, children }: {
  title: string;
  section: string;
  record?: string;
  onClose: () => void;
  busy?: boolean;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useLayoutEffect(() => { heading.current?.focus(); }, [title]);

  return <section className="settings-detail" aria-labelledby={titleId}>
    <header className="settings-detail-heading">
      <div className="settings-detail-title">
        <SettingsBreadcrumbs section={section} record={record ?? title} onBack={onClose} busy={busy} />
        <h3 id={titleId} tabIndex={-1} ref={heading}>{title}</h3>
      </div>
      <div className="settings-detail-tools">
        {tools}
      </div>
    </header>
    {children}
  </section>;
}

export function SettingsActions({ children }: { children: ReactNode }) {
  return <details className="settings-actions-menu">
    <summary><Ellipsis size={17} aria-hidden="true" />Действия</summary>
    <div>{children}</div>
  </details>;
}

export function SettingsFormActions({ onCancel, busy, disabled, submit = "Сохранить" }: {
  onCancel?: () => void;
  busy?: boolean;
  disabled?: boolean;
  submit?: string;
}) {
  return <div className="settings-form-actions">
    {onCancel && <button className="settings-secondary" type="button" disabled={busy} onClick={onCancel}>Отмена</button>}
    <button className="settings-primary" type="submit" disabled={busy || disabled}>{submit}</button>
  </div>;
}

export function SettingsError({ children, autoFocus = true }: { children: ReactNode; autoFocus?: boolean }) {
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) alert.current?.focus(); }, [autoFocus]);
  return <div ref={alert} tabIndex={-1} className="settings-feedback" role="alert">{children}</div>;
}

export function SettingsConfirm({ title, description, confirmLabel = "Подтвердить удаление", onCancel, onConfirm }: {
  title: string;
  description: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.open = true;
    cancel.current?.focus();
    return () => { if (node.open && typeof node.close === "function") node.close(); };
  }, []);

  function close(action: () => void) {
    const node = dialog.current;
    if (node?.open) {
      if (typeof node.close === "function") node.close();
      else node.open = false;
    }
    action();
  }

  return <dialog ref={dialog} className="settings-confirm" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); close(onCancel); }}>
    <h2 id={titleId}>{title}</h2>
    <p id={descriptionId}>{description}</p>
    <div className="settings-form-actions">
      <button className="settings-secondary" type="button" ref={cancel} onClick={() => close(onCancel)}>
        {onConfirm ? "Отмена" : "Закрыть"}
      </button>
      {onConfirm && <button className="settings-danger" type="button" onClick={() => close(onConfirm)}>{confirmLabel}</button>}
    </div>
  </dialog>;
}
