import { expect, test } from "./workspace-api";

const range = { start: "2026-09-08T00:00:00Z", end: "2026-09-08T01:00:00Z" };

for (const requested of ["10s", "auto"]) {
  test(`shows the server interval and saves the ${requested} preference through Load`, async ({ page, workspaceStore }) => {
    const requests: Array<{ widgets: Array<{ data: { groupings: Array<{ interval: string | null }> } }> }> = [];
    let pageRequests = 0;
    let countRequests = 0;
    let releaseCount!: () => void;
    const countReady = new Promise<void>((resolve) => { releaseCount = resolve; });
    await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
      sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs",
      query_limits: { max_range_seconds: 345600, max_page_offset: 9900, search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8, max_aggregation_buckets: 12 },
    } }));
    await page.route("**/api/v1/search/page", (route) => {
      pageRequests += 1;
      return route.fulfill({ json: {
        request_id: "page", source_id: "victorialogs", resolved_time_range: range,
        logs: [{ _time: range.start, _msg: "synthetic", service: "api" }],
        has_next: false, warnings: [], timings_ms: { total: 1, logs: 1 },
      } });
    });
    await page.route("**/api/v1/search/hits", async (route) => {
      countRequests += 1;
      expect(route.request().postDataJSON().time_range).toEqual({ type: "absolute", ...range });
      await countReady;
      await route.fulfill({ json: {
        request_id: "count", source_id: "victorialogs", resolved_time_range: range,
        hits: { timestamps: [range.start], values: [1], total: 1 }, timings_ms: { total: 1, hits: 1 },
      } });
    });
    await page.route("**/api/v1/search/fields", (route) => route.fulfill({ json: { request_id: "fields", source_id: "victorialogs", resolved_time_range: range, fields: ["_time", "_msg", "service"] } }));
    await page.route("**/api/v1/search/field-values", (route) => route.fulfill({ json: { request_id: "values", source_id: "victorialogs", resolved_time_range: range, values: [], truncated: false } }));
    await page.route("**/api/v1/search/aggregate", (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      return route.fulfill({ json: {
        request_id: "aggregate", source_id: "victorialogs", resolved_time_range: range,
        results: body.widgets.map(({ widget_id, data }: { widget_id: string; data: { groupings: Array<{ id: string; kind: string; interval: string }>; metrics: Array<{ id: string }> } }) => {
          const time = data.groupings.find(({ kind }) => kind === "time");
          return { widget_id, status: "ready", truncated: false,
            time_intervals: time ? [{ grouping_id: time.id, requested_interval: time.interval, resolved_interval: "5m", resolution_reason: "bucket_budget", bucket_count: 12 }] : [],
            rows: time ? [range.start, "2026-09-08T00:05:00Z"].map((timestamp) => ({ values: { [time.id]: timestamp, [data.metrics[0].id]: 3 } })) : [{ values: { [data.metrics[0].id]: 6 } }],
          };
        }),
      } });
    });
    await page.goto("/");
    await page.getByLabel("LogsQL запрос").fill("*");
    await page.getByLabel("LogsQL запрос").press("Enter");
    await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
    await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
    await page.getByLabel("Название", { exact: true }).fill("Budget chart");
    await page.getByRole("button", { name: "Линия", exact: true }).click();
    await page.getByLabel("Поиск поля группировки").fill("_time");
    await page.getByRole("listbox", { name: "Результаты поиска группировок" }).getByRole("option", { name: "_time", exact: true }).click();
    const intervalControl = page.getByRole("group", { name: "Интервал 1", exact: true });
    await intervalControl.getByRole("button", { name: requested === "auto" ? "Авто" : requested, exact: true }).click();
    await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
    await expect(page.getByText(/Фактический шаг времени: 5m/)).toBeVisible();
    await expect(intervalControl.getByRole("button", { name: requested === "auto" ? "Авто" : requested, exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByText("Запрос LogsQL", { exact: true }).click();
    await expect(page.locator(".editor-query-details code")).toContainText("_time:5m");
    await expect(page.locator(".workspace-preview polyline")).toHaveCount(1);
    await page.getByRole("button", { name: "Применить", exact: true }).click();
    await expect(page.getByText(/Фактический шаг времени: 5m/)).toBeVisible();
    await expect(page.getByRole("img", { name: "Budget chart", exact: true }).locator("polyline")).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество: загрузка…");
    expect(pageRequests).toBe(1);
    expect(countRequests).toBe(1);
    releaseCount();
    await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
    await expect(page.getByText(/Фактический шаг времени: 5m/)).toBeVisible();
    expect(pageRequests).toBe(1);
    expect(countRequests).toBe(1);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const save = page.getByRole("dialog", { name: "Save search" });
    await save.getByLabel("Enter title").fill(`Bucket ${requested}`);
    await save.getByRole("button", { name: "Save", exact: true }).click();
    await expect(save).not.toBeVisible();
    const stored = workspaceStore[0].workspace.widgets.find((item: { title: string }) => item.title === "Budget chart");
    expect(stored.data.groupings[0].interval).toBe(requested);
    expect(stored.data).not.toHaveProperty("time_intervals");
    await page.reload();
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByRole("dialog", { name: "Load search" }).getByRole("button", { name: `Bucket ${requested}`, exact: true }).click();
    await page.getByLabel("LogsQL запрос").press("Enter");
    await expect(page.getByText(/Фактический шаг времени: 5m/)).toBeVisible();
    await page.getByRole("button", { name: "Редактировать Budget chart", exact: true }).click();
    await expect(page.getByRole("group", { name: "Интервал 1", exact: true }).getByRole("button", { name: requested === "auto" ? "Авто" : requested, exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(requests.filter(({ widgets }) => widgets.some(({ data }) => data.groupings.length)).every(({ widgets }) => widgets.filter(({ data }) => data.groupings.length).every(({ data }) => data.groupings[0].interval === requested))).toBe(true);
  });
}
