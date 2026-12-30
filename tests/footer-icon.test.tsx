import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import app from "../app.js";

// Simulate a populated nav snapshot, including the older blocked property.
const levels = vi.hoisted(() => [{ value: 32, cap: 40, blocked: false }]);
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useSyncExternalStore: () => levels,
}));

it.each([false, true])("inherits the host color for the track, level and cap even when blocked=%s", (blocked) => {
  levels[0].blocked = blocked;
  const slots = collectPluginAppRegistrations(app);
  const { component: Icon, name } = slots.icons[0];
  expect(slots.experimentalSidebarFooterItems[0].icon).toBe(name);
  for (const color of ["#343434", "#141414", "#cccccc", "#eeeeee"]) {
    const html = renderToStaticMarkup(<button style={{ color }}><Icon className="host-icon" /></button>);
    const svg = html.slice(html.indexOf("<svg"), html.indexOf("</svg>"));
    expect(svg).toContain('class="host-icon"');
    expect(svg).not.toMatch(/style=|destructive|light-dark|foreground|#[0-9a-f]/i);
    expect(svg.match(/fill="currentColor"/g)).toHaveLength(5);
    expect(svg.match(/stroke="currentColor"/g)).toHaveLength(3);
    expect(svg).not.toMatch(/(?:stroke|fill)="(?!currentColor")/);
  }
});
