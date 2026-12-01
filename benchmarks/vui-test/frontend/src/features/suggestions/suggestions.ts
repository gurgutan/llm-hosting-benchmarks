import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { isQueryRangeError, type LogExplorerApi } from "../../shared/api/client";
import type { SearchUiState } from "../search/urlState";
import type { FieldValueKind } from "../workspace/model";

export interface SearchSuggestion {
  readonly kind: "syntax" | "field" | "value";
  readonly label: string;
  readonly detail: string;
  readonly value: string;
  readonly incomplete?: boolean;
}

interface CaretContext {
  readonly kind: "syntax" | "field" | "value" | "none";
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
  readonly field?: string;
  readonly quoted: boolean;
}

interface Input {
  readonly sourceId?: string;
  readonly streamIds?: readonly string[];
  readonly streamRevision?: string;
  readonly blocked?: boolean;
  readonly api: LogExplorerApi;
  readonly query: string;
  readonly caret: number;
  readonly timeRange: SearchUiState["timeRange"];
  readonly fieldKinds: Readonly<Record<string, FieldValueKind>>;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly onChange: (value: string, caret: number) => void;
  readonly onRangeFailure?: (reason: unknown) => void;
}

const syntaxCatalog: readonly SearchSuggestion[] = [
  { kind: "syntax", label: "AND", detail: "логическое И", value: "AND" },
  { kind: "syntax", label: "OR", detail: "логическое ИЛИ", value: "OR" },
  { kind: "syntax", label: "NOT", detail: "исключение", value: "NOT" },
  { kind: "syntax", label: "| stats", detail: "агрегация", value: "| stats " },
  { kind: "syntax", label: "| fields", detail: "выбор полей", value: "| fields " },
  { kind: "syntax", label: "| sort", detail: "сортировка", value: "| sort by (" },
  { kind: "syntax", label: "| limit", detail: "ограничение", value: "| limit " },
];

const fieldKindLabels: Readonly<Record<FieldValueKind, string>> = {
  string: "string",
  integer: "long",
  float: "double",
  duration_ms: "duration_ms",
  boolean: "boolean",
  timestamp: "timestamp",
  json: "object",
};

class ExpiringCache<T> {
  private readonly entries = new Map<string, { readonly value: T; readonly expiresAt: number }>();

  constructor(private readonly capacity: number, private readonly ttlMs: number) {}

  get(key: string) {
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= Date.now()) { this.entries.delete(key); return undefined; }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    const oldest = this.entries.keys().next().value;
    if (this.entries.size > this.capacity && oldest) this.entries.delete(oldest);
  }
}

const fieldCache = new ExpiringCache<readonly string[]>(64, 60_000);
const valueCache = new ExpiringCache<{ readonly values: readonly { readonly value: string; readonly hits: number }[]; readonly truncated: boolean }>(128, 15_000);

export function useSearchSuggestions(input: Input) {
  const context = useMemo(() => scanCaret(input.query, input.caret), [input.caret, input.query]);
  const [remote, setRemote] = useState<readonly SearchSuggestion[]>([]);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const syntax = useMemo(
    () => context.kind === "syntax" && context.prefix ? syntaxItems(context.prefix) : [],
    [context],
  );
  const items = dismissed ? [] : [...syntax, ...remote].slice(0, 50);

  useEffect(() => {
    request.current?.abort();
    setRemote([]);
    if (dismissed || input.blocked) return undefined;
    if (context.kind === "field" && context.prefix.length >= 1) {
      return requestFields(input, context, request, setRemote);
    }
    if (context.kind === "value" && valuePrefixAllowed(context.field ?? "", context.prefix)) {
      return requestValues(input, context, request, setRemote);
    }
    return undefined;
  }, [context, dismissed, input.api, input.onRangeFailure, input.query, input.timeRange, input.streamIds, input.streamRevision, input.sourceId, input.blocked]);

  useEffect(() => setActive(0), [context, remote]);

  const accept = useCallback((index = active) => {
    const item = items[index];
    if (!item) return false;
    const insertion = item.kind === "field" ? `${item.value}: ` : item.kind === "value" ? quoteValue(item.value, context.quoted) : item.value;
    const value = `${input.query.slice(0, context.start)}${insertion}${input.query.slice(context.end)}`;
    const caret = context.start + insertion.length;
    request.current?.abort();
    setRemote([]);
    setDismissed(true);
    input.onChange(value, caret);
    requestAnimationFrame(() => input.inputRef.current?.setSelectionRange(caret, caret));
    return true;
  }, [active, context, input, items]);

  const dismiss = useCallback(() => {
    request.current?.abort();
    setRemote([]);
    setDismissed(true);
  }, []);

  const resume = useCallback(() => setDismissed(false), []);

  return {
    active,
    items,
    move: (delta: number) => setActive((current) => items.length ? (current + delta + items.length) % items.length : 0),
    accept,
    dismiss,
    resume,
  };
}

function requestFields(input: Input, context: CaretContext, request: RefObject<AbortController | null>, setRemote: (items: readonly SearchSuggestion[]) => void) {
  const key = JSON.stringify({ query: scopeQuery(input.query, context), range: input.timeRange, ...streamSelection(input) });
  const cached = fieldCache.get(key);
  if (cached) {
    setRemote(toFields(cached, context.prefix, input.fieldKinds));
    return undefined;
  }
  const timer = window.setTimeout(async () => {
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await input.api.fields({ query: scopeQuery(input.query, context), time_range: input.timeRange, limit: 50, ...streamSelection(input) }, controller.signal);
      if (request.current !== controller || controller.signal.aborted) return;
      fieldCache.set(key, result.fields);
      setRemote(toFields(result.fields, context.prefix, input.fieldKinds));
    } catch (reason) {
      if (!controller.signal.aborted && request.current === controller) {
        if (isQueryRangeError(reason)) input.onRangeFailure?.(reason);
        setRemote([]);
      }
    }
  }, 300);
  return () => window.clearTimeout(timer);
}

