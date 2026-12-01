import { afterEach, expect, it, vi } from "vitest";
import { isEventPage, openEvent, readEvent } from "./transfer";

afterEach(() => vi.restoreAllMocks());

it("opens a separate snapshot without event data in the URL or opener", () => {
  const setItem = vi.fn();
  const replace = vi.fn();
  const child = { opener: window, sessionStorage: { setItem }, location: { replace }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(child as unknown as Window);
  const event = { _msg: "private <text>", nested: { x: [1, false, null] } };
  openEvent(event);
  expect(window.open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(child.opener).toBeNull();
  expect(JSON.parse(setItem.mock.calls[0][1])).toEqual(event);
  const url = new URL(replace.mock.calls[0][0]);
  expect(url.search).toBe("");
  expect(url.hash).toMatch(/^#event=[\w-]+$/);
  expect(url.href).not.toContain("private");
  expect(readEvent(url.hash, { getItem: () => setItem.mock.calls[0][1] })).toEqual(event);
});

it("reports blocked popups", () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  expect(() => openEvent({})).toThrow("Разрешите");
});

it("allows an event only within the session that opened it", () => {
  const setItem = vi.fn();
  const replace = vi.fn();
  const child = { opener: window, sessionStorage: { setItem }, location: { replace }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(child as unknown as Window);
  const event = { _msg: "session A event" };
  openEvent(event, "session-a");
  const hash = new URL(replace.mock.calls[0][0]).hash;
  const storage = { getItem: () => setItem.mock.calls[0][1] };
  expect(readEvent(hash, storage, "session-a")).toEqual(event);
  expect(readEvent(hash, storage, "session-b")).toBeNull();
  expect(readEvent(hash, storage)).toBeNull();
  expect(readEvent(hash, { getItem: () => JSON.stringify(event) }, "session-b")).toBeNull();
});

it("closes the blank tab when storage fails", () => {
  const child = { opener: window, sessionStorage: { setItem: () => { throw Error(); } }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(child as unknown as Window);
  expect(() => openEvent({})).toThrow("хранилища");
  expect(child.close).toHaveBeenCalled();
});

it.each([null, "bad json", "[]", "null", '"text"'])("rejects missing or invalid snapshots %s", value => {
  expect(readEvent("#event=id", { getItem: () => value })).toBeNull();
});

it("handles unavailable storage and malformed routes without looking up another event", () => {
  expect(readEvent("#event=id", { getItem: () => { throw Error(); } })).toBeNull();
  expect(readEvent("#event=", { getItem: () => "{}" })).toBeNull();
  expect(isEventPage("#event")).toBe(true);
  expect(isEventPage("#v=1&q=test")).toBe(false);
});
