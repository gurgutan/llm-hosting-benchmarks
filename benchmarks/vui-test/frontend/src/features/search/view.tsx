import { TimezoneSelector } from "./timezoneSelector";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import packageMetadata from "../../../package.json";

import type { ContextSnapshot, EventPageSnapshot } from "../../shared/api/client";
import type { EventCountState } from "./eventCount";
import { Icon } from "../../shared/ui/Icon";
import { ContextPanel, formatEventCount } from "./components";
import { TimeRangePicker } from "./TimeRangePicker";
import type { AbsoluteRangeDraft } from "./timeRange";
import type { SearchUiState } from "./urlState";
import type { MessageTableWidgetSpec } from "../workspace/model";
import type { WorkspaceController } from "../workspace/controller";
import { WorkspaceView } from "../workspace/view";
import type { SearchSuggestion } from "../suggestions/suggestions";

export interface LogExplorerViewProps {
  exportControl?: ReactNode;
  accessControlEnabled?: boolean;
  searchHeaderActions?: HTMLDivElement | null;
  readOnly?: boolean;
  workspaceLinkPending?: boolean;
  backendVersion: string | null | undefined;
  streamsBlocked?: boolean;
  sources?: readonly { id: string; name: string }[];
  sourceId?: string;
  sourcesLoading?: boolean;
  changeSource?: (id: string) => void;
  query: string;
  timeRange: SearchUiState["timeRange"];
  absoluteDraft: AbsoluteRangeDraft;
  timeRangeError: string | null;
  refreshSeconds: number;
  refreshPaused: boolean;
  pauseAutoRefresh: () => void;
  stale: boolean;
  limit: number;
  selectedFields: string[];
  visibleFields: string[];
  fieldFilter: string;
  fieldsOpen: boolean;
  fieldsLoading: boolean;
  snapshot: EventPageSnapshot | null;
  count?: EventCountState;
  context: ContextSnapshot | null;
  contextLoading: boolean;
  shareOpen: boolean;
  shareUrl: string | null;
  shareStatus: string | null;
  error: string | null;
  loading: boolean;
  queryInput: RefObject<HTMLTextAreaElement | null>;
  searchSuggestions: {
    readonly active: number;
    readonly items: readonly SearchSuggestion[];
    readonly move: (delta: number) => void;
    readonly accept: (index?: number) => boolean;
    readonly dismiss: () => void;
    readonly resume: () => void;
  };
  workspaceController: WorkspaceController;
  setQuery: (value: string) => void;
  setQueryCaret: (caret: number) => void;
  setRefreshSeconds: (value: number) => void;
  setFieldFilter: (value: string) => void;
  closeFields: () => void;
  openFields: () => void;
  openSearchLink: () => void;
  copySearchLink: () => Promise<void>;
  runSearch: () => Promise<unknown>;
  applyTimeRange: (range: SearchUiState["timeRange"]) => void;
  toggleField: (field: string) => void;
  useField: (field: string) => void;
  loadContext: (event: Record<string, unknown>) => Promise<void>;
  openEventLink: (event: Record<string, unknown>, table: MessageTableWidgetSpec) => void;
  drilldown: (field: string, value: unknown, table: MessageTableWidgetSpec) => void;
  appendFilter: (field: string, value: unknown, exclude: boolean) => void;
  closeContext: () => void;
}

export function LogExplorerView(props: LogExplorerViewProps) {
  const busy = props.loading || props.fieldsLoading || props.contextLoading;
  return (
    <main className="app-shell" aria-busy={busy}>
      {props.accessControlEnabled && <h1 className="sr-only">Log Explorer</h1>}
      <AppHeader {...props} />
      {busy && <p className="sr-only" role="status">Выполняется запрос</p>}
      <div className="search-frame">
        <ToolRail {...props} />
        {props.fieldsOpen && <FieldPanel {...props} />}
        {props.shareOpen && <SharePanel {...props} />}
        <div className="search-content">
          <SearchHeading snapshot={props.snapshot} count={props.count} />
          <SearchPanel {...props} />
          <SearchFeedback {...props} />
          {props.workspaceLinkPending ? <p role="status">Загружаем workspace…</p> : <WorkspaceView exportControl={props.exportControl} controller={props.workspaceController} snapshot={props.snapshot}
            contextLoading={props.contextLoading} onContext={props.loadContext} onShare={props.openEventLink} onDrilldown={props.drilldown}
            onAppendFilter={props.readOnly ? undefined : props.appendFilter} onEventExpand={props.refreshSeconds > 0 ? props.pauseAutoRefresh : undefined}
            refreshSeconds={props.refreshSeconds} />}
        </div>
      </div>
      {props.context && <ContextPanel context={props.context} onClose={props.closeContext} />}
    </main>
  );
}

