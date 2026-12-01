import type { WidgetSpec } from "./model";

export function requiresPercentileConfirmation(widget: WidgetSpec): boolean {
  return widget.kind === "aggregation" && widget.data.metrics.some((metric) => metric.aggregator === "percentile" && metric.excludeEmpty === undefined);
}

export const percentileConfirmationMessage = "Изменилась обработка пустых значений перцентиля. Откройте настройки виджета и нажмите «Применить», подтвердив выбор. До этого результат не пересчитывается.";
