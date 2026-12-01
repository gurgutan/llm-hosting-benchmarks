import { TablePagination } from "./TablePagination";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { EventPageSnapshot } from "../../shared/api/client";
import { createIdentifier } from "../../shared/identifiers";
import { TableActionsContext, type TableActions } from "../../shared/ui/TableActions";
import { Icon } from "../../shared/ui/Icon";
import { LogTable } from "../search/components";
import type { WorkspaceController } from "./controller";
import { CreationDialog, WidgetCanvas } from "./creation";
import { WidgetEditor } from "./editor";
import type { FieldProfile, MessageTableWidgetSpec, WidgetSpec } from "./model";
import { createPreset, type WidgetPresetKind } from "./presets";
import { rendererFor } from "./registry";
import { resolveExecutedAggregation } from "./autoInterval";
import { TimeIntervalNotice } from "./TimeIntervalNotice";
import { requiresPercentileConfirmation, percentileConfirmationMessage } from "./compatibility";
import { WorkspaceAccess } from "./WorkspaceAccess";

interface WorkspaceViewProps {
  readonly exportControl?: ReactNode;
  readonly onAppendFilter?: (field: string, value: unknown, exclude: boolean) => void;
  readonly controller: WorkspaceController;
  readonly snapshot: EventPageSnapshot | null;
  readonly contextLoading: boolean;
  readonly onContext: (event: Record<string, unknown>) => Promise<void>;
  readonly onDrilldown: (field: string, value: unknown, table: MessageTableWidgetSpec) => void;
  readonly onShare: (event: Record<string, unknown>, table: MessageTableWidgetSpec) => void;
  readonly onEventExpand?: () => void;
  readonly refreshSeconds?: number;
}

export function WorkspaceView(props: WorkspaceViewProps) {
  const { controller } = props;
  const [creationOpen, setCreationOpen] = useState(false);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const canvasTrigger = useRef<HTMLDivElement>(null);
  const creationOrigin = useRef<"button" | "canvas">("button");
  function restoreFocus() {
    (creationOrigin.current === "canvas" ? canvasTrigger : createTrigger).current?.focus();
  }
  const [creating, setCreating] = useState<WidgetSpec | null>(null);
  const restoreCreationFocus = useRef(false);
  const workspaceElement = useRef<HTMLElement>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const draggedId = useRef<string | null>(null);
  const fillInitialMessageTable = controller.isInitialWorkspace && !focusedId
    && controller.workspace.widgets.some(({ id, kind }) => id === "message-table" && kind === "message_table");
  const editing = creating ?? controller.workspace.widgets.find(({ id }) => id === editingId) ?? null;
  useEffect(() => {
    if (!editing && restoreCreationFocus.current) {
      restoreFocus();
      restoreCreationFocus.current = false;
    }
  }, [editing]);
  useEffect(() => {
    if (!controller.canEdit) { setCreationOpen(false); setCreating(null); setEditingId(null); }
  }, [controller.canEdit]);

  function closeEditor() {
    restoreCreationFocus.current = Boolean(creating);
    setCreating(null);
    setEditingId(null);
  }

  function applyEditor(widget: WidgetSpec) {
    if (creating) controller.addWidget(widget);
    else controller.dispatch({ type: "edit", widget });
    closeEditor();
  }

  return (
    <section ref={workspaceElement} className="workspace" aria-label="Настроенное окно поиска">
      <WorkspaceToolbar exportControl={props.exportControl} controller={controller} createTrigger={createTrigger} onCreate={() => { creationOrigin.current = "button"; setCreationOpen(true); }} disabled={Boolean(editing) || !controller.canEdit} />
      {creationOpen && <CreationDialog onClose={() => { setCreationOpen(false); restoreFocus(); }} onCreate={(kind: WidgetPresetKind) => { setCreationOpen(false); setFocusedId(null); setCreating(createPreset(kind, { id: `widget-${createIdentifier()}`, fields: controller.workspace.fieldProfiles })); }} />}
      {controller.persistenceStatus && <p className="workspace-status" role="status">{controller.persistenceStatus}</p>}
      {editing && <WidgetEditor aggregateMaxGroups={controller.aggregateMaxGroups} executedTimeRange={controller.executedTimeRange} previewContextKey={controller.previewContextKey} widget={editing} baseQuery={controller.executedQuery} fields={controller.workspace.fieldProfiles}
        onPreview={controller.preview} onCancel={closeEditor} onEventExpand={props.onEventExpand} refreshSeconds={props.refreshSeconds}
        onApply={applyEditor} />}
      {!editing && props.snapshot?.logs.length === 0 && <section className="card empty-state" role="status"><h2>События не найдены</h2><p>Измените LogsQL или диапазон времени и повторите поиск.</p></section>}
      {!editing && <WidgetCanvas focused={Boolean(focusedId)} fillInitialMessageTable={fillInitialMessageTable} readOnly={!controller.canEdit}
        canvasRef={canvasTrigger} layoutKey={JSON.stringify(controller.workspace.widgets.map(({ id, layout }) => ({ id, layout })))}
        onRequestCreate={() => { creationOrigin.current = "canvas"; setCreationOpen(true); }}
        onDrop={(event) => moveDroppedWidget(event, draggedId.current, controller)}>
        {controller.workspace.widgets.filter((widget) => !focusedId || widget.id === focusedId).map((widget) => <WidgetCard key={widget.id} {...props} widget={widget} initialMessageTable={fillInitialMessageTable && widget.id === "message-table"}
          focused={focusedId === widget.id} onFocus={() => setFocusedId(focusedId === widget.id ? null : widget.id)}
          onEdit={() => setEditingId(widget.id)} onDragStart={() => { draggedId.current = widget.id; }} />)}
      </WidgetCanvas>}
    </section>
  );
}

