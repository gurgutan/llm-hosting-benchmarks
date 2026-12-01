import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const snapshot = (id: string) => ({
  enabled: true,
  user: { id: `user-${id}`, login: id, display_name: id, provider: "local" },
  session_id: id,
  permissions: ["search.read"],
});
const anonymous = { enabled: true, user: null, session_id: null, permissions: [] };
const json = (value: unknown, status = 200) => Response.json(value, { status });

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("BroadcastChannel", undefined);
  window.history.replaceState(null, "", "/");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("session lifecycle", () => {
  it("preserves disabled mode without attempting refresh", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ ...anonymous, enabled: false }));
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    expect(api.getAuthSnapshot()).toEqual({ ...anonymous, enabled: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).toMatchObject({ cache: "no-store", credentials: "same-origin" });
  });

  it("rechecks a session change that arrives during discovery", async () => {
    let release!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { release = resolve; });
    const fetch = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(json(snapshot("b")));
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    const initial = api.discoverSession();
    const changed = api.discoverSession(true);
    release(json(snapshot("a")));
    await Promise.all([initial, changed]);
    expect(api.getAuthSnapshot()?.session_id).toBe("b");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refreshes once for concurrent 401s and retries both protected requests", async () => {
    let sessions = 0;
    let resourceRequests = 0;
    let release!: (response: Response) => void;
    const pendingRefresh = new Promise<Response>((resolve) => { release = resolve; });
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/session")) return json(++sessions === 1 ? snapshot("a") : anonymous);
      if (url.endsWith("/refresh")) {
        expect(new Headers(init.headers).get("X-VUI-Request")).toBe("1");
        expect(new Headers(init.headers).get("X-VUI-Session")).toBe("a");
        return pendingRefresh;
      }
      if (url.endsWith("/resource")) return ++resourceRequests <= 2 ? json({}, 401) : json({ ok: true });
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    const first = api.authFetch("/api/v1/resource", { method: "POST" });
    const second = api.authFetch("/api/v1/resource", { method: "POST" });
    await vi.waitFor(() => expect(fetch.mock.calls.filter(([url]) => url.endsWith("/refresh"))).toHaveLength(1));
    release(json(snapshot("a")));
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect(resourceRequests).toBe(4);
    for (const [, init] of fetch.mock.calls.filter(([url]) => url.endsWith("/resource"))) {
      expect(new Headers(init?.headers).get("X-VUI-Request")).toBe("1");
      expect(new Headers(init?.headers).get("X-VUI-Session")).toBe("a");
      expect(init?.credentials).toBe("same-origin");
      expect(init?.cache).toBe("no-store");
    }
  });

  it("rejects an old response after logout and another login", async () => {
    let release!: (response: Response) => void;
    const oldResponse = new Promise<Response>((resolve) => { release = resolve; });
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/session")) return json(snapshot("a"));
      if (url.endsWith("/logout")) return new Response(null, { status: 204 });
      if (url.endsWith("/login")) return json(snapshot("b"));
      if (url.endsWith("/resource")) return oldResponse;
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    window.history.replaceState(null, "", "/#v=1&q=private");
    const pending = api.authFetch("/api/v1/resource");
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await api.logout();
    expect(window.location.hash).toBe("");
    await api.login("b", "synthetic-password");
    release(json({ data: "private" }));
    await rejected;
    expect(api.getAuthSnapshot()?.session_id).toBe("b");
  });

  it("waits for an in-flight refresh before revoking its session", async () => {
    let sessionReads = 0;
    let release!: (response: Response) => void;
    const refreshResponse = new Promise<Response>((resolve) => { release = resolve; });
    const calls: string[] = [];
    const fetch = vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/session")) return json(++sessionReads === 2 ? anonymous : snapshot("a"));
      if (url.endsWith("/resource")) return json({}, 401);
      if (url.endsWith("/refresh")) return refreshResponse;
      if (url.endsWith("/logout")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    const protectedRequest = api.authFetch("/api/v1/resource");
    const rejected = expect(protectedRequest).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(calls.some((url) => url.endsWith("/refresh"))).toBe(true));
    const logout = api.logout();
    expect(api.getAuthSnapshot()?.session_id).toBeNull();
    expect(calls.some((url) => url.endsWith("/logout"))).toBe(false);
    release(json(snapshot("a")));
    await rejected;
    await logout;
    expect(calls.filter((url) => url.endsWith("/logout"))).toHaveLength(1);
    expect(api.getAuthSnapshot()?.session_id).toBeNull();
  });

  it("never retries an A request with B's cookies", async () => {
    let reads = 0;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/session")) return json(snapshot(++reads === 1 ? "a" : "b"));
      if (url.endsWith("/resource")) return json({}, 401);
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    await expect(api.authFetch("/api/v1/resource")).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/resource"))).toHaveLength(1);
    await vi.waitFor(() => expect(api.getAuthSnapshot()?.session_id).toBe("b"));
  });

  it("closes the old context on a server-detected session mismatch", async () => {
    let reads = 0;
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/session")) return json(snapshot(++reads === 1 ? "a" : "b"));
      if (url.endsWith("/resource")) {
        expect(new Headers(init.headers).get("X-VUI-Session")).toBe("a");
        return json({ error_details: { code: "AUTH_SESSION_CHANGED" } }, 409);
      }
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    await expect(api.authFetch("/api/v1/resource")).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/resource"))).toHaveLength(1);
    await vi.waitFor(() => expect(api.getAuthSnapshot()?.session_id).toBe("b"));
  });

  it("does not revoke a different session during a delayed logout", async () => {
    let reads = 0;
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/session")) return json(snapshot(++reads === 1 ? "a" : "b"));
      if (url.endsWith("/logout")) {
        expect(new Headers(init.headers).get("X-VUI-Session")).toBe("a");
        return json({ error_details: { code: "AUTH_SESSION_CHANGED" } }, 409);
      }
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./sessionApi");
    await api.discoverSession();
    await api.logout();
    await vi.waitFor(() => expect(api.getAuthSnapshot()?.session_id).toBe("b"));
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/logout"))).toHaveLength(1);
  });
});
