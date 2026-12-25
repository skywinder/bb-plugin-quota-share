// Pure helpers shared by the BB server and its UI. Nothing here does I/O.
export const code = /^[A-Za-z0-9_-]{43}$/;
const poolId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const reserved = new Set(["constructor", "prototype", "__proto__"]);

export type InviteLink = { url: string; invite: string; pools: Record<string, string> };

export function originOnly(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.search || u.hash || u.username || u.password || u.pathname !== "/")
    throw Error("Enter the Hub HTTPS origin without a path or query.");
  return u.origin;
}

// The one-time code lives in the fragment. Browsers never send it to a server,
// so a click cannot leave it in an access log or a Referer header.
export function inviteLink(url: string, invite: string, pools: Record<string, string> = {}) {
  const share = Object.entries(pools)
    .filter(([provider, pool]) => poolId.test(provider) && poolId.test(pool))
    .map((pair) => pair.join(":"));
  return originOnly(url) + "/#invite=" + invite + (share.length ? "&share=" + share.join(",") : "");
}

// Accept a bare link or the whole message it arrived in. A text input strips
// line breaks, so another URL may end up glued to the front of this one.
export function parseInvite(text: string): InviteLink | null {
  const start = text.lastIndexOf("https://", text.indexOf("#invite="));
  const link = text
    .slice(Math.max(0, start))
    .match(/^https:\/\/[^\s<>"']+#[^\s<>"']+/)?.[0]
    .replace(/[.,;:!?)\]]+$/, "");
  if (!link) return null;
  try {
    const at = link.indexOf("#");
    const params = new URLSearchParams(link.slice(at + 1));
    const invite = params.get("invite") ?? "";
    if (params.getAll("invite").length !== 1 || !code.test(invite)) return null;
    const pools: Record<string, string> = {};
    for (const pair of (params.get("share") ?? "").split(",").slice(0, 32)) {
      const [provider, pool, ...rest] = pair.split(":");
      if (!rest.length && poolId.test(provider) && !reserved.has(provider) && poolId.test(pool ?? ""))
        pools[provider] = pool;
    }
    return { url: originOnly(link.slice(0, at)), invite, pools };
  } catch {
    return null;
  }
}

// Two people sharing a provider get the same pool without typing an ID. A pool
// this subscription already used wins over the one named in the invitation.
export function defaultPool(provider: string, known: Record<string, string> = {}, subscription = "") {
  for (const key of [subscription, provider]) if (Object.hasOwn(known, key)) return known[key];
  const id = provider
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 64);
  return id || "shared";
}

export function invitation(text: string, address: string): InviteLink | null {
  if (!code.test(text.trim())) return parseInvite(text);
  try {
    return { url: originOnly(address.trim()), invite: text.trim(), pools: {} };
  } catch {
    return null;
  }
}
