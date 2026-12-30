// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Dashboard } from "../types.js";
import { Settings } from "../ui/Settings.js";

const now = Date.UTC(2026, 11, 30);
const data: Dashboard = {
  now,
  error: null,
  paused: [],
  unassigned: 0,
  hub: {
    member: "owner",
    device: "mac",
    url: "https://example.org",
    lastSync: now,
    error: null,
    catalogV1: true,
    contacts: ["friend"],
    roster: [{ pool: "team", publisher: "owner", pendingFor: "friend", members: [] }],
  },
  windows: [
    {
      id: "a",
      subscription: "bb",
      host: "local",
      account: "sample",
      provider: "codex",
      label: "7d",
      start: now - 60000,
      end: now + 1000000,
      asOf: now,
      stale: false,
      policy: { pool: "team", personal: 50, device: 100, enabled: true, budget: null },
      total: 10,
      used: 10,
      personalUsed: 10,
      cap: 50,
      deviceShare: 100,
      allowance: 50,
      members: [],
      source: "automatic",
      tokens: 100,
      blocked: false,
      sessions: [],
      models: [],
      calibrating: false,
      shared: true,
    },
  ],
};

it.each(["valid", "timeout", "sleep"])(
  "expires subscription links without a new Hub snapshot (%s)",
  async (state) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const container = document.createElement("div");
    const root = createRoot(container);
    const button = (name: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent === name)!;
    const input = () => container.querySelector('[aria-label="Private subscription link"]');
    const offer = async () => ({ code: "Z".repeat(43), expiresAt: now + 1000 });
    try {
      await act(async () =>
        root.render(<Settings data={data} act={async () => {}} offer={offer} busy={false} />),
      );
      expect(container.textContent).toContain("Awaiting pairing");
      await act(async () => button("Replace link").click());
      expect(input()).not.toBeNull();
      if (state === "timeout") {
        await act(async () => {
          vi.advanceTimersByTime(1000);
        });
      } else {
        // A sleeping computer can resume before the timer runs.
        if (state === "sleep") vi.setSystemTime(now + 1000);
        await act(async () => button("Copy link").click());
      }
      if (state === "valid") {
        expect(write).toHaveBeenCalledWith("https://example.org/#subscription=" + "Z".repeat(43));
      } else {
        expect(input()).toBeNull();
        expect(write).not.toHaveBeenCalled();
        expect(container.textContent).toContain("Awaiting pairing");
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);
