import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTENT_SOURCE, PAGE_SOURCE } from "../shared/protocol";

type Provider = NonNullable<Window["huallet"]>;

/** Loads the provider into a stand-in page; every request is recorded and answered with an empty signature. */
async function load() {
  const requests: Array<{ method: string; params: unknown[] }> = [];
  const listeners: Array<(e: unknown) => void> = [];
  const page = {
    location: { origin: "https://dapp.example" },
    addEventListener: (_type: string, listener: (e: unknown) => void) => listeners.push(listener),
    dispatchEvent: () => true,
    postMessage(data: { source: string; id: string; method: string; params: unknown[] }) {
      if (data.source !== PAGE_SOURCE) return;
      requests.push({ method: data.method, params: data.params });
      const signed = { bodyBytes: "", authInfoBytes: "", chainId: "chihuahua-1", accountNumber: "0" };
      const result = data.method === "getKey" ? { pubKey: "", address: "", isNanoLedger: false } : { signed, signature: {} };
      for (const l of listeners) l({ source: page, origin: page.location.origin, data: { source: CONTENT_SOURCE, id: data.id, ok: true, result } });
    },
  };
  vi.stubGlobal("window", page);
  vi.resetModules();
  await import("./inpage");
  return { provider: (page as unknown as { huallet: Provider }).huallet, options: () => requests.filter((r) => r.method.startsWith("sign")).map((r) => r.params[3]) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sign options", () => {
  it("reach the wallet from a call, a signer or the page's defaults", async () => {
    const { provider, options } = await load();
    await provider.signAmino("chihuahua-1", "a", {});
    await provider.signAmino("chihuahua-1", "a", {}, { preferNoSetFee: true });
    await provider.signDirect("chihuahua-1", "a", {}, { preferNoSetFee: true });
    await (await provider.getOfflineSignerAuto("chihuahua-1", { preferNoSetFee: true })).signAmino("a", {});
    expect(options()).toEqual([false, true, true, true].map((preferNoSetFee) => ({ preferNoSetFee })));
  });

  it("of a call win over the page's defaults", async () => {
    const { provider, options } = await load();
    provider.defaultOptions = { sign: { preferNoSetFee: true } };
    await provider.signAmino("chihuahua-1", "a", {});
    await provider.getOfflineSigner("chihuahua-1").signAmino("a", {});
    await provider.signAmino("chihuahua-1", "a", {}, { preferNoSetFee: undefined });
    await provider.signAmino("chihuahua-1", "a", {}, { preferNoSetFee: false });
    expect(options()).toEqual([true, true, true, false].map((preferNoSetFee) => ({ preferNoSetFee })));
  });
});
