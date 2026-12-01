import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AggregationNotice } from "./AggregationNotice";

afterEach(cleanup);

it("reports the exact total for a truncated result and supports legacy responses", () => {
  const result = { status: "partial" as const, rows: [{ value: 1 }, { value: 2 }], truncated: true };
  const view = render(<AggregationNotice result={{ ...result, totalGroups: 3 }} />);
  expect(screen.getByRole("status").textContent).toBe("Показано 2 из 3");
  view.rerender(<AggregationNotice result={result} />);
  expect(screen.getByRole("status").textContent).toContain("Показана только часть результата");
  view.rerender(<AggregationNotice result={{ ...result, status: "ready", truncated: false, totalGroups: 2 }} />);
  expect(screen.queryByRole("status")).toBeNull();
});
