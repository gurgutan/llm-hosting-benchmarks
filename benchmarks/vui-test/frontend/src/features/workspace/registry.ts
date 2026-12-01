import type { WidgetSpec, VisualizationKind } from "./model";
import { aggregateRenderers, type AggregateRenderer } from "./renderers";
import { createElement, Fragment } from "react";
import { AggregationNotice } from "./AggregationNotice";

export interface DataFamilyRegistration {
  readonly kind: WidgetSpec["kind"];
  readonly label: string;
  readonly description: string;
}

export interface VisualizationRegistration {
  readonly kind: VisualizationKind;
  readonly label: string;
  readonly renderer: AggregateRenderer;
}

export const dataFamilies: readonly DataFamilyRegistration[] = [
  { kind: "aggregation", label: "Агрегация", description: "Группировки и метрики по общему запросу" },
  { kind: "message_table", label: "Таблица сообщений", description: "События и выбранные поля" },
];

export const visualizations: readonly VisualizationRegistration[] = [
  { kind: "single_number", label: "Число", renderer: aggregateRenderers.single_number },
  { kind: "data_table", label: "Таблица", renderer: aggregateRenderers.data_table },
  { kind: "bar", label: "Гистограмма", renderer: aggregateRenderers.bar },
  { kind: "line", label: "Линия", renderer: aggregateRenderers.line },
  { kind: "area", label: "Область", renderer: aggregateRenderers.area },
];

export function rendererFor(kind: VisualizationKind) {
  const registration = visualizations.find((item) => item.kind === kind);
  if (!registration) throw new Error(`Unknown visualization: ${kind}`);
  return ((props) => createElement(Fragment, null, createElement(AggregationNotice, { result: props.result }), registration.renderer(props))) satisfies AggregateRenderer;
}
