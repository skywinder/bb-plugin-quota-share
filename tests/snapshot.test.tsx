// @vitest-environment happy-dom

import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import app from "../app.js";
import type { Dashboard } from "../types.js";

const rpc = vi.hoisted(() => ({ call: vi.fn(), onChange: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", async (load) => ({
  ...(await load<typeof import("@get-bb/plugin-sdk/app")>()),
  useBbNavigate: () => ({}),
  useRealtime: (_: string, handler: (event: unknown) => void) => {
    rpc.onChange = vi.fn(handler);
  },
  useRpc: () => rpc,
}));

it.each([false, true])("reads a fresh dashboard after an action (failure %s)", async (fail) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const data: Dashboard = {
    now: Date.now(),
    error: null,
    hub: null,
    paused: [],
    unassigned: 0,
    windows: [],
  };
  rpc.call.mockReset().mockResolvedValueOnce(data);
  if (fail) rpc.call.mockRejectedValueOnce(Error("Action failed"));
  else rpc.call.mockResolvedValueOnce(null);
  rpc.call.mockResolvedValueOnce({ ...data, revision: 2, unassigned: 100 });
  try {
    const Panel = collectPluginAppRegistrations(app).navPanels[0].component;
    await act(async () => root.render(<Panel subPath="" />));
    expect(container.textContent).not.toContain("Unassigned activity");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click());
    expect(rpc.call.mock.calls).toEqual([["dashboard"], ["action", { type: "refresh" }], ["dashboard"]]);
    expect(container.textContent).toContain("Unassigned activity");
    expect(!!container.querySelector('[role="alert"]')).toBe(fail);
    await act(async () => {
      rpc.onChange({ revision: 2 });
    });
    expect(rpc.call).toHaveBeenCalledTimes(3);
    rpc.call.mockResolvedValueOnce({ ...data, revision: 3 });
    await act(async () => {
      rpc.onChange({ revision: 3 });
    });
    expect(rpc.call).toHaveBeenCalledTimes(4);
    expect(container.textContent).not.toContain("Unassigned activity");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
