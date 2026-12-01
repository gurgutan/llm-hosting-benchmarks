import { afterEach, expect, it, vi } from "vitest";
import { workspaceCatalogApi } from "./catalogApi";
import type { SearchWorkspace } from "./model";

afterEach(() => vi.unstubAllGlobals());

it("sends a revision with deletion and accepts an empty response", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await expect(workspaceCatalogApi.remove("shared", 7)).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledWith("/api/v1/workspaces/shared?revision=7", expect.objectContaining({
    method: "DELETE", credentials: "same-origin",
  }));
});

it.each([400, 401, 404, 409, 503])("reports catalog HTTP %s without exposing the upstream response", async (status) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private upstream body", { status })));
  await expect(workspaceCatalogApi.get("shared")).rejects.toMatchObject({ status });
  await expect(workspaceCatalogApi.get("shared")).rejects.not.toThrow("private upstream body");
});

it("keeps the name conflict separate from an optimistic revision conflict", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error_code: 2004 }, { status: 409 })));
  await expect(workspaceCatalogApi.get("shared")).rejects.toMatchObject({
    status: 409, reason: "name_conflict",
    message: "Workspace с таким именем уже существует. Выберите другое имя.",
  });
});

it("rejects a server document containing results instead of accepting it into the workspace", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "shared", revision: 1, workspace: { results: [{ _msg: "event" }] } })));
  await expect(workspaceCatalogApi.get("shared")).rejects.toThrow();
});

it("preserves a selected message column across catalog create, get and update", async () => {
  const workspace: SearchWorkspace = {
    schemaVersion: 1, workspaceId: "selected", title: "Selected", sourceId: "source", query: "*",
    timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual",
    fieldProfiles: ["_time", "_msg"].map((fieldName, order) => ({
      fieldName, order, displayName: fieldName, observedKind: "string", usageKind: "string",
      visible: true, formatterHint: null, unit: null, allowedAggregators: ["count"],
    })),
    widgets: [{ id: "table", kind: "message_table", title: "Table", layout: { x: 0, y: 0, w: 8, h: 4 },
      query: { filterClause: "", limit: 100 }, columns: ["_time", "_msg"], messageColumnSelected: true,
      columnWidths: { _msg: 240 }, showMessageInNewRow: false, sortField: "_time", sortDirection: "descending" }],
  };
  const fetch = vi.fn().mockImplementation(async () => Response.json({ id: "shared", revision: 1, workspace }));
  vi.stubGlobal("fetch", fetch);
  expect((await workspaceCatalogApi.create(workspace)).workspace).toEqual(workspace);
  expect((await workspaceCatalogApi.get("shared")).workspace).toEqual(workspace);
  expect((await workspaceCatalogApi.update("shared", workspace, 1)).workspace).toEqual(workspace);
  expect(JSON.parse(String((fetch.mock.calls[0][1] as RequestInit).body)).workspace).toEqual(workspace);
});

it("uses the authenticated transport and sends only assignment identifiers and levels", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ owner_id: "owner", revision: 4, grants: [] }));
  vi.stubGlobal("fetch", fetch);
  const grants = [{ type: "user" as const, id: "u1", level: "edit" as const, name: "Ignored", provider: "local" }];
  await workspaceCatalogApi.updateAccess!("workspace/1", 3, grants);
  const [url, options] = fetch.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/v1/workspaces/workspace%2F1/access");
  expect(options.method).toBe("PUT");
  expect(new Headers(options.headers).get("X-VUI-Request")).toBe("1");
  expect(JSON.parse(String(options.body))).toEqual({ revision: 3, grants: [{ type: "user", id: "u1", level: "edit" }] });
});

it("encodes recipient searches and reads workspace access", async () => {
  const fetch = vi.fn().mockImplementation(async () => Response.json({ recipients: [] }));
  vi.stubGlobal("fetch", fetch);
  await workspaceCatalogApi.recipients!("space", "local group & user");
  await workspaceCatalogApi.getAccess!("space");
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/workspaces/space/recipients?q=local%20group%20%26%20user",
    "/api/v1/workspaces/space/access",
  ]);
});
