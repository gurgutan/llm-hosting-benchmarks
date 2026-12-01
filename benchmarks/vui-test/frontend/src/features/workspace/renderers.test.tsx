import { TimezoneContext } from "../../shared/timezoneContext";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { aggregateRenderers } from "./renderers";

afterEach(cleanup);

describe("aggregate renderers", () => {
  it("renders a full-width chart surface with temporal axis marks", () => {
    const result = {
      status: "ready" as const,
      rows: [
        { _time: "2026-09-04T09:00:00Z", count: 2 },
        { _time: "2026-09-04T09:01:00Z", count: 5 },
        { _time: "2026-09-04T09:02:00Z", count: 3 },
      ],
    };

    const { container } = render(<TimezoneContext.Provider value="UTC">{aggregateRenderers.bar({ title: "Количество сообщений", result })}</TimezoneContext.Provider>);

    expect(screen.getByRole("img", { name: "Гистограмма событий" }).getAttribute("preserveAspectRatio")).toBe("none");
    const axis = screen.getByLabelText("Временная шкала Количество сообщений");
    expect(axis.querySelectorAll("time")).toHaveLength(3);
    expect([...axis.querySelectorAll("time")].map((time) => time.dateTime)).toEqual(result.rows.map((row) => row._time));
    expect(screen.getByLabelText("Вертикальная шкала Количество сообщений").textContent).toContain("0");
    expect(container.querySelectorAll(".chart-bar-column")).toHaveLength(3);
    expect(container.querySelectorAll(".chart-hover-column")).toHaveLength(3);
    fireEvent.pointerEnter(container.querySelectorAll(".chart-hover-column")[0]!);
    expect(screen.getByRole("tooltip").getAttribute("aria-label")).toBe("Время 04.09.2026, 09:00:00,000; значение 2");
  });
});

const aggregation = {
  groupings: [{ id: "group", kind: "field" as const, fieldName: "status", interval: null }],
  metrics: [{ id: "low", aggregator: "min" as const, fieldName: "duration", percentile: null, displayName: "Минимум" }, { id: "high", aggregator: "max" as const, fieldName: "duration", percentile: null, displayName: "Максимум" }],
  sort: [], rowLimit: null,
};

it("uses declared metrics, draws adjacent signed fractional bars and supports focus", () => {
  const { container } = render(aggregateRenderers.bar({ title: "Длительность", aggregation, result: { status: "ready", rows: [{ group: 500, low: -0.02, high: 0.04 }] } }));
  const bars = [...container.querySelectorAll(".chart-bar-column")];
  expect(bars).toHaveLength(2);
  expect(bars[0].getAttribute("x")).not.toBe(bars[1].getAttribute("x"));
  expect(Number(bars[0].getAttribute("y"))).toBeGreaterThan(Number(bars[1].getAttribute("y")));
  expect(screen.getByLabelText("Серии Длительность").textContent).toContain("МинимумМаксимум");
  fireEvent.focus(bars[0]);
  expect(screen.getByRole("tooltip").textContent).toContain("-0,02");
  expect(screen.getByLabelText("Вертикальная шкала Длительность").textContent).not.toContain("500");
});

it("spaces time points by timestamps and breaks lines at null values", () => {
  const spec = { ...aggregation, groupings: [{ id: "time", kind: "time" as const, fieldName: "_time", interval: "1m" }] };
  const { container } = render(aggregateRenderers.line({ title: "Время", aggregation: spec, result: { status: "ready", rows: [
    { time: "2026-01-01T00:10:00Z", low: 1, high: 2 },
    { time: "2026-01-01T00:00:00Z", low: 1, high: 2 },
    { time: "2026-01-01T00:01:00Z", low: null, high: 2 },
  ] } }));
  expect(container.querySelectorAll("polyline")).toHaveLength(4);
  const circles = [...container.querySelectorAll(".chart-series")][1].querySelectorAll("circle");
  const xs = [...circles].map((circle) => Number(circle.getAttribute("cx")));
  expect((xs[1] - xs[0]) / (xs[2] - xs[0])).toBeCloseTo(0.1);
  fireEvent.focus(circles[1]);
  expect(screen.getByRole("tooltip").textContent).toContain("Максимум");
});

it("keeps missing metrics empty in charts and single numbers", () => {
  const result = { status: "ready" as const, rows: [{ group: 500, low: null, high: null }] };
  const view = render(aggregateRenderers.line({ title: "Нет", aggregation, result }));
  expect(screen.getByRole("status").textContent).toBe("Нет данных");
  view.rerender(aggregateRenderers.single_number({ title: "Нет", aggregation: { ...aggregation, groupings: [] }, result }));
  expect(screen.getByRole("status").textContent).toBe("Нет данных");
});

it("dismisses tooltip when the result is replaced", () => {
  const view = render(aggregateRenderers.bar({ title: "Обновление", aggregation, result: { status: "ready", rows: [{ group: 1, low: 2, high: 3 }] } }));
  fireEvent.focus(view.container.querySelector(".chart-bar-column")!);
  expect(screen.getByRole("tooltip")).not.toBeNull();
  view.rerender(aggregateRenderers.bar({ title: "Обновление", aggregation, result: { status: "ready", rows: [{ group: 1, low: 4, high: 5 }] } }));
  expect(screen.queryByRole("tooltip")).toBeNull();
});


it("does not display the first group as a total or stale data on error", () => {
  const view = render(aggregateRenderers.single_number({ title: "Total", aggregation, result: { status: "ready", rows: [{ low: 2 }, { low: 2998 }] } }));
  expect(screen.getByRole("status").textContent).toContain("без группировок");
  expect(view.container.querySelector("output")).toBeNull();
  view.rerender(aggregateRenderers.single_number({ title: "Total", aggregation: { ...aggregation, groupings: [] }, result: { status: "error", rows: [{ low: 2 }], message: "failed" } }));
  expect(screen.getByRole("status").textContent).toBe("failed");
});
