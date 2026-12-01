import { useState } from "react";

import { Icon } from "../../shared/ui/Icon";
import "./event.css";

export function EventPage({ event }: { readonly event: Record<string, unknown> | null }) {
  const [copyStatus, setCopyStatus] = useState("");

  async function copyEvent() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(event, null, 2));
      setCopyStatus("Событие скопировано в формате JSON");
    } catch {
      setCopyStatus("Не удалось скопировать событие. Проверьте разрешение браузера на доступ к буферу обмена.");
    }
  }

  return <main className="event-page">
    <header className="event-page-header">
      <h1>Событие</h1>
      {event !== null && <button type="button" onClick={() => void copyEvent()}><Icon name="copy" />Скопировать</button>}
    </header>
    {event === null ? <p className="event-page-unavailable">Событие недоступно. Откройте его заново из таблицы сообщений.</p> : <>
      <p className="event-page-copy-status" role="status">{copyStatus}</p>
      <table className="event-page-table" aria-label="Атрибуты события">
        <thead><tr><th scope="col">Атрибут</th><th scope="col">Значение</th></tr></thead>
        <tbody>{Object.entries(event).map(([field, value]) => <tr key={field}>
          <th scope="row">{field}</th>
          <td><pre>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre></td>
        </tr>)}</tbody>
      </table>
    </>}
  </main>;
}