function requestValues(input: Input, context: CaretContext, request: RefObject<AbortController | null>, setRemote: (items: readonly SearchSuggestion[]) => void) {
  const field = context.field ?? "";
  const key = JSON.stringify({ query: scopeQuery(input.query, context), range: input.timeRange, field, ...streamSelection(input) });
  const cached = valueCache.get(key);
  if (cached) {
    setRemote(toValues(cached.values, context.prefix, cached.truncated));
    return undefined;
  }
  const timer = window.setTimeout(async () => {
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await input.api.fieldValues({ query: scopeQuery(input.query, context), time_range: input.timeRange, field, limit: 50, ...streamSelection(input) }, controller.signal);
      if (request.current !== controller || controller.signal.aborted) return;
      const cachedResult = { values: result.values, truncated: result.truncated };
      valueCache.set(key, cachedResult);
      setRemote(toValues(result.values, context.prefix, result.truncated));
    } catch (reason) {
      if (!controller.signal.aborted && request.current === controller) {
        if (isQueryRangeError(reason)) input.onRangeFailure?.(reason);
        setRemote([]);
      }
    }
  }, 300);
  return () => window.clearTimeout(timer);
}

function scanCaret(query: string, caret: number): CaretContext {
  const end = tokenEnd(query, caret);
  const before = query.slice(0, caret);
  const quoted = hasOpenQuote(before);
  const tokenStart = Math.max(before.lastIndexOf(" ") + 1, before.lastIndexOf("(") + 1, before.lastIndexOf(")") + 1);
  const token = query.slice(tokenStart, caret);
  const pipe = before.lastIndexOf("|");
  if (pipe >= 0 && pipe < caret) {
    return { kind: "syntax", start: tokenStart, end, prefix: token.replace(/^\|\s*/, ""), quoted: false };
  }
  const valueMatch = /([A-Za-z_][A-Za-z0-9_.-]*):\s*([^\s()]*)$/.exec(before);
  if (valueMatch) {
    const rawPrefix = valueMatch[2];
    const prefix = rawPrefix.replace(/^"/, "");
    return {
      kind: "value",
      start: caret - rawPrefix.length,
      end,
      prefix,
      field: valueMatch[1],
      quoted: rawPrefix.startsWith('"'),
    };
  }
  const spacedValue = /([A-Za-z_][A-Za-z0-9_.-]*):\s*$/.exec(before.slice(0, tokenStart));
  if (quoted && spacedValue) return { kind: "value", start: tokenStart, end, prefix: token.replace(/^"/, ""), field: spacedValue[1], quoted: true };
  if (!token || /\|\s*[^\s]*$/.test(before)) return { kind: "syntax", start: tokenStart, end, prefix: token.replace(/^\|\s*/, ""), quoted: false };
  return { kind: "field", start: tokenStart, end, prefix: token, quoted: false };
}

function streamSelection(input: Input) {
  return { source_id: input.sourceId, ...(input.streamIds?.length ? { stream_ids: [...input.streamIds].sort(), stream_revision: input.streamRevision } : {}) };
}

function tokenEnd(query: string, caret: number) {
  let end = caret;
  while (end < query.length && !/[\s()]/.test(query[end] ?? "")) end += 1;
  return end;
}

function hasOpenQuote(value: string) {
  let escaped = false;
  let quoted = false;
  for (const character of value) {
    if (escaped) { escaped = false; continue; }
    if (character === "\\") { escaped = true; continue; }
    if (character === '"') quoted = !quoted;
  }
  return quoted;
}

function scopeQuery(query: string, context: CaretContext) {
  const scoped = `${query.slice(0, context.start)}*${query.slice(context.end)}`.trim();
  return scoped || "*";
}

function syntaxItems(prefix: string) {
  const normalized = prefix.toLowerCase();
  return syntaxCatalog.filter((item) => item.label.toLowerCase().includes(normalized));
}

function toFields(
  fields: readonly string[],
  prefix: string,
  fieldKinds: Readonly<Record<string, FieldValueKind>>,
) {
  const normalized = prefix.toLowerCase();
  return fields.filter((field) => field.toLowerCase().includes(normalized)).map((field) => ({
    kind: "field" as const,
    label: field,
    detail: fieldKinds[field] ? fieldKindLabels[fieldKinds[field]] : "unknown",
    value: field,
  }));
}

function toValues(values: readonly { readonly value: string; readonly hits: number }[], prefix: string, truncated: boolean) {
  const normalized = prefix.toLowerCase();
  return values.filter((item) => item.value.toLowerCase().includes(normalized)).map((item) => ({ kind: "value" as const, label: item.value, detail: `${item.hits} совпадений${truncated ? " · выборка ограничена" : " · может быть неполной"}`, value: item.value, incomplete: true }));
}

function valuePrefixAllowed(field: string, prefix: string) {
  return prefix.length >= (/(id|uuid|trace|xray|hash|token|key)$/i.test(field) ? 4 : 2);
}

function quoteValue(value: string, quoted: boolean) {
  if (quoted || /[\s()]/.test(value)) return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  return value;
}
