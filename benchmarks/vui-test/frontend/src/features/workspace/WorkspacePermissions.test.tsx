import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { LogExplorerApi } from "../../shared/api/client";
import type { WorkspaceCatalogApi, WorkspaceRecord, WorkspaceSummary } from "./catalogApi";
import { useWorkspaceController } from "./controller";
import type { SearchWorkspace } from "./model";
import { createPreset } from "./presets";
import { WorkspaceView } from "./view";

afterEach(cleanup);

it("shows owners and permitted controls for a read-only workspace", async () => {
  const workspace: SearchWorkspace = {
    schemaVersion: 1, workspaceId: "embedded-config-id", title: "Общий поиск", sourceId: "victorialogs", query: "*",
    timeZone: "browser", timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual", fieldProfiles: [],
    widgets: [createPreset("message_count", { id: "count", fields: [] })],
  };
  const access = { read: true, edit: false, share: false, delete: false };
  const record: WorkspaceRecord = { id: "server-uuid", revision: 2, created_at: "now", updated_at: "now", workspace,
    owner_id: "alice-id", owner_name: "Алиса", access };
  const summaries: WorkspaceSummary[] = [
    { id: record.id, title: workspace.title, source_id: workspace.sourceId, revision: 2, created_at: "now", updated_at: "now",
      owner_id: "alice-id", owner_name: "Алиса", access },
    { id: "owned", title: workspace.title, source_id: workspace.sourceId, revision: 1, created_at: "now", updated_at: "now",
      owner_id: "bob-id", owner_name: "Борис", access: { read: true, edit: true, share: true, delete: true } },
  ];
  const catalog: WorkspaceCatalogApi = { list: vi.fn().mockResolvedValue({ workspaces: summaries }), get: vi.fn().mockResolvedValue(record),
    create: vi.fn(), update: vi.fn(), remove: vi.fn() };
  const api: LogExplorerApi = { workspaces: catalog, search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
  function Example() {
    const controller = useWorkspaceController({ api, accessControlEnabled: true, query: "*", timeRange: { type: "relative", duration: "15m" },
      snapshot: null, execution: null, availableFields: [], initialFields: [], refreshSeconds: 0 });
    return <WorkspaceView controller={controller} snapshot={null} contextLoading={false} onContext={vi.fn()} onShare={vi.fn()} onDrilldown={vi.fn()} />;
  }
  render(<Example />);
  fireEvent.click(screen.getByRole("button", { name: "Load" }));
  const load = await screen.findByRole("dialog", { name: "Load search" });
  const alice = await within(load).findByRole("button", { name: /Общий поиск.*Алиса/ });
  expect(within(load).getByText("Владелец: Борис")).toBeTruthy();
  expect(within(load).getAllByRole("button", { name: "Удалить Общий поиск" })).toHaveLength(1);
  fireEvent.click(alice);

  await screen.findByText("Владелец: Алиса");
  expect(screen.queryByRole("button", { name: /Редактировать/ })).toBeNull();
  expect((screen.getByRole("button", { name: "Добавить виджет" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("separator", { name: /Изменить размер мышью/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Доступ" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ссылка" }));
  expect((screen.getByLabelText("Ссылка на workspace") as HTMLInputElement).value).toContain("#workspace=server-uuid");
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const save = screen.getByRole("dialog", { name: "Save search" });
  expect((within(save).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(save).getByRole("button", { name: "Сохранить копию" }) as HTMLButtonElement).disabled).toBe(false);
});
