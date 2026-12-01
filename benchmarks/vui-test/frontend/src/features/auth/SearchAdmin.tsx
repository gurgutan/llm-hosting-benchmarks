import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { SearchAdminError, searchAdminApi, type AdminSource, type SearchAdminSnapshot } from "./searchAdminApi";
import { SearchSettingsForm } from "./SearchSettingsForm";
import { SourceDetails, type WriteSearchSettings } from "./SourceDetails";
import { matchesFilter, SettingsBreadcrumbs, SettingsError, SettingsFilter, SettingsRecord, SettingsSkeleton, useReturnToRecord } from "./SettingsUi";
import "./searchAdmin.css";

export type SearchSection = "sources" | "settings";

export function SearchAdmin({ permissions, section }: { readonly permissions: readonly string[]; section: SearchSection }) {
  const canManage = permissions.includes("source.manage");
  const canGrant = permissions.includes("source.grant");
  const canSettings = permissions.includes("settings.manage");
  const allowed = section === "sources" ? canManage || canGrant : canSettings;
  const [snapshot, setSnapshot] = useState<SearchAdminSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [notice, setNotice] = useState("");
  const [draftVersion, setDraftVersion] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    const request = ++generation.current;
    const controller = new AbortController();
    setSnapshot(null);
    setError(null);
    setNotice("");
    setOutdated(false);
    setBusy(false);
    if (allowed) void searchAdminApi.get(controller.signal).then((data) => {
      if (request === generation.current) setSnapshot(data);
    }).catch((reason: unknown) => {
      if (request === generation.current) setError(reason instanceof Error ? reason : new Error("Не удалось загрузить настройки."));
    });
    return () => {
      generation.current++;
      controller.abort();
    };
  }, [allowed, canManage, canGrant, canSettings, section]);

  async function refresh() {
    const request = generation.current;
    setBusy(true);
    try {
      const data = await searchAdminApi.get();
      if (request === generation.current) {
        setSnapshot(data);
        setDraftVersion((version) => version + 1);
        setOutdated(false);
        setError(null);
        setNotice("");
      }
    } catch (reason) {
      if (request === generation.current) setError(reason instanceof Error ? reason : new Error("Не удалось загрузить настройки."));
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }

  const mutate: WriteSearchSettings = async (mutation, onSaved) => {
    if (busy || outdated) return;
    const request = generation.current;
    setBusy(true);
    setError(null);
    setNotice("");
    let saved = false;
    try {
      await searchAdminApi.mutate(mutation);
      if (request !== generation.current) return;
      saved = true;
      try {
        const data = await searchAdminApi.get();
        if (request !== generation.current) return;
        setSnapshot(data);
        setNotice("Изменения сохранены.");
        if (mutation.entity === "settings") setDraftVersion((version) => version + 1);
      } catch {
        if (request !== generation.current) return;
        setOutdated(true);
        setError(new Error("Изменения сохранены, но обновить данные не удалось. Обновите список."));
      }
    } catch (reason) {
      if (request !== generation.current) return;
      if (reason instanceof SearchAdminError && reason.status === 0) {
        setOutdated(true);
        setError(new Error("Не удалось подтвердить сохранение. Обновите данные и проверьте результат перед повтором."));
      } else if (!(reason instanceof DOMException && reason.name === "AbortError")) {
        setError(reason instanceof Error ? reason : new Error("Не удалось сохранить изменения."));
      }
    } finally {
      if (request === generation.current) {
        setBusy(false);
        if (saved) onSaved();
      }
    }
  };

  if (!allowed) return null;
  const settingsConflict = section === "settings" && error instanceof SearchAdminError && error.code === "SOURCE_REVISION";
  const feedback = error && !settingsConflict ? <SettingsError>
    <p>{error.message}</p>
    <button className="settings-secondary" type="button" onClick={() => void refresh()} disabled={busy}>
      {snapshot ? "Отменить черновик и обновить" : "Повторить загрузку"}
    </button>
  </SettingsError> : notice ? <p className="settings-feedback" role="status">{notice}</p> : null;

  return <section className="search-admin">
    {!snapshot ? feedback ?? <SettingsSkeleton label="Загрузка настроек…" />
      : section === "sources" ? <SourceDirectory sources={snapshot.sources} canManage={canManage}
        recipients={canGrant ? snapshot.recipients : null} busy={busy} blocked={outdated}
        resetVersion={draftVersion} mutate={mutate} feedback={feedback} />
        : snapshot.settings ? <><SettingsBreadcrumbs section="Параметры поиска" />
          <SearchSettingsForm key={draftVersion} settings={snapshot.settings} busy={busy}
          blocked={outdated} conflict={settingsConflict} mutate={mutate}
          onReview={() => setError(null)} feedback={feedback} /></> : <p className="settings-empty">Параметры поиска недоступны.</p>}
  </section>;
}

function SourceDirectory({ sources, canManage, recipients, busy, blocked, resetVersion, mutate, feedback }: {
  sources: AdminSource[];
  canManage: boolean;
  recipients: SearchAdminSnapshot["recipients"];
  busy: boolean;
  blocked: boolean;
  resetVersion: number;
  mutate: WriteSearchSettings;
  feedback: ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const [selection, setSelection] = useState<{ source: AdminSource | null; version: number } | null>(null);
  const selected = selection?.version === resetVersion ? selection.source : undefined;
  const { opener, fallback } = useReturnToRecord(selected !== undefined);
  const visible = sources.filter((source) => matchesFilter(filter, source.name, source.id, canManage ? source.base_url : undefined));

  function open(source: AdminSource | null, event: MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget;
    setSelection({ source, version: resetVersion });
  }

  function close() { if (!busy) setSelection(null); }

  return <div className="settings-entities">
    <div className="settings-directory">
      {selected === undefined && <SettingsBreadcrumbs section="Источники" />}
      <header className="settings-section-heading">
        <div><h2 ref={fallback} tabIndex={-1}>Источники VictoriaLogs</h2>
          {canManage && <p>Новому источнику доступ назначается отдельно.</p>}</div>
        {canManage && <button className={selected === undefined ? "settings-primary" : "settings-secondary"} type="button" disabled={busy || blocked}
          onClick={(event) => open(null, event)}><Plus size={15} aria-hidden="true" />Добавить источник</button>}
      </header>
      {selected === undefined && feedback}
      {sources.length > 0 && <SettingsFilter label="Поиск по названию источника" value={filter} onChange={setFilter} />}
      <ul className="settings-records" role="list">
        {visible.map((source) => <li key={source.id}>
          <SettingsRecord title={source.name} meta={canManage && source.base_url ? `${source.id} · ${source.base_url}` : source.id}
            selected={selected?.id === source.id} busy={busy} onClick={(event) => open(source, event)} />
        </li>)}
      </ul>
      {!visible.length && <p className="settings-empty">{filter ? "По этому запросу ничего не найдено." : "Источники не настроены."}</p>}
    </div>
    {selected !== undefined && <SourceDetails key={selected ? `source:${selected.id}` : "new"}
      source={selected} canManage={canManage} recipients={recipients} busy={busy} blocked={blocked}
      feedback={feedback} onClose={close} mutate={mutate} />}
  </div>;
}
