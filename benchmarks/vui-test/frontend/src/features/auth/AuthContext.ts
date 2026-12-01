import { createContext, useContext } from "react";

import type { AuthSessionSnapshot } from "./sessionApi";

interface AuthContextValue {
  enabled: boolean;
  snapshot: AuthSessionSnapshot | null;
  searchHeaderActions: HTMLDivElement | null;
}

export const AuthContext = createContext<AuthContextValue>({ enabled: false, snapshot: null, searchHeaderActions: null });

export function useAuth() {
  return useContext(AuthContext);
}
