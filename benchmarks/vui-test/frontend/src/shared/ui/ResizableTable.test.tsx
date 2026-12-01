import { createRef } from "react";
import { act, fireEvent, render, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TableActionsContext, type TableActions } from "./TableActions";
import { ResizableTable } from "./ResizableTable";

describe("ResizableTable", () => {
  it("resizes columns by keyboard without crossing their minimum width", () => {
    const { container } = render(<ResizableTable ariaLabel="Тестовая таблица" columns={[
      { id: "service", label: "Сервис", width: 120, minWidth: 96 },
      { id: "count", label: "Количество", width: 100, minWidth: 80 },
    ]}><tr><td>api</td><td>7</td></tr></ResizableTable>);
    const resizer = container.querySelector<HTMLElement>('[aria-label="Изменить ширину колонки Сервис"]');
    if (!resizer) throw new Error("missing service resizer");

    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(container.querySelector("col")?.getAttribute("style")).toContain("136px");
    for (let index = 0; index < 10; index += 1) fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(container.querySelector("col")?.getAttribute("style")).toContain("96px");
  });

  it("uses defaults for prototype-like field names in an empty controlled map", () => {
    const { container } = render(<ResizableTable ariaLabel="Special fields" widths={{}} columns={[
      { id: "constructor", label: "constructor", width: 180, minWidth: 88 },
      { id: "__proto__", label: "__proto__", width: 200, minWidth: 88 },
    ]}><tr><td>a</td><td>b</td></tr></ResizableTable>);
    expect([...container.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["180px", "200px"]);
  });

  it("uses controlled widths and emits the complete width map on resize", () => {
    const onWidthsChange = vi.fn();
    const { container, rerender } = render(<ResizableTable ariaLabel="Тестовая таблица" widths={{ service: 120, count: 100 }} onWidthsChange={onWidthsChange} columns={[
      { id: "service", label: "Сервис", width: 180, minWidth: 96 },
      { id: "count", label: "Количество", width: 180, minWidth: 80 },
    ]}><tr><td>api</td><td>7</td></tr></ResizableTable>);
    const resizer = container.querySelector<HTMLElement>('[aria-label="Изменить ширину колонки Сервис"]');
    if (!resizer) throw new Error("missing service resizer");

    expect(container.querySelector("col")?.getAttribute("style")).toContain("120px");
    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(onWidthsChange).toHaveBeenCalledWith({ service: 136, count: 100 });

    rerender(<ResizableTable ariaLabel="Тестовая таблица" widths={{ service: 136, count: 100 }} onWidthsChange={onWidthsChange} columns={[
      { id: "service", label: "Сервис", width: 180, minWidth: 96 },
      { id: "count", label: "Количество", width: 180, minWidth: 80 },
    ]}><tr><td>api</td><td>7</td></tr></ResizableTable>);
    expect(container.querySelector("col")?.getAttribute("style")).toContain("136px");
  });

  it("resizes only the selected column and clamps its minimum in fixed mode", () => {
    const { container } = render(<ResizableTable ariaLabel="Fixed" columns={[
      { id: "a", label: "A", width: 160, minWidth: 88 },
      { id: "b", label: "B", width: 160, minWidth: 88 },
      { id: "c", label: "C", width: 160, minWidth: 88 },
      { id: "d", label: "D", width: 160, minWidth: 88 },
    ]}><tr><td>a</td><td>b</td><td>c</td><td>d</td></tr></ResizableTable>);
    const resizer = within(container).getByRole("separator", { name: "Изменить ширину колонки B" });
    const widths = () => [...container.querySelectorAll("col")].map((col) => col.style.width);
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(4);
    expect(container.querySelector("table")?.style.minWidth).toBe("100%");
    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(widths()).toEqual(["160px", "176px", "160px", "160px"]);
    expect(container.querySelector("table")?.style.minWidth).toBe("");
    for (let index = 0; index < 20; index += 1) fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(widths()).toEqual(["160px", "88px", "160px", "160px"]);
    expect(container.querySelector("table")?.style.width).toBe("568px");
  });

  it("exposes a resizer for the last column in a single-column fixed table", () => {
    const { container } = render(<ResizableTable ariaLabel="Single" columns={[
      { id: "a", label: "A", width: 160, minWidth: 88 },
    ]}><tr><td>a</td></tr></ResizableTable>);
    const resizer = within(container).getByRole("separator", { name: "Изменить ширину колонки A" });

    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
    expect(container.querySelector("table")?.style.minWidth).toBe("100%");
    for (let index = 0; index < 10; index += 1) fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect([...container.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["88px"]);
    expect(container.querySelector("table")?.style.minWidth).toBe("");
    expect(container.querySelector("table")?.style.width).toBe("88px");
  });


  it("uses the rendered fractional width only for the selected fixed column", () => {
    const { container } = render(<ResizableTable ariaLabel="Stretched" columns={[
      { id: "a", label: "A", width: 160, minWidth: 88 },
      { id: "b", label: "B", width: 160, minWidth: 88 },
      { id: "c", label: "C", width: 160, minWidth: 88 },
    ]}><tr><td>a</td><td>b</td><td>c</td></tr></ResizableTable>);
    container.querySelectorAll("th").forEach((cell, index) => {
      vi.spyOn(cell, "getBoundingClientRect").mockReturnValue({ width: 200.25 + index } as DOMRect);
    });
    expect(container.querySelector("table")?.style.minWidth).toBe("100%");
    fireEvent.keyDown(container.querySelector('[role="separator"]')!, { key: "ArrowRight" });
    expect([...container.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["216.25px", "201.25px", "202.25px"]);
    expect(container.querySelector("table")?.style.width).toBe("619.75px");
    expect(container.querySelector("table")?.style.minWidth).toBe("");
  });


  it("equalizes columns within the current container and keeps minimums when narrow", () => {
    const actions = createRef<TableActions>();
    const { container } = render(<TableActionsContext value={actions}>
      <ResizableTable ariaLabel="Alignment" columns={[
        { id: "_time", label: "Timestamp", width: 190, minWidth: 145 },
        { id: "service", label: "Service", width: 160, minWidth: 88 },
      ]}><tr><td>time</td><td>api</td></tr></ResizableTable>
    </TableActionsContext>);
    const available = vi.spyOn(container, "clientWidth", "get").mockReturnValue(601);
    act(() => actions.current?.equalizeWidths());
    expect([...container.querySelectorAll("col")].map((column) => column.style.width)).toEqual(["300px", "300px"]);
    expect(container.querySelector("table")?.style.width).toBe("600px");
    available.mockReturnValue(200);
    act(() => actions.current?.equalizeWidths());
    expect([...container.querySelectorAll("col")].map((column) => column.style.width)).toEqual(["145px", "145px"]);
    expect(container.querySelector("table")?.style.width).toBe("290px");
    expect(container.querySelector("table")?.style.minWidth).toBe("");
  });

  it("restores saved widths without stretching and emits integer widths for persistence", () => {
    const onWidthsChange = vi.fn();
    const { container } = render(<ResizableTable ariaLabel="Saved" widths={{ a: 160, b: 160 }} onWidthsChange={onWidthsChange} columns={[
      { id: "a", label: "A", width: 160, minWidth: 88 },
      { id: "b", label: "B", width: 160, minWidth: 88 },
    ]}><tr><td>a</td><td>b</td></tr></ResizableTable>);
    expect(container.querySelector("table")?.style.minWidth).toBe("");
    container.querySelectorAll("th").forEach((cell) => {
      vi.spyOn(cell, "getBoundingClientRect").mockReturnValue({ width: 160.25 } as DOMRect);
    });
    fireEvent.keyDown(within(container).getByRole("separator", { name: "Изменить ширину колонки A" }), { key: "ArrowRight" });
    expect(onWidthsChange).toHaveBeenCalledWith({ a: 176, b: 160 });
  });

  it("autosizes from the longest displayed heading or cell and ignores a single click", () => {
    const onWidthsChange = vi.fn();
    const view = render(<ResizableTable ariaLabel="Autofit" widths={{ service: 120, count: 120 }} onWidthsChange={onWidthsChange} columns={[
      { id: "service", label: <span title="raw service name that must not be measured">Service</span>, width: 120, minWidth: 96 },
      { id: "count", label: "Count", width: 120, minWidth: 88 },
    ]}>
      <tr><td><span title="raw short value">formatted</span></td><td>1</td></tr>
      <tr><td><span title="raw value that is much longer than what is shown">formatted display value</span></td><td>2</td></tr>
    </ResizableTable>);
    const heading = within(view.container).getByRole("columnheader", { name: /^Service/ });
    const measurement = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.style.position === "absolute") return { width: (this.textContent?.length ?? 0) * 10 } as DOMRect;
      return { width: 120 } as DOMRect;
    });

    fireEvent.click(heading);
    expect(onWidthsChange).not.toHaveBeenCalled();
    fireEvent.doubleClick(heading);

    expect(onWidthsChange).toHaveBeenCalledTimes(1);
    const next = onWidthsChange.mock.calls[0]?.[0] as Record<string, number>;
    expect(next.service).toBeGreaterThan(120);
    expect(next.service).toBeLessThan(400);
    expect(next.count).toBe(120);
    expect(next.service).toBeGreaterThan(next.count);
    expect(heading.querySelector("[title]")?.getAttribute("title")).toContain("raw service");
    measurement.mockRestore();
  });

  it("does not autosize when the separator receives a double click", () => {
    const onWidthsChange = vi.fn();
    const { container } = render(<ResizableTable ariaLabel="Separator" widths={{ service: 120, count: 120 }} onWidthsChange={onWidthsChange} columns={[
      { id: "service", label: "Service", width: 120, minWidth: 96 },
      { id: "count", label: "Count", width: 120, minWidth: 88 },
    ]}>
      <tr><td>formatted service value</td><td>1</td></tr>
    </ResizableTable>);
    const separator = within(container).getByRole("separator", { name: "Изменить ширину колонки Service" });

    fireEvent.doubleClick(separator);

    expect(onWidthsChange).not.toHaveBeenCalled();
    expect([...container.querySelectorAll("col")].map((column) => column.style.width)).toEqual(["120px", "120px"]);
  });

});
