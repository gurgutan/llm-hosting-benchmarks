export function exactFieldQuery(field: string, value: unknown): string | null {
  if (!field || field === "_stream" || (typeof value !== "string" && typeof value !== "boolean"
    && (typeof value !== "number" || !Number.isFinite(value)))) return null;
  return `${JSON.stringify(field)}:=${JSON.stringify(String(value))}`;
}

export function appendFieldQuery(query: string, field: string, value: unknown, exclude: boolean): string {
  const filter = exactFieldQuery(field, value);
  if (filter === null) return query;
  const condition = `${exclude ? "NOT " : ""}${filter}`;
  return query.trim() ? `${query} AND ${condition}` : condition;
}
