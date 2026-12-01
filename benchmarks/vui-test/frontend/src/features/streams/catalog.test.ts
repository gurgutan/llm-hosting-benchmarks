import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LogExplorerApi } from "../../shared/api/client";
import { useStreamCatalog } from "./catalog";

describe("stream catalogue", () => {
  it("loads once and retries explicitly after failure", async () => {
    const streams = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ source_id: "victorialogs", revision: "r", streams: [] });
    const api: LogExplorerApi = { streams, search: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), context: vi.fn() };
    const { result, rerender } = renderHook(() => useStreamCatalog(api));
    await waitFor(() => expect(result.current.error).toBe("offline"));
    rerender();
    expect(streams).toHaveBeenCalledTimes(1);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.catalog?.streams).toEqual([]));
    expect(streams).toHaveBeenCalledTimes(2);
  });

  it("reports malformed metadata instead of accepting an empty catalogue", async () => {
    const api: LogExplorerApi = { streams: vi.fn().mockResolvedValue({ streams: [] }), search: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), context: vi.fn() };
    const { result } = renderHook(() => useStreamCatalog(api));
    await waitFor(() => expect(result.current.error).toBe("Некорректный каталог стримов"));
    expect(result.current.catalog).toBeNull();
  });
});
