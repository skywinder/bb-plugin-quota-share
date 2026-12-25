import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { afterEach, expect, it, vi } from "vitest";
import app from "../app.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [null, true, false],
  ["invalid", true, false],
  ['{"footer":true,"navigation":true}', true, true],
  ['{"footer":false,"navigation":true}', false, true],
  ['{"footer":false,"navigation":false}', false, false],
])("registers the selected placement (%s) without a thread tab", (saved, footer, navigation) => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key.endsWith(".placement") ? saved : null),
    setItem: vi.fn(),
  });

  const slots = collectPluginAppRegistrations(app);
  expect(slots.experimentalSidebarFooterItems).toHaveLength(footer ? 1 : 0);
  expect(slots.navPanels).toHaveLength(1);
  expect(slots.navPanels[0].experimental_hideFromNavigation ?? false).toBe(!navigation);
  expect(slots.tabs).toHaveLength(0);
  expect(slots.threadContextSegments).toHaveLength(0);
  expect(slots.settingsSections).toHaveLength(1);
});
