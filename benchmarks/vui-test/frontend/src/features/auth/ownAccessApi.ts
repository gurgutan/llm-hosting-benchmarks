import { authFetch } from "./sessionApi";
import type { operations } from "../../shared/api/schema";

export type OwnAccessSnapshot = operations["ownAccess"]["responses"][200]["content"]["application/json"];

export async function loadOwnAccess(signal: AbortSignal): Promise<OwnAccessSnapshot> {
  const response = await authFetch("/api/v1/auth/access", { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Не удалось загрузить права. Повторите попытку.");
  return await response.json() as OwnAccessSnapshot;
}
