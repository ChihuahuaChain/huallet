import { toBech32 } from "@cosmjs/encoding";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_CHAINS } from "./chains/builtin";
import { wasmSmartQuery } from "./cosmos/rest";
import { resolveAlias } from "./dogtags";

vi.mock("./cosmos/rest", () => ({ wasmSmartQuery: vi.fn() }));

const chain = BUILTIN_CHAINS.find((c) => c.chainId === "chihuahua-1")!;
const bytes = new Uint8Array(20).fill(7);

describe("resolveAlias", () => {
  beforeEach(() => vi.mocked(wasmSmartQuery).mockReset());

  it("returns an address of the chain", async () => {
    const address = toBech32("chihuahua", bytes);
    vi.mocked(wasmSmartQuery).mockResolvedValue({ address });
    expect(await resolveAlias(chain, "good-tag")).toBe(address);
  });

  it("rejects an address with another prefix or a malformed one", async () => {
    vi.mocked(wasmSmartQuery).mockResolvedValue({ address: toBech32("cosmos", bytes) });
    expect(await resolveAlias(chain, "other-prefix")).toBeNull();
    vi.mocked(wasmSmartQuery).mockResolvedValue({ address: "chihuahua1notbech32" });
    expect(await resolveAlias(chain, "malformed")).toBeNull();
    vi.mocked(wasmSmartQuery).mockResolvedValue({ address: { a: 1 } });
    expect(await resolveAlias(chain, "not-text")).toBeNull();
  });
});
