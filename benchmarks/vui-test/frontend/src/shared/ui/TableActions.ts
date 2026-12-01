import { createContext, type RefObject } from "react";

export interface TableActions {
  readonly equalizeWidths: () => void;
}

/** Connect a widget menu to its currently mounted table. */
export const TableActionsContext = createContext<RefObject<TableActions | null> | null>(null);
