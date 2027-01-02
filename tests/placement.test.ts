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

it("imports Astra's navigation and footer preferences once, keeping later Store changes", () => {
  const storage = browser({
    "astra-quota-share.placement": '{"surface":"provider-usage","navigation":true}',
    "astra-quota-share.footer.seen": "1",
    "astra-quota-share.footer.folded": "0",
    "astra-quota-share.provider-usage.footer.folded": "1",
  });
  const first = collectPluginAppRegistrations(app);
  expect(first.appOverlays).toHaveLength(0);
  expect(first.navPanels[0].experimental_hideFromNavigation ?? false).toBe(false);
  expect(storage.get("quota-share-peers.footer.seen")).toBe("1");
  expect(storage.has("quota-share-peers.footer.folded")).toBe(false);
  storage.set("quota-share-peers.placement", '{"navigation":false}');
  storage.set("quota-share-peers.footer.folded", "1");
  const slots = collectPluginAppRegistrations(app);
  expect(slots.navPanels[0].experimental_hideFromNavigation).toBe(true);
  expect(storage.get("quota-share-peers.footer.folded")).toBe("1");
  expect(slots.experimentalSidebarFooterItems[0].runtime.getSnapshot().command).toBeNull();
});

it("keeps existing Store defaults even when Astra has an explicit placement", () => {
  browser({
    "quota-share-peers.footer.seen": "1",
    "astra-quota-share.placement": '{"surface":"provider-usage","navigation":true}',
  });
  const slots = collectPluginAppRegistrations(app);
  expect(slots.navPanels[0].experimental_hideFromNavigation).toBe(true);
  expect(slots.experimentalSidebarFooterItems).toHaveLength(1);
});

it.each([
  [null, false],
  ["invalid", false],
  ['{"navigation":true}', true],
  ['{"surface":"standalone","navigation":true}', true],
  ['{"surface":"provider-usage","navigation":true}', true],
  ['{"surface":"invalid","navigation":false}', false],
  ['{"footer":true,"providerUsage":true,"navigation":true}', true],
  ['{"footer":false,"providerUsage":true,"navigation":true}', true],
  ['{"footer":false,"providerUsage":false}', false],
  ['{"footer":false,"navigation":false}', false],
  ['{"footer":false,"navigation":true}', true],
])("registers one Quota Share button, its badge and dashboard for %s", (saved, navigation) => {
  browser(saved === null ? {} : { "quota-share-peers.placement": saved });
  const slots = collectPluginAppRegistrations(app);
  expect(slots.experimentalSidebarFooterItems.map((item) => item.id)).toEqual(["quota-share-footer"]);
  expect(slots.appOverlays).toHaveLength(0);
  expect(slots.navPanels).toHaveLength(1);
  expect(slots.navPanels[0].experimental_hideFromNavigation ?? false).toBe(!navigation);
  expect(slots.navPanels[0].experimental_useBadge).toBeTypeOf("function");
  expect(slots.tabs).toHaveLength(0);
  expect(slots.threadContextSegments).toHaveLength(0);
  expect(slots.settingsSections).toHaveLength(1);
});

it.each([
  ["quota-share-peers", null, "open"],
  ["quota-share-peers", '{"footer":false,"navigation":false}', null],
  ["quota-share-peers", '{"surface":"provider-usage"}', null],
  ["quota-share-peers", '{"footer":false,"providerUsage":true}', null],
  ["astra-quota-share", '{"surface":"provider-usage"}', null],
  ["astra-quota-share", '{"footer":false,"navigation":true}', null],
])("opens the footer only on first use unless previously hidden (%s %s)", (prefix, saved, command) => {
  const storage = browser(saved === null ? {} : { [prefix + ".placement"]: saved });
  const footer = () => collectPluginAppRegistrations(app).experimentalSidebarFooterItems[0];
  expect(footer().runtime.getSnapshot().command?.kind ?? null).toBe(command);
  expect(storage.get("quota-share-peers.footer.seen")).toBe("1");
  expect(footer().runtime.getSnapshot().command?.kind).toBeUndefined();
});

it("keeps the footer available when browser storage is blocked", () => {
  vi.stubGlobal("localStorage", undefined);
  const slots = collectPluginAppRegistrations(app);
  expect(slots.experimentalSidebarFooterItems).toHaveLength(1);
  expect(slots.appOverlays).toHaveLength(0);
});
