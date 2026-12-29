import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { afterEach, expect, it, vi } from "vitest";
import app from "../app.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [null, true, false],
  ["invalid", true, false],
  ['{"surface":"standalone","navigation":true}', true, true],
  ['{"surface":"provider-usage","navigation":true}', false, false],
  ['{"surface":"invalid","navigation":false}', true, false],
  ['{"footer":true,"providerUsage":true,"navigation":true}', true, true],
  ['{"footer":false,"providerUsage":true,"navigation":true}', false, false],
  ['{"footer":false,"providerUsage":false}', true, false],
  ['{"footer":false,"navigation":true}', true, true],
])("registers one usage surface for %s and keeps the dashboard route", (saved, standalone, navigation) => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key.endsWith(".placement") ? saved : null),
    setItem: vi.fn(),
  });

  const slots = collectPluginAppRegistrations(app);
  expect(slots.experimentalSidebarFooterItems).toHaveLength(standalone ? 1 : 0);
  expect(slots.appOverlays.map(({ id }) => id)).toEqual(standalone ? [] : ["provider-usage"]);
  expect(slots.navPanels).toHaveLength(1);
  expect(slots.navPanels[0].experimental_hideFromNavigation ?? false).toBe(!navigation);
  expect(slots.tabs).toHaveLength(0);
  expect(slots.threadContextSegments).toHaveLength(0);
  expect(slots.settingsSections).toHaveLength(1);
});
