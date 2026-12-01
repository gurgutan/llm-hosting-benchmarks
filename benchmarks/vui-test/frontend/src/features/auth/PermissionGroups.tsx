import { Check, ChevronDown, Minus } from "lucide-react";
import { permissionName } from "./permissionName";

const areas = [
  { name: "Поиск", namespaces: ["search"] },
  { name: "Источники", namespaces: ["source"] },
  { name: "Рабочие пространства", namespaces: ["workspace"] },
  { name: "Администрирование", namespaces: ["user", "group", "role", "assignment", "settings"] },
];

export function groupPermissions<T>(items: readonly T[], permission: (item: T) => string) {
  const groups = [...areas, { name: "Другие права", namespaces: [] }]
    .map(({ name }) => ({ name, items: [] as T[] }));
  for (const item of items) {
    const namespace = permission(item).split(".")[0];
    const index = areas.findIndex((area) => area.namespaces.includes(namespace));
    groups[index < 0 ? areas.length : index].items.push(item);
  }
  return groups.filter((group) => group.items.length > 0);
}

type Permission = { code: string; granted?: boolean; origins?: { key: string; label: string }[] };

export function PermissionGroups({ permissions, headingLevel: Heading = "h3" }: {
  permissions: readonly Permission[];
  headingLevel?: "h3" | "h4" | "h5";
}) {
  return <div className="permission-groups">
    {groupPermissions(permissions, (permission) => permission.code).map((group) =>
      <div className="permission-group" key={group.name}>
        <Heading>{group.name}</Heading>
        <ul role="list">
          {group.items.map(({ code, granted = true, origins }) => <li key={code}>
            {granted && origins?.length ? <details>
              <summary className="permission-chip">
                <PermissionStatus code={code} granted />
                <ChevronDown className="permission-expand" size={12} aria-hidden="true" />
              </summary>
              <ul>{origins.map((origin) => <li key={origin.key}>{origin.label}</li>)}</ul>
            </details> : <span className="permission-chip" data-granted={granted}>
              <PermissionStatus code={code} granted={granted} />
            </span>}
          </li>)}
        </ul>
      </div>)}
  </div>;
}

function PermissionStatus({ code, granted }: { code: string; granted: boolean }) {
  const Status = granted ? Check : Minus;
  return <>
    <Status className={granted ? "permission-granted" : "permission-absent"} size={14} aria-hidden="true" />
    <span>{permissionName(code)}</span>
    <span className="sr-only"> — {granted ? "Разрешено" : "Нет права"}</span>
  </>;
}
