import { resolveTimezone, TIMEZONE_EXPERIMENT_ENABLED, timezoneOptions } from "../../shared/timezone";
import type { WorkspaceController } from "../workspace/controller";

const zones = timezoneOptions();

export function TimezoneSelector({ controller }: { readonly controller: WorkspaceController }) {
  const selection = controller.workspace.timeZone ?? "browser";
  const resolved = resolveTimezone(selection);
  const options = zones.includes(selection) || selection === "browser" ? zones : [selection, ...zones];
  return <div className="timezone-control">
    {TIMEZONE_EXPERIMENT_ENABLED && <><span className="timezone-label" id="timezone-label">Часовой пояс</span><div className="timezone-value-row"><select aria-labelledby="timezone-label" value={selection} disabled={controller.canEdit === false} onChange={(event) => controller.dispatch({ type: "replace", workspace: { ...controller.workspace, timeZone: event.target.value } })}>
      <option value="browser">Время браузера</option>
      {options.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
    </select><span className="timezone-resolved">Зона времени: {resolved.zone}</span></div></>}
    {!TIMEZONE_EXPERIMENT_ENABLED && <span className="timezone-resolved">Зона времени: {resolved.zone}</span>}
    {resolved.warning && <small role="status">{resolved.warning}</small>}
  </div>;
}
