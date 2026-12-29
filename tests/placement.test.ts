import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { afterEach, expect, it, vi } from "vitest";
import app from "../app.js";

afterEach(() => vi.unstubAllGlobals());

function browser(values: Record<string, string>) {
  const storage = new Map(Object.entries(values));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  return storage;
}

it("imports Astra placement and all three fold choices once, keeping later Store changes", () => {
  const storage = browser({
    "astra-quota-share.placement": '{"surface":"provider-usage","navigation":true}',
    "astra-quota-share.footer.seen": "1",
    "astra-quota-share.footer.folded": "0",
    "astra-quota-share.provider-usage.footer.folded": "1",
    "astra-quota-share.provider-usage.settings.folded": "0",
  });
  expect(collectPluginAppRegistrations(app).appOverlays).toHaveLength(1);
  for (const [key, value] of storage) {
    if (key.startsWith("astra-")) expect(storage.get(key.replace("astra-quota-share", "quota-share-peers"))).toBe(value);
  }
  storage.set("quota-share-peers.placement", '{"surface":"standalone","navigation":true}');
  const slots = collectPluginAppRegistrations(app);
  expect(slots.navPanels[0].experimental_hideFromNavigation ?? false).toBe(false);
  expect(slots.experimentalSidebarFooterItems[0].runtime.getSnapshot().command?.kind).toBeUndefined();
});

it("keeps existing Store defaults even when Astra has an explicit placement", () => {
  browser({ "quota-share-peers.footer.seen": "1", "astra-quota-share.placement": '{"surface":"provider-usage"}' });
  expect(collectPluginAppRegistrations(app).experimentalSidebarFooterItems).toHaveLength(1);
});

it("migrates legacy hidden Astra without opening the disclosure", () => {
  browser({ "astra-quota-share.placement": '{"footer":false,"navigation":false}' });
  const [footer] = collectPluginAppRegistrations(app).experimentalSidebarFooterItems;
  expect(footer.runtime.getSnapshot().command?.kind).toBeUndefined();
});

it.each([
  [null, true, false],
  ["invalid", true, false],
  ['{"surface":"standalone","navigation":true}', true, true],
  ['{"surface":"provider-usage","navigation":true}', false, false],
  ['{"surface":"invalid","navigation":false}', true, false],
  ['{"footer":true,"providerUsage":true,"navigation":true}', true, true],
  ['{"footer":false,"providerUsage":true,"navigation":true}', false, false],
  ['{"footer":false,"providerUsage":false}', true, false],
  ['{"footer":false,"navigation":false}', true, false],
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

it.each([
  [null, "open"],
  ['{"footer":false,"navigation":false}', null],
  ['{"footer":false,"navigation":true}', null],
])("opens the standalone footer on first use only when it was not explicitly hidden (%s)", (saved, command) => {
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key.endsWith(".placement") ? saved : null),
    setItem,
  });
  const [footer] = collectPluginAppRegistrations(app).experimentalSidebarFooterItems;
  expect(footer.runtime.getSnapshot().command?.kind ?? null).toBe(command);
  expect(setItem).toHaveBeenCalledWith(expect.stringMatching(/\.footer\.seen$/), "1");
});
