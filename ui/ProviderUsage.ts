import { useEffect, useState } from "react";

// BB 0.52's bundled Provider Usage marks its footer header and names its
// settings container. Keep the selectors here so another plugin panel cannot
// accidentally receive the summary when BB changes either layout.
const panels = {
  footer: '[data-provider-usage-header] + [role="tabpanel"]',
  settings: 'section[class~="@container/usage-settings"]',
} as const;
const panelSelector = Object.values(panels).join(",");
const arrivalSelector = panelSelector + ",[data-provider-usage-header]";
type Surface = keyof typeof panels;
export type ProviderUsageMount = { surface: Surface; element: HTMLDivElement };

export function useProviderUsageMounts() {
  const [mounts, setMounts] = useState<ProviderUsageMount[]>([]);

  useEffect(() => {
    const active = new Map<Surface, ProviderUsageMount>();
    const sync = () => {
      let changed = false;
      for (const surface of Object.keys(panels) as Surface[]) {
        const panel = document.querySelector(panels[surface]);
        const current = active.get(surface);
        // Astra and the public build share this marker. An older build may
        // already have mounted here, or may mount after we do.
        const occupied =
          panel &&
          Array.from(panel.children).some(
            (child) => child !== current?.element && child.hasAttribute("data-astra-provider-usage"),
          );
        if (current && panel && !occupied && current.element.parentElement === panel) {
          if (panel.firstElementChild !== current.element) panel.prepend(current.element);
          continue;
        }
        if (current) {
          current.element.remove();
          active.delete(surface);
          changed = true;
        }
        if (panel && !occupied) {
          const element = document.createElement("div");
          element.dataset.astraProviderUsage = surface;
          panel.prepend(element);
          active.set(surface, { surface, element });
          changed = true;
        }
      }
      if (changed) setMounts([...active.values()]);
    };

    const observer = new MutationObserver((records) => {
      // Ignore updates inside the portal and elsewhere in the app shell.
      const relevant = records.some(
        ({ target, addedNodes }) =>
          (target instanceof Element && target.matches(arrivalSelector)) ||
          Array.from(addedNodes).some(
            (node) =>
              node instanceof Element && (node.matches(arrivalSelector) || node.querySelector(arrivalSelector)),
          ),
      );
      const lostPanel = [...active.values()].some(
        ({ element, surface }) => !element.isConnected || !element.parentElement?.matches(panels[surface]),
      );
      if (relevant || lostPanel) sync();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-provider-usage-header", "role", "class"],
    });
    sync();
    return () => {
      observer.disconnect();
      for (const { element } of active.values()) element.remove();
      active.clear();
    };
  }, []);

  return mounts;
}
