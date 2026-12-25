import { describe, expect, it } from "vitest";
import { invitation, defaultPool, inviteLink, originOnly, parseInvite } from "../invite.js";
import { inviteMessage } from "../ui/Settings.js";

const code = "Ab_-".repeat(10) + "xyz";
const url = "https://hub.example.org";

describe("invite links", () => {
  it("round-trips through a chat message and a single-line input", () => {
    const pools = { codex: "codex", "claude-code": "team.claude" };
    const link = inviteLink(url, code, pools);
    expect(link).toBe(url + "/#invite=" + code + "&share=codex:codex,claude-code:team.claude");
    const expected = { url, invite: code, pools };
    expect(parseInvite(link)).toEqual(expected);
    const message = inviteMessage(link);
    expect(parseInvite(message)).toEqual(expected);
    // Browsers strip line breaks from text inputs.
    expect(parseInvite(message.replace(/\n/g, ""))).toEqual(expected);
    expect(parseInvite("<" + link + ">.")).toEqual(expected);
    expect(parseInvite(inviteLink(url, code))).toEqual({ url, invite: code, pools: {} });
  });
  it("redeems a bare code only with an explicit secure Hub address", () => {
    expect(invitation(" " + code, url)).toEqual({ url, invite: code, pools: {} });
    expect(invitation(code, "")).toBeNull();
    expect(invitation(code, "http://example.org")).toBeNull();
    expect(invitation(code, url + "/v1/join")).toBeNull();
    expect(invitation(inviteLink(url, code) + "&invite=" + code, url)).toBeNull();
  });
  it("keeps the code out of the part a browser sends to the server", () => {
    const link = new URL(inviteLink(url, code, { codex: "codex" }));
    expect(link.origin + link.pathname + link.search).not.toContain(code);
  });
  it("rejects anything but a complete HTTPS origin and code", () => {
    for (const text of [
      "",
      code,
      url,
      url + "/#invite=short",
      "http://hub.example.org/#invite=" + code,
      url + "/path#invite=" + code,
      url + "/?x=1#invite=" + code,
      "https://user:pass@hub.example.org/#invite=" + code,
    ])
      expect(parseInvite(text)).toBeNull();
    expect(() => originOnly(url + "/v1")).toThrow(/origin/);
  });
  it("drops malformed pools without losing the invite", () => {
    const link = url + "/#invite=" + code + "&share=codex:codex,__proto__:x,constructor:y,a:b:c,bad,x:%20";
    expect(parseInvite(link)?.pools).toEqual({ codex: "codex" });
    expect(inviteLink(url, code, { "a b": "x", ok: "y&z" })).not.toContain("share");
  });
  it("derives one shared pool per provider and remembers a known one", () => {
    expect(defaultPool("codex")).toBe("codex");
    expect(defaultPool("codex", { codex: "team" })).toBe("team");
    expect(defaultPool("acp / kimi")).toBe("acp-kimi");
    const known = { codex: "team", sub1: "mine" };
    expect(defaultPool("codex", known, "sub1")).toBe("mine");
    expect(defaultPool("codex", known, "sub2")).toBe("team");
    expect(defaultPool("constructor", {})).toBe("constructor");
  });
});
