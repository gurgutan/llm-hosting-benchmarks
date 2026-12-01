import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TablePagination } from "./TablePagination";
import type { TableResult } from "./messageTables";

afterEach(cleanup);

function result(total: number | null): TableResult {
  return { status: "ready", page: 2, maxPage: 100, setPage: vi.fn(), snapshot: {
    request_id: "test", source_id: "victorialogs", logs: [], resolved_time_range: { start: "", end: "" },
    hits: { timestamps: [], values: [], total: 0 }, warnings: [], timings_ms: { total: 0, logs: 0, hits: 0 },
    total_count: total, has_next: true,
  } };
}

describe("table page controls", () => {
  it("provides the exact final page when the count succeeded", () => {
    const state = result(1250);
    render(<TablePagination result={state} />);
    expect(screen.getByText("1250 событий · 13 страниц")).toBeTruthy();
    expect(screen.queryByText("100 строк на страницу")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Последняя страница" }));
    expect(state.setPage).toHaveBeenCalledWith(13);
  });
  it("keeps next navigation when the count is unavailable", () => {
    const state = result(null);
    render(<TablePagination result={state} />);
    expect(screen.queryByRole("button", { name: "Последняя страница" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
    expect(state.setPage).toHaveBeenCalledWith(3);
  });

  it("names the technical final page without pretending it is the end of results", () => {
    const state = { ...result(25000), maxPage: 3 };
    render(<TablePagination result={state} />);
    expect(screen.getByText("25000 событий · 250 страниц")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Доступно страниц: 3");
    expect(screen.queryByRole("button", { name: "Последняя страница" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^4$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Последняя доступная страница" }));
    expect(state.setPage).toHaveBeenCalledWith(3);
  });

  it("stops unknown-count navigation at the cap even when more events exist", () => {
    const state = { ...result(null), maxPage: 2 };
    render(<TablePagination result={state} />);
    fireEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
    expect(state.setPage).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Сузьте запрос или диапазон времени");
    expect(screen.queryByRole("button", { name: /^3$/ })).toBeNull();
  });

  it("shows the real end before the cap for a partial last page", () => {
    const previous = result(150);
    const state = { ...previous, snapshot: { ...previous.snapshot!, has_next: false } };
    render(<TablePagination result={state} />);
    expect(screen.getByText("150 событий · 2 страниц")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Последняя страница" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Следующая страница" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each(["loading", "unavailable", "stale"] as const)("applies the cap while independent count is %s", (status) => {
    const state: TableResult = { ...result(25000), maxPage: 2, count: { status, hits: { timestamps: [], values: [], total: 25000 } } };
    render(<TablePagination result={state} />);
    expect(screen.queryByText("25000 событий · 250 страниц")).toBeNull();
    expect(screen.queryByRole("button", { name: /Последняя/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Следующая страница" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Доступно страниц: 2");
  });

  it("keeps the cap after a delayed independent count becomes ready", () => {
    const state: TableResult = { ...result(null), maxPage: 3, count: { status: "loading" } };
    const { rerender } = render(<TablePagination result={state} />);
    fireEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
    expect(state.setPage).toHaveBeenCalledWith(3);
    rerender(<TablePagination result={{ ...state, page: 3, count: { status: "ready", hits: { timestamps: [], values: [], total: 25000 } } }} />);
    expect(screen.getByText("25000 событий · 250 страниц")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Последняя страница" })).toBeNull();
    expect(screen.getByRole("button", { name: "Последняя доступная страница" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Следующая страница" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: /^4$/ })).toBeNull();
  });
});
