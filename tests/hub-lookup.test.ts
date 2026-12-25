import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { Ledger } from "../ledger.js";
import { Peer } from "../sync.js";

const { lookup, request } = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns", () => ({ resolve4: lookup }));
vi.mock("node:https", () => ({ request }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("resolves a transient DNS cache miss before pairing without downgrading TLS or resending a request", async () => {
  const db = new Database(":memory:");
  try {
    vi.stubEnv("HTTPS_PROXY", "");
    vi.stubEnv("https_proxy", "");
    const host = "quota.example.org";
    const url = "https://" + host;
    const fail = (code: string, hostname = host) => new Error("Network error", { cause: { code, hostname } });
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(fail("ENOTFOUND"));
    const write = vi.fn();
    const peer = new Peer(new Ledger(db), { read: async () => write.mock.calls.at(-1)?.[0] ?? "", write });
    const code = "a".repeat(43);
    const key = "b".repeat(43);
    for (const reason of [
      fail("ECONNRESET"),
      fail("ERR_TLS_CERT_ALTNAME_INVALID"),
      fail("ENOTFOUND", "proxy.example.org"),
    ]) {
      fetch.mockRejectedValueOnce(reason);
      await expect(peer.join(url, code)).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
    lookup.mockImplementation((name, done) => done(null, ["192.0.2.5"]));
    request.mockImplementation((endpoint, options, reply) => {
      expect(endpoint.href).toBe(url + "/v1/join");
      expect(options.rejectUnauthorized).toBe(true);
      const req = Object.assign(new EventEmitter(), {
        end(body: string) {
          expect(JSON.parse(body)).toEqual({ invite: code });
          options.lookup(host, { all: true }, (err: Error, addresses: unknown) => {
            expect(err).toBeNull();
            expect(addresses).toEqual([{ address: "192.0.2.5", family: 4 }]);
            const res = Readable.from([
              Buffer.from(JSON.stringify({ member: "test", device: "device", token: key })),
            ]);
            reply(Object.assign(res, { statusCode: 200 }));
          });
        },
      });
      return req;
    });
    await peer.join(url, code);
    expect(lookup).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith(key);
  } finally {
    db.close();
  }
});
