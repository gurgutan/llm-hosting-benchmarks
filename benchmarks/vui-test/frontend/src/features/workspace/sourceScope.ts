import type { SearchWorkspace } from "./model";

export function switchWorkspaceSource(current: SearchWorkspace, sourceId: string, selectedFields: readonly string[]): SearchWorkspace {
  const used = new Set(["_time", "_msg", ...selectedFields]);
  current.widgets.forEach((widget) => {
    if (widget.kind === "message_table") { widget.columns.forEach((field) => used.add(field)); used.add(widget.sortField); }
    else {
      widget.data.groupings.forEach((grouping) => used.add(grouping.fieldName));
      widget.data.metrics.forEach((metric) => { if (metric.fieldName) used.add(metric.fieldName); });
    }
  });
  return { ...current, sourceId, fieldProfiles: current.fieldProfiles.filter((profile) => used.has(profile.fieldName)) };
}