function AppHeader(props: LogExplorerViewProps) {
  const backendVersionText = props.backendVersion === undefined ? "…" : props.backendVersion ?? "—";
  const backendVersionStatus = props.backendVersion === undefined
    ? "загружается"
    : props.backendVersion ?? "недоступен";
  const actions = <div className="header-actions">
    {props.sources?.length ? <label className="source-badge">Источник <select aria-label="Источник" value={props.sourceId ?? ""}
      disabled={props.sourcesLoading || props.readOnly} onChange={(event) => props.changeSource?.(event.target.value)}>
      {!props.sources.some((source) => source.id === props.sourceId) && <option value={props.sourceId ?? ""}>Недоступен: {props.sourceId}</option>}
      {props.sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
    </select></label> : <span className="source-badge">{props.sourcesLoading ? "Загрузка источников…" : props.accessControlEnabled ? "Нет доступных источников" : `Источник: ${props.sourceId ?? props.snapshot?.source_id ?? "victorialogs"}`}</span>}
    <span className="build-versions"
      aria-label={`Версии сборки: frontend ${packageMetadata.version}, backend ${backendVersionStatus}`}
      title={`Frontend ${packageMetadata.version}; Backend ${backendVersionStatus}`}>
      FE {packageMetadata.version} · BE {backendVersionText}
    </span>
    {!props.accessControlEnabled && <button type="button" className="topbar-icon" aria-label="Поделиться" title="Поделиться" onClick={props.openSearchLink}><Icon name="share" /></button>}
  </div>;
  if (props.accessControlEnabled) return props.searchHeaderActions ? createPortal(actions, props.searchHeaderActions) : null;

  return (
    <header className="app-header">
      <div className="app-brand"><span className="brand-mark">V</span><h1>Log Explorer</h1></div>
      <nav aria-label="Основная навигация"><span aria-current="page">Поиск</span></nav>
      {actions}
    </header>
  );
}

function ToolRail(props: LogExplorerViewProps) {
  return (
    <nav className="tool-rail" aria-label="Инструменты поиска">
      <button type="button" className={props.fieldsOpen ? "active" : ""} aria-label="Поля"
        aria-expanded={props.fieldsOpen} title="Поля" onClick={props.fieldsOpen ? props.closeFields : props.openFields}>
        <Icon name="fields" size={20} />
      </button>
      {!props.accessControlEnabled && <button type="button" className={props.shareOpen ? "active" : ""} aria-label="Ссылка на поиск"
        aria-expanded={props.shareOpen} title="Ссылка на поиск" onClick={props.openSearchLink}>
        <Icon name="share" size={20} />
      </button>}
    </nav>
  );
}

function SearchHeading({ snapshot, count }: { snapshot: EventPageSnapshot | null; count?: EventCountState }) {
  const countText = !count
    ? snapshot && "hits" in snapshot ? formatEventCount(snapshot.hits.total) : "Количество: загрузка…"
    : count.status === "ready" && count.hits ? formatEventCount(count.hits.total)
    : count.status === "loading" ? "Количество: загрузка…"
    : count.status === "stale" ? `Предыдущее количество: ${count.hits ? formatEventCount(count.hits.total) : "недоступно"}`
    : "Количество недоступно";
  return (
    <section className="search-heading" aria-label={snapshot ? "Результат поиска" : undefined}>
      <div><span>Поиск</span><Icon name="chevron" size={14} /><h2>Несохранённый поиск</h2></div>
      {snapshot && <p><span role="status" title={count?.message}>{countText}</span><span>{snapshot.timings_ms.total} мс</span></p>}
    </section>
  );
}

function SharePanel(props: LogExplorerViewProps) {
  return (
    <aside className="side-panel share-panel" aria-label="Безопасная ссылка на поиск">
      <div className="side-panel-heading"><strong>Ссылка на поиск</strong><button type="button" className="panel-close" aria-label="Закрыть ссылку" onClick={props.openSearchLink}><Icon name="close" /></button></div>
      <p>Ссылка может содержать чувствительный текст LogsQL. Проверьте запрос перед копированием.</p>
      {props.shareUrl && (
        <label className="share-link">
          <span>Ссылка для копирования</span>
          <input readOnly value={props.shareUrl} />
        </label>
      )}
      <button type="button" className="secondary" onClick={() => void props.copySearchLink()}><Icon name="copy" />Копировать ссылку</button>
      {props.shareStatus && <span role="status">{props.shareStatus}</span>}
    </aside>
  );
}

function SearchPanel(props: LogExplorerViewProps) {
  return (
    <section className="search-panel" aria-label="Параметры поиска">
      <div className="search-control-row"><SearchOptions {...props} /></div>
      <div className="search-query-row">
        <button type="button" className="search-submit" onClick={() => void props.runSearch()} disabled={props.loading || Boolean(props.timeRangeError) || props.streamsBlocked}>
          <Icon name="search" /><span>{props.loading ? "Ищем…" : "Найти"}</span>
        </button>
        <QueryInput {...props} />
        <button type="button" className="query-tool" aria-label="Обновить поиск" title="Обновить поиск" onClick={() => void props.runSearch()} disabled={props.loading || Boolean(props.timeRangeError) || props.streamsBlocked}><Icon name="refresh" /></button>
      </div>
      {props.timeRangeError && <p role="alert" className="validation-error">{props.timeRangeError}</p>}
    </section>
  );
}

function QueryInput(props: LogExplorerViewProps) {
  return (
    <label className="query-field">
      <span className="sr-only">LogsQL запрос</span>
      <textarea
        ref={props.queryInput}
        value={props.query}
        readOnly={props.readOnly}
        aria-autocomplete="list"
        aria-controls={props.searchSuggestions.items.length ? "search-suggestions" : undefined}
        aria-expanded={props.searchSuggestions.items.length > 0}
        onChange={(event) => {
          props.searchSuggestions.resume();
          props.setQuery(event.target.value);
          props.setQueryCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
        }}
        onFocus={props.searchSuggestions.resume}
        onPointerDown={props.searchSuggestions.resume}
        onBlur={props.searchSuggestions.dismiss}
        onSelect={(event) => props.setQueryCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && props.searchSuggestions.items.length) {
            event.preventDefault();
            props.searchSuggestions.move(1);
            return;
          }
          if (event.key === "ArrowUp" && props.searchSuggestions.items.length) {
            event.preventDefault();
            props.searchSuggestions.move(-1);
            return;
          }
          if (event.key === "Tab" && props.searchSuggestions.accept()) {
            event.preventDefault();
            return;
          }
          if (event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          if (props.searchSuggestions.accept()) return;
          void props.runSearch();
        }}
        placeholder="container_service: api AND elapsed_time:>200"
        rows={1}
      />
      <SearchSuggestionMenu suggestions={props.searchSuggestions} />
    </label>
  );
}

