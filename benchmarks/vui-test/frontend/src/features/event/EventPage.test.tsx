import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { EventPage } from "./EventPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("renders every original attribute and full safe values without extra actions", () => {
  const event = { _msg: "first\n<script>alert(1)</script>" + "x".repeat(20000), nested: { items: [1, false, null] }, empty: "", count: 4 };
  const { container } = render(<EventPage event={event} />);
  const table = screen.getByRole("table", { name: "Атрибуты события" });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(Object.keys(event).length);
  Object.entries(event).forEach(([field, value], index) => {
    expect(within(rows[index]!).getByRole("rowheader").textContent).toBe(field);
    expect(within(rows[index]!).getByRole("cell").textContent).toBe(typeof value === "string" ? value : JSON.stringify(value, null, 2));
  });
  expect(container.querySelector("script")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

it("copies the full formatted JSON preserving original types", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const event = { _msg: '{"not":"parsed"}', nested: [null, true, 12], value: "\n\\\"" };
  render(<EventPage event={event} />);
  fireEvent.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(writeText).toHaveBeenCalledWith(JSON.stringify(event, null, 2));
  expect(await screen.findByText("Событие скопировано в формате JSON")).toBeTruthy();
});

it("shows copy failure and permits retry", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<EventPage event={{ _msg: "event" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(await screen.findByText(/Не удалось скопировать событие/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Скопировать" }));
  expect(await screen.findByText("Событие скопировано в формате JSON")).toBeTruthy();
});

it("explains unavailable data without displaying a copy action", () => {
  render(<EventPage event={null} />);
  expect(screen.getByText(/Событие недоступно/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
});
