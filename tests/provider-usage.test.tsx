// @vitest-environment happy-dom

import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useProviderUsageMounts } from "../ui/ProviderUsage.js";

const footer = '[data-astra-provider-usage="footer"]';
const settings = '[data-astra-provider-usage="settings"]';
const roots = new Set<Root>();

function Overlay({ owner }: { owner: string }) {
  return useProviderUsageMounts().map(({ surface, element }) =>
    createPortal(<span>{owner}</span>, element, surface),
  );
}

async function mount(owner: string) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.add(root);
  await act(async () => root.render(<Overlay owner={owner} />));
  return root;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("mounts one summary per panel and hands it to the other build when its owner leaves", async () => {
  document.body.innerHTML = '<div data-provider-usage-header></div><div role="tabpanel"><p>Native</p></div>';
  const first = await mount("Astra");
  const second = await mount("Public");
  expect(document.querySelectorAll(footer)).toHaveLength(1);
  expect(document.querySelector(footer)?.textContent).toBe("Astra");
  expect(document.querySelector(footer)?.nextElementSibling?.textContent).toBe("Native");

  await act(async () => first.unmount());
  roots.delete(first);
  expect(document.querySelectorAll(footer)).toHaveLength(1);
  expect(document.querySelector(footer)?.textContent).toBe("Public");

  await act(async () => second.unmount());
  roots.delete(second);
  expect(document.querySelector(footer)).toBeNull();
});

it("yields to an older build that mounts without checking ownership", async () => {
  document.body.innerHTML = '<div data-provider-usage-header></div><div role="tabpanel"></div>';
  await mount("New");
  const panel = document.querySelector('[role="tabpanel"]')!;
  const older = document.createElement("div");
  older.dataset.astraProviderUsage = "footer";
  await act(async () => panel.prepend(older));
  expect(Array.from(panel.children)).toEqual([older]);
  await act(async () => older.remove());
  expect(panel.firstElementChild?.textContent).toBe("New");
});

it.each([true, false])("mounts when the header arrives after the panel (attribute only = %s)", async (attributeOnly) => {
  document.body.innerHTML = '<div role="tabpanel"><p>Native</p></div>';
  const panel = document.querySelector('[role="tabpanel"]')!;
  const header = document.createElement("div");
  if (attributeOnly) panel.before(header);
  await mount("Quota Share");
  expect(panel.firstElementChild?.textContent).toBe("Native");

  await act(async () => {
    header.setAttribute("data-provider-usage-header", "");
    if (!attributeOnly) panel.before(header);
  });
  expect(panel.firstElementChild).toBe(document.querySelector(footer));
  await act(async () => header.removeAttribute("data-provider-usage-header"));
  expect(document.querySelector(footer)).toBeNull();
});

it("moves to a replacement settings panel and removes its old anchor", async () => {
  document.body.innerHTML = '<section class="@container/usage-settings"></section>';
  await mount("Quota Share");
  const old = document.querySelector(settings)!;
  const replacement = document.createElement("section");
  replacement.className = "@container/usage-settings";
  await act(async () => old.parentElement!.replaceWith(replacement));
  expect(old.parentElement).toBeNull();
  expect(replacement.firstElementChild).toBe(document.querySelector(settings));
});