function SearchSuggestionMenu({ suggestions }: { suggestions: LogExplorerViewProps["searchSuggestions"] }) {
  if (!suggestions.items.length) return null;
  return (
    <div className="search-suggestions" id="search-suggestions" role="listbox" aria-label="Подсказки поиска">
      {suggestions.items.map((item, index) => <button key={`${item.kind}-${item.label}`} type="button" role="option"
        aria-selected={index === suggestions.active} className={index === suggestions.active ? "active" : ""}
        onMouseDown={(event) => event.preventDefault()} onClick={() => suggestions.accept(index)}>
        <span>{item.label}</span><small>{item.detail}</small>
      </button>)}
      {suggestions.items.some((item) => item.incomplete) && <p>Значения могут быть неполными и не отсортированы по частоте.</p>}
    </div>
  );
}

function SearchOptions(props: LogExplorerViewProps) {
  return (
    <div className="search-options">
      <div className="time-control"><span>Диапазон времени</span><TimeRangePicker range={props.timeRange} absoluteDraft={props.absoluteDraft} onApply={props.applyTimeRange} disabled={props.readOnly} /></div>
      <TimezoneSelector controller={props.workspaceController} />
      <label className={`refresh-control${props.refreshSeconds > 0 ? " is-active" : ""}`}><span>Обновление</span><select value={props.refreshSeconds} disabled={props.readOnly} onChange={(event) => props.setRefreshSeconds(Number(event.target.value))}>
        <option value={0}>Выкл.</option><option value={5}>5 секунд</option><option value={15}>15 секунд</option><option value={120}>2 минуты</option><option value={300}>5 минут</option>
      </select><RefreshIndicator seconds={props.refreshSeconds} refreshing={props.loading} paused={props.refreshPaused} /></label>
      {props.refreshPaused && props.refreshSeconds > 0 && <span className="refresh-paused" role="status">Автообновление приостановлено</span>}
    </div>
  );
}

