import { createContext, useContext } from "react";
import { resolveTimezone } from "./timezone";

export const TimezoneContext = createContext(resolveTimezone().zone);
export function useTimezone() { return useContext(TimezoneContext); }
