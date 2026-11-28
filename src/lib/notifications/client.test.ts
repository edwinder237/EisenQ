import { afterEach, describe, expect, it, vi } from "vitest";
import { getNotificationsMode } from "~/lib/notifications/client";

// Which notifications the dashboard uses. ?notifications=mock|off|live, and
// the mock mode, are for `pnpm dev` only: in a deployed app nobody can switch
// the bell to made-up data, or off, from the address bar.

function at(search: string, nodeEnv: string, buildMode?: string) {
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_NOTIFICATIONS_MODE", buildMode ?? "");
  vi.stubGlobal("window", { location: { search } });
  vi.stubGlobal("localStorage", { removeItem: () => undefined });
  return getNotificationsMode();
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getNotificationsMode", () => {
  it("is live by default", () => {
    expect(at("", "production")).toBe("live");
  });

  it("ignores ?notifications= outside development", () => {
    for (const env of ["production", "test"]) {
      expect(at("?notifications=mock", env)).toBe("live");
      expect(at("?notifications=off", env)).toBe("live");
    }
  });

  it("honours ?notifications= on the dev server", () => {
    expect(at("?notifications=mock", "development")).toBe("mock");
    expect(at("?notifications=off", "development")).toBe("off");
  });

  it("keeps the build-wide switch to turn notifications off, but never to mock them in production", () => {
    expect(at("", "production", "off")).toBe("off");
    expect(at("", "production", "mock")).toBe("live");
    expect(at("", "development", "mock")).toBe("mock");
  });
});
