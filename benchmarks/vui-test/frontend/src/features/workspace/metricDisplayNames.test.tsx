import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WidgetEditor } from "./editor";
import type { WidgetSpec } from "./model";
import { aggregateRenderers } from "./renderers";

const widget: Extract<WidgetSpec, { kind: "aggregation" }> = {
  id: "metric", kind: "aggregation", title: "Задержка", layout: { x: 0, y: 0, w: 6, h: 3 },
  query: { filterClause: "", limit: null },
  data: { groupings: [], metrics: [{ id: "requests", aggregator: "count", fieldName: null, percentile: null, displayName: "Количество" }], sort: [], rowLimit: null },
  visualization: { kind: "single_number", unit: null },
};

afterEach(cleanup);

describe("REQ-32 metric names across visualizations", () => {
  it("keeps a custom name while switching through all visualizations", () => {
    const onApply = vi.fn();
    render(<WidgetEditor widget={widget} fields={[]} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Имя метрики 1"), { target: { value: "Успешные запросы" } });
    for (const name of ["Гистограмма", "Линия", "Область", "Таблица", "Число"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect((screen.getByLabelText("Имя метрики 1") as HTMLInputElement).value).toBe("Успешные запросы");
    }
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    expect(onApply.mock.calls[0][0].data.metrics[0]).toMatchObject({ id: "requests", displayName: "Успешные запросы" });
  });

  it("shows a number caption and reveals its full name on hover and keyboard focus", () => {
    const name = "Полное имя метрики с подробным описанием";
    const aggregation = { ...widget.data, metrics: [{ ...widget.data.metrics[0], displayName: name }] };
    const { container } = render(aggregateRenderers.single_number({ title: widget.title, aggregation, result: { status: "ready", rows: [{ requests: 42 }] } }));
    const value = screen.getByLabelText(widget.title);
    expect(value.textContent).toBe("42");
    expect(value.tabIndex).toBe(0);
    expect(container.querySelector(".workspace-number-caption")?.textContent).toBe(name);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(value.parentElement!);
    expect(screen.getByRole("tooltip").textContent).toBe(name);
    expect(value.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseLeave(value.parentElement!);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(value);
    expect(screen.getByRole("tooltip").textContent).toBe(name);
    fireEvent.keyDown(value, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.blur(value);
    fireEvent.focus(value);
    expect(screen.getByRole("tooltip").textContent).toBe(name);
    fireEvent.blur(value);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("uses the automatic name for an unnamed number, including zero", () => {
    const aggregation = { ...widget.data, metrics: [{ ...widget.data.metrics[0], displayName: null }] };
    const { container } = render(aggregateRenderers.single_number({ title: widget.title, aggregation, result: { status: "ready", rows: [{ requests: 0 }] } }));
    expect(screen.getByLabelText(widget.title).textContent).toBe("0");
    expect(container.querySelector(".workspace-number-caption")?.textContent).toBe("Количество");
  });

  it.each(["bar", "line", "area"] as const)("uses custom names in %s legends and tooltips", (kind) => {
    const name = "Успешные запросы";
    const aggregation = { ...widget.data, groupings: [{ id: "time", kind: "time" as const, fieldName: "_time", interval: "1m" }], metrics: [{ ...widget.data.metrics[0], displayName: name }] };
    const { container } = render(aggregateRenderers[kind]({ title: widget.title, aggregation, result: { status: "ready", rows: [{ time: "2026-09-10T00:00:00Z", requests: 42 }] } }));
    expect(screen.getByLabelText(`Серии ${widget.title}`).textContent).toContain(name);
    fireEvent.focus(container.querySelector(kind === "bar" ? ".chart-bar-column" : ".chart-series circle")!);
    expect(screen.getByRole("tooltip").textContent).toContain(name);
  });
});