interface ToolbarProps {
  readonly exportControl?: ReactNode;
  readonly controller: WorkspaceController;
  readonly createTrigger: RefObject<HTMLButtonElement | null>;
  readonly onCreate: () => void;
  readonly disabled: boolean;
}

function WorkspaceToolbar(props: ToolbarProps) {
  return <div className="workspace-toolbar">
    <div className="workspace-title"><strong>{props.controller.workspace.title}</strong>
      <span className={props.controller.dirty || !props.controller.hasServerRecord ? "dirty" : "saved"}>{props.controller.dirty ? "Обновлено" : props.controller.hasServerRecord ? "Сохранено" : "Не сохранено"}</span>
      {props.controller.accessControlEnabled && props.controller.ownerName && <span className="workspace-owner" title={`Владелец: ${props.controller.ownerName}`}>Владелец: {props.controller.ownerName}</span>}</div>
    <div className="workspace-toolbar-actions">
      <button ref={props.createTrigger} type="button" className="toolbar-button" aria-haspopup="dialog" disabled={props.disabled} onClick={props.onCreate}><Icon name="add" />Добавить виджет</button>
      <PersistenceControls controller={props.controller} />
      {props.exportControl}
    </div>
  </div>;
}

type PersistenceDialog = "save" | "load" | "access" | null;

function PersistenceControls({ controller }: { readonly controller: WorkspaceController }) {
  const [dialog, setDialog] = useState<PersistenceDialog>(null);
  const [title, setTitle] = useState(controller.workspace.title);
  const saveTrigger = useRef<HTMLButtonElement | null>(null);
  const loadTrigger = useRef<HTMLButtonElement | null>(null);
  const accessTrigger = useRef<HTMLButtonElement | null>(null);

  const triggerFor = (current: Exclude<PersistenceDialog, null>) => current === "save" ? saveTrigger : current === "load" ? loadTrigger : accessTrigger;

  useEffect(() => setTitle(controller.workspace.title), [controller.workspace.title]);
  useEffect(() => {
    if (!dialog) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || controller.persistenceBusy) return;
      setDialog(null);
      triggerFor(dialog).current?.focus();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [dialog, controller.persistenceBusy]);

  function open(next: Exclude<PersistenceDialog, null>) {
    if (controller.persistenceBusy) return;
    controller.setNameError(null);
    if (next === "save") setTitle(controller.workspace.title);
    if (next === "load") void controller.refreshCatalog();
    setDialog(dialog === next ? null : next);
  }

  function close() {
    const trigger = dialog ? triggerFor(dialog) : null;
    setDialog(null);
    trigger?.current?.focus();
  }

  return <div className="workspace-persistence">
    {(controller.canCreateWorkspace || (controller.hasServerRecord && controller.canEdit)) && <button ref={saveTrigger} type="button" className="toolbar-button" aria-haspopup="dialog" aria-expanded={dialog === "save"} onClick={() => open("save")}><Icon name="save" />Save</button>}
    {controller.canReadCatalog && <button ref={loadTrigger} type="button" className="toolbar-button" aria-haspopup="dialog" aria-expanded={dialog === "load"} onClick={() => open("load")}><Icon name="folder" />Load</button>}
    {controller.accessControlEnabled && controller.serverWorkspaceId && controller.access?.read && <button ref={accessTrigger} type="button" className="toolbar-button" aria-haspopup="dialog" aria-expanded={dialog === "access"} onClick={() => open("access")}>{controller.access.share ? "Доступ" : "Ссылка"}</button>}
    {dialog === "save" && <SaveSearchDialog {...{ title, setTitle, controller }} onCancel={close} onSave={async (copy) => { if (await controller.save(title, copy)) close(); }} />}
    {dialog === "load" && <LoadSearchDialog controller={controller} onCancel={close} onLoad={async (workspaceId) => { if (await controller.load(workspaceId)) close(); }} />}
    {dialog === "access" && controller.serverWorkspaceId && <WorkspaceAccess api={controller.workspaceAccessApi} workspaceId={controller.serverWorkspaceId} canShare={Boolean(controller.access?.share)} onRevision={controller.acceptAccessRevision} onClose={close} />}
  </div>;
}

