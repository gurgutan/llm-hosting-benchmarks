import { useState } from "react";
import { openEvent } from "./transfer";

export function OpenEventButton({ event }: { readonly event: Record<string, unknown> }) {
  const [error, setError] = useState<string | null>(null);
  function open() {
    setError(null);
    try { openEvent(event); }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось открыть событие.");
    }
  }
  return <>
    <button type="button" className="secondary" onClick={open}>Показать отдельно</button>
    {error && <span role="alert">{error}</span>}
  </>;
}