function RefreshIndicator({ seconds, refreshing, paused }: { readonly seconds: number; readonly refreshing: boolean; readonly paused: boolean }) {
  if (seconds <= 0) return null;
  const label = paused ? "Автообновление приостановлено после ошибки диапазона" : `Автообновление включено, интервал ${seconds} с`;
  return <span className={`refresh-indicator${refreshing ? " is-refreshing" : ""}`} role="status" title={label}>
    <span className="sr-only">{label}</span>
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <circle className="refresh-indicator-track" cx="10" cy="10" r="7" pathLength="1" />
      <circle key={seconds} className="refresh-indicator-progress" cx="10" cy="10" r="7" pathLength="1" style={{ animationDuration: `${seconds}s` }} />
    </svg>
  </span>;
}

function FieldPanel(props: LogExplorerViewProps) {
  return (
    <aside className="side-panel field-panel" aria-label="Выбор полей">
      <div className="side-panel-heading"><strong>Поля</strong><button type="button" className="panel-close" aria-label="Закрыть поля" onClick={props.closeFields}><Icon name="close" /></button></div>
      {props.visibleFields.length === 0 && !props.fieldsLoading && <p>Поля не найдены.</p>}
      <label className="field-filter"><span>Фильтр полей</span><input type="search" value={props.fieldFilter} onChange={(event) => props.setFieldFilter(event.target.value)} /></label>
      <div className="field-list">{props.visibleFields.map((field) => <FieldCheckbox key={field} field={field} props={props} />)}</div>
      <div className="field-suggestions" aria-label="Подсказки полей">{props.visibleFields.map((field) => (
        <button key={field} type="button" className="field-chip" disabled={props.readOnly} aria-label={`Использовать поле ${field}`} onClick={() => props.useField(field)}>{field}:</button>
      ))}</div>
    </aside>
  );
}

function FieldCheckbox({ field, props }: { field: string; props: LogExplorerViewProps }) {
  return (
    <label><input type="checkbox" checked={props.selectedFields.includes(field)} disabled={props.readOnly || field === "_time" || field === "_msg"} onChange={() => props.toggleField(field)} /><span>{field}</span></label>
  );
}

function SearchFeedback(props: LogExplorerViewProps) {
  return (
    <>
      {props.error && <p role="alert" className="error-banner">{props.snapshot ? `Показаны предыдущие данные. ${props.error}` : props.error}</p>}
      {props.stale && <p role="status" className="warning-banner">Показаны устаревшие результаты. Исправьте диапазон и выполните поиск снова.</p>}
      {props.snapshot?.warnings.map((warning) => <p role="status" className="warning-banner" key={warning.code}>Гистограмма недоступна: {warning.message}</p>)}
    </>
  );
}