function SaveSearchDialog(props: { readonly controller: WorkspaceController; readonly title: string; readonly setTitle: (title: string) => void; readonly onSave: (copy?: boolean) => Promise<void>; readonly onCancel: () => void }) {
  return <form className="persistence-dialog" role="dialog" aria-labelledby="save-search-title" onSubmit={(event) => { event.preventDefault(); if (props.controller.canEdit) void props.onSave(); }}>
    <h2 id="save-search-title">Save search</h2>
    <label><span>Enter title</span><input autoFocus disabled={props.controller.persistenceBusy} aria-label="Enter title" aria-invalid={Boolean(props.controller.nameError)} aria-describedby={props.controller.nameError ? "workspace-name-error" : undefined} placeholder="Enter title" value={props.title} onChange={(event) => { props.setTitle(event.target.value); props.controller.setNameError(null); }} /></label>
    {props.controller.nameError && <p id="workspace-name-error" className="workspace-name-error" role="alert">{props.controller.nameError}</p>}
    <p>{props.controller.accessControlEnabled ? "Новый workspace и его копия доступны только владельцу и администратору." : "Общий каталог: все пользователи приложения могут изменить или удалить сохранение."}</p>
    {!props.controller.canEdit && <p>У вас доступ только для просмотра. Можно сохранить личную копию.</p>}
    <div className="persistence-dialog-actions"><button type="button" className="secondary" disabled={props.controller.persistenceBusy} onClick={props.onCancel}>Cancel</button><button type="button" disabled={props.controller.persistenceBusy || !props.title.trim() || !props.controller.canCreateWorkspace} onClick={() => void props.onSave(true)}>Сохранить копию</button><button type="submit" disabled={props.controller.persistenceBusy || !props.title.trim() || !props.controller.canEdit || (!props.controller.hasServerRecord && !props.controller.canCreateWorkspace)}>Save</button></div>
  </form>;
}

