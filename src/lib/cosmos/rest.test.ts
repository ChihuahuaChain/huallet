import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainInfo } from "../chains/types";
import { getNodeChainId, getProposal, restEndpoints, restGet, safeCw20Symbol } from "./rest";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe("restEndpoints", () => {
  it("drops a preferred endpoint that is no longer in the chain record", async () => {
    const before = { chainId: "x-1", rest: "https://old", restFallbacks: ["https://fallback"] } as ChainInfo;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.startsWith("https://old") ? new Response("", { status: 500 }) : json({}))));
    await restGet(before, "/p");
    expect(restEndpoints(before)).toEqual(["https://fallback", "https://old"]);
    expect(restEndpoints({ ...before, rest: "https://new", restFallbacks: [] })).toEqual(["https://new"]);
    expect(restEndpoints({ ...before, rest: "https://new", restFallbacks: ["https://fallback"] })).toEqual(["https://fallback", "https://new"]);
  });
});

describe("getNodeChainId", () => {
  it("reads the network and treats anything else as unknown", async () => {
    const chain = { chainId: "x-2", rest: "https://node" } as ChainInfo;
    vi.stubGlobal("fetch", vi.fn(async () => json({ default_node_info: { network: "y-1" } })));
    expect(await getNodeChainId(chain)).toBe("y-1");
    vi.stubGlobal("fetch", vi.fn(async () => json({ default_node_info: { network: { a: 1 } } })));
    expect(await getNodeChainId(chain)).toBe("");
  });
});

describe("proposals from remote data", () => {
  const chain = { chainId: "x-3", rest: "https://node" } as ChainInfo;
  const proposal = (fields: object) => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ proposal: { id: "7", status: "PROPOSAL_STATUS_PASSED", ...fields } })));
    return getProposal(chain, "7");
  };

  it("coerces non-string title and summary fields", async () => {
    const p = await proposal({ title: { a: 1 }, summary: ["x"], messages: [{ "@type": { a: 1 } }, { "@type": "/a.B" }] });
    expect(p.title).toBe("Proposal #7");
    expect(p.summary).toBe("");
    expect(p.messageTypes).toEqual(["/a.B"]);
  });

  it("coerces metadata fields", async () => {
    const p = await proposal({ title: "", metadata: JSON.stringify({ title: { a: 1 }, summary: 5, description: "text" }) });
    expect(p.title).toBe("Proposal #7");
    expect(p.summary).toBe("text");
  });

  it("coerces the older gov API's fields too", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url.includes("/gov/v1/") ? json({}, 404) : json({ proposal: { proposal_id: "7", status: "PROPOSAL_STATUS_PASSED", content: { title: { a: 1 }, description: ["x"] } } }),
    ));
    const p = await getProposal(chain, "7");
    expect(p.title).toBe("Proposal #7");
    expect(p.summary).toBe("");
  });

  it("keeps ordinary text", async () => {
    const p = await proposal({ title: "", metadata: JSON.stringify({ title: "Upgrade", summary: "Why" }) });
    expect(p.title).toBe("Upgrade");
    expect(p.summary).toBe("Why");
  });
});

describe("safeCw20Symbol", () => {
  const contract = "chihuahua1abcdefghijklmnop";

  it("keeps ordinary symbols", () => {
    for (const s of ["WOOF", "wATOM", "USDC.e", "A-B_1"]) expect(safeCw20Symbol(s, contract)).toBe(s);
  });

  it("replaces symbols that can read as part of an amount", () => {
    for (const s of ["000 HUAHUA", "000HUAHUA", "1", " HUAHUA", "HUA HUA", ",000", "$WOOF"]) expect(safeCw20Symbol(s, contract)).toBe("CW20-KLMNOP");
  });
});
