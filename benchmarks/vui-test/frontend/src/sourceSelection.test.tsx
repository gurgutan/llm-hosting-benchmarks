import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import type { LogExplorerApi } from "./shared/api/client";

afterEach(() => { cleanup(); window.location.hash = ""; });

function api(): LogExplorerApi {
  return {
    sources: vi.fn().mockResolvedValue({ sources: [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], default_source_id: "a" }),
    search: vi.fn().mockImplementation((request) => Promise.resolve({ source_id: request.source_id,
      request_id: "test", logs: [{ _time: "2026-09-07T10:00:00Z", _msg: `Event ${request.source_id}` }],
      resolved_time_range: { start: "2026-09-07T09:00:00Z", end: "2026-09-07T10:00:00Z" },
      hits: { total: 1, timestamps: [], values: [] }, warnings: [], has_next: false, timings_ms: { total: 1, hits: 1, logs: 1 } })),
    fields: vi.fn().mockResolvedValue({ fields: [] }), fieldValues: vi.fn(), context: vi.fn(),
  };
}

it("switches the active source, clears previous events and persists the selection in links", async () => {
  const client = api();
  render(<App api={client} />);
  const selector = await screen.findByRole("combobox", { name: "Источник" });
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  await screen.findByText("Event a");
  fireEvent.change(selector, { target: { value: "b" } });
  expect(screen.queryByText("Event a")).toBeNull();
  expect(window.location.hash).toContain("source=b");
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  await screen.findByText("Event b");
  expect(client.search).toHaveBeenLastCalledWith(expect.objectContaining({ source_id: "b", limit: 100 }), expect.any(AbortSignal));
});

it("does not silently replace an unavailable source restored from a link", async () => {
  window.location.hash = "#v=1&source=removed";
  const client = api();
  render(<App api={client} />);
  await screen.findByText(/Источник «removed» недоступен/);
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  expect(client.search).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("combobox", { name: "Источник" }), { target: { value: "a" } });
  await waitFor(() => expect(screen.queryByText(/Источник «removed» недоступен/)).toBeNull());
});

it("ignores a delayed response from the source that was left", async () => {
  const client = api();
  const oldRequest = Promise.withResolvers<Awaited<ReturnType<LogExplorerApi["search"]>>>();
  const search = vi.mocked(client.search);
  search.mockImplementationOnce(() => oldRequest.promise);
  render(<App api={client} />);
  const selector = await screen.findByRole("combobox", { name: "Источник" });
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  const oldSignal = search.mock.calls[0][1];
  fireEvent.change(selector, { target: { value: "b" } });
  expect(oldSignal.aborted).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  await screen.findByText("Event b");
  oldRequest.resolve({ source_id: "a", request_id: "old", logs: [{ _msg: "Late event a" }],
    resolved_time_range: { start: "2026-09-07T09:00:00Z", end: "2026-09-07T10:00:00Z" },
    hits: { total: 1, timestamps: [], values: [] }, warnings: [], has_next: false, timings_ms: { total: 1, hits: 1, logs: 1 } });
  await waitFor(() => expect(screen.queryByText("Late event a")).toBeNull());
  expect(screen.getByText("Event b")).not.toBeNull();
});