function LoadSearchDialog(props: { readonly controller: WorkspaceController; readonly onLoad: (workspaceId: string) => void; readonly onCancel: () => void }) {
  const controller = props.controller;
  const [deleting, setDeleting] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const normalizedFilter = filter.trim().toLowerCase();
  const savedWorkspaces = controller.savedWorkspaces.filter((workspace) => workspace.title.toLowerCase().includes(normalizedFilter));
  const legacyWorkspaces = controller.legacyWorkspaces.filter((workspace) => workspace.title.toLowerCase().includes(normalizedFilter));
  return <section className="persistence-dialog load-search-dialog" role="dialog" aria-labelledby="load-search-title">
    <h2 id="load-search-title">Load search</h2>
    {controller.legacyError && <p role="alert">{controller.legacyError}</p>}
    {controller.nameError && <p className="workspace-name-error" role="alert">{controller.nameError}</p>}
    <label><span>Search saved workspaces</span><input aria-label="Search saved workspaces" placeholder="Search by name" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
    {controller.persistenceBusy && <p role="status">Обращение к серверу…</p>}
    {savedWorkspaces.length
      ? <ul>{savedWorkspaces.map((workspace) => <li className="workspace-catalog-item" key={workspace.id}>
        <div className="workspace-catalog-row">
          <button type="button" className="workspace-catalog-select" disabled={controller.persistenceBusy} onClick={() => props.onLoad(workspace.id)}>{workspace.title}{controller.accessControlEnabled && workspace.owner_name && <span className="workspace-catalog-owner">Владелец: {workspace.owner_name}</span>}</button>
          {(!controller.accessControlEnabled || workspace.access?.delete) && <button type="button" className="icon-button workspace-catalog-delete" aria-label={`Удалить ${workspace.title}`} title="Удалить" disabled={controller.persistenceBusy} onClick={() => setDeleting(workspace.id)}><Icon name="trash" size={16} /></button>}
        </div>
        {deleting === workspace.id && <div className="workspace-delete-confirmation"><span>{controller.accessControlEnabled ? "Удалить workspace для всех получателей?" : "Удалить из общего каталога для всех пользователей?"}</span><button type="button" disabled={controller.persistenceBusy} onClick={async () => { if (await controller.remove(workspace.id, workspace.revision)) setDeleting(null); }}>Подтвердить удаление</button></div>}
      </li>)}</ul>
      : <p>{controller.savedWorkspaces.length ? "Ничего не найдено." : "Нет сохранённых поисков."}</p>}
    {legacyWorkspaces.length > 0 && <section><h3>Локальные сохранения</h3><p>Импорт создаёт копию в общем каталоге. Оригинал остаётся в браузере.</p><ul>{legacyWorkspaces.map((item) => <li key={item.workspaceId}><button type="button" disabled={controller.persistenceBusy} onClick={() => void controller.importLegacy(item.workspaceId)}>Импортировать {item.title}</button></li>)}</ul></section>}
    <div className="persistence-dialog-actions"><button type="button" className="secondary" disabled={controller.persistenceBusy} onClick={props.onCancel}>Cancel</button><button type="button" disabled={controller.persistenceBusy} onClick={() => void controller.refreshCatalog()}>Обновить каталог</button></div>
  </section>;
}

interface WidgetCardProps extends WorkspaceViewProps {
  readonly widget: WidgetSpec;
  readonly focused: boolean;
  readonly initialMessageTable: boolean;
  readonly onEdit: () => void;
  readonly onFocus: () => void;
  readonly onDragStart: () => void;
}

function WidgetCard(props: WidgetCardProps) {
  const { widget, controller } = props;
  const tableActions = useRef<TableActions | null>(null);
  const tableResult = widget.kind === "message_table" ? controller.tableResults?.[widget.id] : undefined;
  return <TableActionsContext value={tableActions}><article className={`widget-card${props.focused ? " focused" : ""}${props.initialMessageTable ? " initial-message-table-widget" : ""}`} style={props.focused ? undefined : { gridColumn: `${widget.layout.x + 1} / span ${widget.layout.w}`, gridRow: `${widget.layout.y + 1} / span ${widget.layout.h}` }}>
    <header draggable={!props.focused && controller.canEdit} onDragStart={props.onDragStart}><div className="widget-title">{controller.canEdit && <span className="drag-handle" aria-hidden="true"><Icon name="drag" size={20} /></span>}<h2>{widget.title}</h2></div><WidgetActions {...props} tableActions={tableActions} /></header>
    <div className="widget-body">{widget.kind === "aggregation" ? <AggregationWidget widget={widget} controller={controller} /> : <MessageWidget {...props} widget={widget} />}</div>
    {tableResult && <TablePagination result={tableResult} />}
    {!props.focused && controller.canEdit && <ResizeHandle widget={widget} controller={controller} />}
  </article></TableActionsContext>;
}

function WidgetActions(props: WidgetCardProps & { tableActions: RefObject<TableActions | null> }) {
  const { widget, controller } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useDismissableMenu(menuOpen, setMenuOpen, menu, trigger);

  return <div className="widget-actions">
    <button type="button" className="icon-button" aria-label={`${props.focused ? "Вернуться к canvas" : "Фокусировать"} ${widget.title}`} title={props.focused ? "Вернуться к canvas" : "Фокусировать"} onClick={props.onFocus}><Icon name="focus" /></button>
    {controller.canEdit && <button type="button" className="icon-button" aria-label={`Редактировать ${widget.title}`} title="Редактировать" onClick={props.onEdit}><Icon name="edit" /></button>}
    {controller.canEdit && <button ref={trigger} type="button" className="icon-button" aria-label={`Действия ${widget.title}`} title="Действия" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}><Icon name="more" /></button>}
    {controller.canEdit && menuOpen && <WidgetMenu {...{ widget, controller, menu, setMenuOpen }} tableActions={props.tableActions} />}
  </div>;
}

