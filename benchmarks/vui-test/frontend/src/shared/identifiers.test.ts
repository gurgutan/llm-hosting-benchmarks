import { afterEach, describe, expect, it, vi } from "vitest";

import { createIdentifier } from "./identifiers";

describe("createIdentifier", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses getRandomValues when randomUUID is unavailable", () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(0) });

    expect(createIdentifier()).toBe("00000000-0000-4000-8000-000000000000");
  });
});
