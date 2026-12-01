import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { useWorkspacePersistence } from "./persistence";
import { WorkspaceCatalogError, type WorkspaceCatalogApi, type WorkspaceRecord } from "./catalogApi";
import type { SearchWorkspace } from "./model";

const workspace: SearchWorkspace = {
  schemaVersion: 1, workspaceId: "draft", title: "Draft", sourceId: "default", query: "*",
  timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual", fieldProfiles: [], widgets: [],
};
const record = (document = workspace, revision = 1): WorkspaceRecord => ({
  id: "server-id", revision, created_at: "now", updated_at: "now", workspace: document,
});
function catalog(): WorkspaceCatalogApi {
  return { create: vi.fn().mockResolvedValue(record()), update: vi.fn().mockResolvedValue(record(workspace, 2)),
    get: vi.fn().mockResolvedValue(record()), list: vi.fn().mockResolvedValue({ workspaces: [] }), remove: vi.fn().mockResolvedValue(undefined) };
}
function setup(api = catalog(), accessControlEnabled = false, permissions?: readonly string[]) {
  const saved = vi.fn();
  const restore = vi.fn();
  const hook = renderHook(() => {
    const [draft, edit] = useState(workspace);
    return { ...useWorkspacePersistence(api, draft, restore, saved, undefined, accessControlEnabled, permissions), edit };
  });
  return { ...hook, api, saved, restore };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("server workspace persistence", () => {
  it("uses the acknowledged server revision and preserves the draft on conflict, then saves a copy", async () => {
    const { result, api, saved } = setup();
    await act(async () => { expect(await result.current.save("First")).toBe(true); });
    vi.mocked(api.update).mockRejectedValue(new WorkspaceCatalogError(409));
    await act(async () => { expect(await result.current.save("Conflict")).toBe(false); });
    expect(api.update).toHaveBeenCalledWith("server-id", { ...workspace, title: "Conflict" }, 1);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(result.current.persistenceStatus).toContain("изменён другим пользователем");
    await act(async () => { expect(await result.current.save("Copy", true)).toBe(true); });
    expect(api.create).toHaveBeenLastCalledWith({ ...workspace, title: "Copy" });
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it("does not erase newer edits when save completes and prevents duplicate requests", async () => {
    const api = catalog();
    const pending = deferred<WorkspaceRecord>();
    vi.mocked(api.create).mockReturnValue(pending.promise);
    const { result, saved } = setup(api);
    let operation!: Promise<boolean>;
    act(() => { operation = result.current.save("Snapshot"); });
    expect(result.current.persistenceBusy).toBe(true);
    await act(async () => { expect(await result.current.save("Duplicate")).toBe(false); });
    act(() => result.current.edit({ ...workspace, query: "newer" }));
    await act(async () => { pending.resolve(record()); await operation; });
    expect(saved).not.toHaveBeenCalled();
    expect(api.create).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.save("Newer"); });
    expect(api.update).toHaveBeenCalledWith("server-id", { ...workspace, query: "newer", title: "Newer" }, 1);
  });

  it("does not replace edits made during loading", async () => {
    const api = catalog();
    const pending = deferred<WorkspaceRecord>();
    vi.mocked(api.get).mockReturnValue(pending.promise);
    const { result, restore } = setup(api);
    let operation!: Promise<boolean>;
    act(() => { operation = result.current.load("server-id"); });
    act(() => result.current.edit({ ...workspace, query: "newer" }));
    await act(async () => { pending.resolve(record()); expect(await operation).toBe(false); });
    expect(restore).not.toHaveBeenCalled();
    expect(result.current.persistenceStatus).toContain("Черновик изменился");
  });

  it("opens an initial link even if background state changes while the request is pending", async () => {
    const api = catalog();
    const pending = deferred<WorkspaceRecord>();
    vi.mocked(api.get).mockReturnValue(pending.promise);
    const { result, restore } = setup(api, true, ["workspace.read"]);
    let operation!: Promise<boolean>;
    act(() => { operation = result.current.load("server-id", { fromLink: true }); });
    act(() => result.current.edit({ ...workspace, sourceId: "background-default" }));
    await act(async () => { pending.resolve(record()); expect(await operation).toBe(true); });
    expect(restore).toHaveBeenCalledWith(workspace);
  });

  it("enforces functional permissions before requesting a catalog or creating a copy", async () => {
    const { result, api } = setup(catalog(), true, []);
    expect(result.current).toMatchObject({ canReadCatalog: false, canCreateWorkspace: false });
    await act(async () => { expect(await result.current.refreshCatalog()).toBe(false); });
    await act(async () => { expect(await result.current.load("server-id")).toBe(false); });
    await act(async () => { expect(await result.current.save("Copy", true)).toBe(false); });
    expect(api.list).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it("retains revision and local draft when deletion fails", async () => {
    const { result, api } = setup();
    await act(async () => { await result.current.load("server-id"); });
    vi.mocked(api.remove).mockRejectedValue(new WorkspaceCatalogError(409));
    await act(async () => { expect(await result.current.remove("server-id", 1)).toBe(false); });
    await act(async () => { await result.current.save("After failed deletion"); });
    expect(api.update).toHaveBeenCalledWith("server-id", expect.anything(), 1);
  });

  it("imports legacy data explicitly without mutating its browser original or current draft", async () => {
    const original = JSON.stringify({ schemaVersion: 1, workspaces: [workspace] });
    const storage = { getItem: vi.fn().mockReturnValue(original), setItem: vi.fn(), removeItem: vi.fn() };
    const previous = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    try {
      const { result, api, saved, restore } = setup();
      expect(api.create).not.toHaveBeenCalled();
      expect(result.current.legacyWorkspaces).toEqual([{ workspaceId: "draft", title: "Draft" }]);
      await act(async () => { expect(await result.current.importLegacy("draft")).toBe(true); });
      expect(api.create).toHaveBeenCalledWith(workspace);
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
      expect(saved).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
      expect(result.current.savedWorkspaces[0].id).toBe("server-id");
    } finally {
      if (previous) Object.defineProperty(window, "localStorage", previous);
    }
  });

  it("does not read legacy storage and can only create a personal copy from a read-only workspace", async () => {
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    const previous = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    try {
      const api = catalog();
      vi.mocked(api.get).mockResolvedValue({ ...record(), owner_id: "owner", owner_name: "Alice",
        access: { read: true, edit: false, share: false, delete: false } });
      vi.mocked(api.create).mockResolvedValue({ ...record(workspace, 1), id: "personal-copy", owner_id: "me", owner_name: "Bob",
        access: { read: true, edit: true, share: true, delete: true } });
      const { result } = setup(api, true);
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(result.current.legacyWorkspaces).toEqual([]);
      await act(async () => { expect(await result.current.importLegacy("draft")).toBe(false); });
      expect(storage.getItem).not.toHaveBeenCalled();
      await act(async () => { expect(await result.current.load("server-id")).toBe(true); });
      expect(result.current).toMatchObject({ serverWorkspaceId: "server-id", ownerName: "Alice", canEdit: false });
      await act(async () => { expect(await result.current.save("Original")).toBe(false); });
      expect(api.update).not.toHaveBeenCalled();
      await act(async () => { expect(await result.current.save("Copy", true)).toBe(true); });
      expect(api.create).toHaveBeenCalledWith({ ...workspace, title: "Copy" });
      expect(result.current).toMatchObject({ serverWorkspaceId: "personal-copy", ownerName: "Bob", canEdit: true });
    } finally {
      if (previous) Object.defineProperty(window, "localStorage", previous);
    }
  });

  it("uses the access change revision for the next save of the same workspace", async () => {
    const api = catalog();
    vi.mocked(api.get).mockResolvedValue({ ...record(), owner_id: "owner", owner_name: "Alice",
      access: { read: true, edit: true, share: true, delete: true } });
    const { result } = setup(api, true);
    await act(async () => { await result.current.load("server-id"); });
    act(() => result.current.acceptAccessRevision("server-id", 1, 8));
    await act(async () => { await result.current.save("Edited"); });
    expect(api.update).toHaveBeenCalledWith("server-id", { ...workspace, title: "Edited" }, 8);
  });

  it("retains a stale document revision when access was changed from a newer revision", async () => {
    const api = catalog();
    vi.mocked(api.get).mockResolvedValue({ ...record(), owner_id: "owner", owner_name: "Alice",
      access: { read: true, edit: true, share: true, delete: true } });
    const { result } = setup(api, true);
    await act(async () => { await result.current.load("server-id"); });
    act(() => result.current.acceptAccessRevision("server-id", 2, 3));
    await act(async () => { await result.current.save("Edited"); });
    expect(api.update).toHaveBeenCalledWith("server-id", { ...workspace, title: "Edited" }, 1);
  });
});
