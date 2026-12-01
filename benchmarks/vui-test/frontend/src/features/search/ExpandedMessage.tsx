import { useEffect, useState } from "react";

import "./ExpandedMessage.css";

export function ExpandedMessage({ value }: { readonly value: string }) {
  const [view, setView] = useState<"compact" | "readable" | "raw">("compact");
  const [copyStatus, setCopyStatus] = useState("");
  const readable = readableMessage(value);
  const compact = compactMessage(value);
  const raw = view === "raw";
  const readableView = view === "readable";

  useEffect(() => setView("compact"), [value]);

  async function copyOriginal() {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus("Исходное сообщение скопировано");
    } catch {
      setCopyStatus("Не удалось скопировать. Откройте исходное сообщение и выделите текст.");
    }
  }

  const displayed = raw ? value : readableView ? readable : compact;
  return <div className="expanded-message">
    <div className="expanded-message-tools">
      <button type="button" className="text-button" aria-expanded={readableView} onClick={() => setView(readableView ? "compact" : "readable")}>{readableView ? "Свернуть JSON" : "Развернуть JSON"}</button>
      <button type="button" className="text-button" aria-pressed={raw} onClick={() => setView(raw ? "compact" : "raw")}>{raw ? "Компактное сообщение" : "Исходное сообщение"}</button>
      <button type="button" className="text-button" onClick={() => void copyOriginal()}>Копировать исходное сообщение</button>
      <span role="status">{copyStatus}</span>
    </div>
    <pre className="event-field-value" aria-label={raw ? "Исходное значение _msg" : readableView ? "Читаемое значение _msg" : "Компактное значение _msg"}>{displayed}</pre>
  </div>;
}

export function compactMessage(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return value;
    return JSON.stringify(parsed);
  } catch {
    return value;
  }
}

export function readableMessage(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return value;
    return formatJsonValue(parsed, 0);
  } catch {
    return value;
  }
}

function formatJsonValue(value: unknown, depth: number): string {
  if (typeof value === "string") return `"${value}"`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value);
  if (!entries.length) return Array.isArray(value) ? "[]" : "{}";
  const indent = "  ".repeat(depth + 1);
  const lines = entries.map(([key, item]) => `${indent}${Array.isArray(value) ? "" : `${JSON.stringify(key)}: `}${formatJsonValue(item, depth + 1)}`);
  return `${Array.isArray(value) ? "[" : "{"}\n${lines.join(",\n")}\n${"  ".repeat(depth)}${Array.isArray(value) ? "]" : "}"}`;
}