function useDismissableMenu(open: boolean, close: (open: boolean) => void, menu: RefObject<HTMLElement | null>, trigger: RefObject<HTMLButtonElement | null>) {
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [close, menu, open, trigger]);
}

interface WidgetMenuProps {
  readonly tableActions: RefObject<TableActions | null>;
  readonly widget: WidgetSpec;
  readonly controller: WorkspaceController;
  readonly menu: RefObject<HTMLDivElement | null>;
  readonly setMenuOpen: (open: boolean) => void;
}

function WidgetMenu({ widget, controller, menu, setMenuOpen, tableActions }: WidgetMenuProps) {
  return <div ref={menu} className="widget-menu" role="menu" aria-label={`Действия ${widget.title}`}>
    <strong role="presentation">Действия</strong>
    <button type="button" role="menuitem" onClick={() => { controller.dispatch({ type: "duplicate", widgetId: widget.id, newWidgetId: `widget-${createIdentifier()}` }); setMenuOpen(false); }}><Icon name="copy" />Дублировать</button>
    <button type="button" role="menuitem" onClick={() => { toggleWidth(widget, controller); setMenuOpen(false); }}><Icon name="focus" />{widget.layout.w === 12 ? "Сжать ширину" : "Расширить"}</button>
    {(widget.kind === "message_table" || widget.visualization.kind === "data_table") && <button type="button" role="menuitem" disabled={!tableActions.current} onClick={() => { tableActions.current?.equalizeWidths(); setMenuOpen(false); }}>Выровнять колонки по ширине</button>}
    <div className="layout-controls" role="group" aria-label={`Размер и положение ${widget.title}`}>
      <span>Положение</span>
      <button type="button" role="menuitem" aria-label={`Сдвинуть влево ${widget.title}`} onClick={() => move(widget, controller, -1, 0)}>←</button>
      <button type="button" role="menuitem" aria-label={`Сдвинуть вправо ${widget.title}`} onClick={() => move(widget, controller, 1, 0)}>→</button>
      <button type="button" role="menuitem" aria-label={`Сдвинуть вверх ${widget.title}`} onClick={() => move(widget, controller, 0, -1)}>↑</button>
      <button type="button" role="menuitem" aria-label={`Сдвинуть вниз ${widget.title}`} onClick={() => move(widget, controller, 0, 1)}>↓</button>
      <button type="button" role="menuitem" aria-label={`Сделать шире ${widget.title}`} onClick={() => resize(widget, controller, 1, 0)}>↔+</button>
      <button type="button" role="menuitem" aria-label={`Сделать уже ${widget.title}`} onClick={() => resize(widget, controller, -1, 0)}>↔−</button>
      <button type="button" role="menuitem" aria-label={`Сделать выше ${widget.title}`} onClick={() => resize(widget, controller, 0, 1)}>↕+</button>
    </div>
    <button type="button" className="danger" role="menuitem" onClick={() => controller.dispatch({ type: "delete", widgetId: widget.id })}><Icon name="trash" />Удалить</button>
  </div>;
}

function AggregationWidget({ widget, controller }: { widget: Extract<WidgetSpec, { kind: "aggregation" }>; controller: WorkspaceController }) {
  if (requiresPercentileConfirmation(widget)) return <p role="status">{percentileConfirmationMessage}</p>;
  const Renderer = rendererFor(widget.visualization.kind);
  const fallback = { status: "idle" as const, rows: [] };
  const result = controller.results[widget.id] ?? fallback;
  return <><TimeIntervalNotice result={result} />{Renderer({ title: widget.title, result, unit: widget.visualization.unit, hideRepeatedGroupings: widget.visualization.hideRepeatedGroupings, aggregation: resolveExecutedAggregation(widget.data, controller.executedTimeRange, result.timeIntervals) })}</>;
}

