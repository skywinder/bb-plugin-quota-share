// @vitest-environment happy-dom

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Styles } from "../ui/Styles.js";

// A translucent BB card must not supply the paint for controls drawn
// on a solid fill. Test the rendered rules, including the switch override.
it("uses the control foreground for the checkmark and switch thumb", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<Styles />);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(host.querySelector("style")!.textContent!);
  const rules = Array.from(sheet.cssRules).filter((r): r is CSSStyleRule => r instanceof CSSStyleRule);
  const style = (selector: string) => rules.find(r => r.selectorText === selector)!.style;

  expect(style(".aqs input[type=checkbox]:checked::after").borderColor).toBe("currentcolor");
  expect(style(".aqs .qs-toggles input[role=switch]::after").background).toBe("currentcolor");
  expect(style(".aqs input[type=checkbox]:checked").color).not.toContain("--panel");
  expect(style(".aqs button.primary").color).not.toContain("--panel");
});