function MessageWidget(props: WidgetCardProps & { widget: Extract<WidgetSpec, { kind: "message_table" }> }) {
  const result = props.controller.tableResults?.[props.widget.id];
  if (result?.status === "loading") return <p className="widget-empty" role="status">Загрузка таблицы…</p>;
  if (result?.status === "error") return <p className="validation-error" role="alert">{result.message}</p>;
  if (result?.status === "stale" && !result.snapshot) return <p className="widget-empty" role="status">{result.message ?? "Показаны устаревшие данные."}</p>;
  const logs = (result?.snapshot ?? props.snapshot)?.logs ?? [];
  const profiles = new Map(props.controller.workspace.fieldProfiles.map((profile) => [profile.fieldName, profile]));
  const labels = Object.fromEntries([...profiles].map(([name, profile]) => [name, profile.displayName]));
  return logs.length ? <LogTable logs={logs} selectedFields={[...props.widget.columns]} showMessageInNewRow={props.widget.showMessageInNewRow} sortField={result ? undefined : props.widget.sortField} sortDirection={props.widget.sortDirection} columnLabels={labels} formatField={(field, value) => formatProfileValue(profiles.get(field), value)} onContext={props.onContext} onShare={(event) => props.onShare(event, props.widget)} onAppendFilter={props.onAppendFilter} onDrilldown={(field, value) => props.onDrilldown(field, value, props.widget)} onEventExpand={props.onEventExpand} refreshSeconds={props.refreshSeconds} columnWidths={props.widget.columnWidths} onColumnWidthsChange={(columnWidths) => props.controller.dispatch({ type: "edit", widget: { ...props.widget, columnWidths } })} contextLoading={props.contextLoading} /> : <p className="widget-empty">Запустите поиск или измените запрос.</p>;
}

function formatProfileValue(profile: FieldProfile | undefined, value: unknown) {
  if (value === null || value === undefined) return "—";
  const numeric = typeof value === "number" ? value : Number(value);
  if (profile && ["integer", "float", "duration_ms"].includes(profile.usageKind) && Number.isFinite(numeric)) {
    const digits = profile.formatterHint === "0.00" ? 2 : profile.usageKind === "integer" ? 0 : 2;
    return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: digits, minimumFractionDigits: profile.formatterHint === "0.00" ? digits : 0 }).format(numeric)}${profile.unit ? ` ${profile.unit}` : ""}`;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

function ResizeHandle({ widget, controller }: { widget: WidgetSpec; controller: WorkspaceController }) {
  const start = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  return <div className="pointer-resize-handle" role="separator" tabIndex={0} aria-label={`Изменить размер мышью ${widget.title}`}
      onPointerDown={(event) => { start.current = { x: event.clientX, y: event.clientY, w: widget.layout.w, h: widget.layout.h }; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={(event) => { if (!start.current) return; const dw = Math.round((event.clientX - start.current.x) / 86); const dh = Math.round((event.clientY - start.current.y) / 64); controller.dispatch({ type: "resize", widgetId: widget.id, w: Math.max(2, Math.min(12 - widget.layout.x, start.current.w + dw)), h: Math.max(2, start.current.h + dh) }); }}
      onPointerUp={(event) => { start.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} />;
}

function toggleWidth(widget: WidgetSpec, controller: WorkspaceController) {
  const w = widget.layout.w === 12 ? 6 : 12;
  controller.dispatch({ type: "move", widgetId: widget.id, x: Math.min(widget.layout.x, 12 - w), y: widget.layout.y });
  controller.dispatch({ type: "resize", widgetId: widget.id, w, h: widget.layout.h });
}

function move(widget: WidgetSpec, controller: WorkspaceController, dx: number, dy: number) {
  controller.dispatch({ type: "move", widgetId: widget.id, x: Math.max(0, Math.min(12 - widget.layout.w, widget.layout.x + dx)), y: Math.max(0, widget.layout.y + dy) });
}

function resize(widget: WidgetSpec, controller: WorkspaceController, dw: number, dh: number) {
  controller.dispatch({ type: "resize", widgetId: widget.id, w: Math.max(2, Math.min(12 - widget.layout.x, widget.layout.w + dw)), h: Math.max(2, widget.layout.h + dh) });
}

function moveDroppedWidget(event: React.DragEvent<HTMLDivElement>, id: string | null, controller: WorkspaceController) {
  if (!id) return;
  const widget = controller.workspace.widgets.find((item) => item.id === id);
  if (!widget) return;
  const bounds = event.currentTarget.getBoundingClientRect();
  const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * 12);
  const y = Math.floor((event.clientY - bounds.top) / 64);
  move({ ...widget, layout: { ...widget.layout, x: Math.max(0, Math.min(12 - widget.layout.w, x)), y: Math.max(0, y) } }, controller, 0, 0);
}
