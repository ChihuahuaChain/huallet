import { describe, expect, it } from "vitest";
import { memoryKV } from "@/lib/kv";
import { b64encode, type Approval } from "../shared/protocol";
import { createWalletCore } from "./core";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const CHAIN = "chihuahua-1";
const ORIGIN = "https://dapp.example";

async function setup() {
  const approvals: Approval[] = [];
  const core = createWalletCore({
    local: memoryKV(),
    session: memoryKV(),
    readAppState: async () => undefined,
    writeAppState: async () => {},
    async openApproval(id) {
      const approval = (await core.handleUi({ type: "getApproval", id })) as Approval;
      approvals.push(approval);
      await core.handleUi({ type: "resolveApproval", id, approved: true });
      return undefined;
    },
    closeApproval() {},
    broadcastKeystoreChange() {},
  });
  await core.handleUi({ type: "create", password: "password-123", key: { name: "Test", type: "mnemonic", secret: ABANDON } });
  await core.handleProvider(ORIGIN, "enable", [CHAIN]);
  const { bech32Address: signer } = (await core.handleProvider(ORIGIN, "getKey", [CHAIN])) as { bech32Address: string };
  approvals.length = 0;
  const signArbitrary = (data: unknown) => core.handleProvider(ORIGIN, "signArbitrary", [CHAIN, signer, data]) as Promise<{ signature: string }>;
  return { approvals, signArbitrary };
}

describe("signArbitrary", () => {
  const hidden = new TextEncoder().encode("hidden message");

  it("rejects a request with both fields before any approval opens", async () => {
    const { approvals, signArbitrary } = await setup();
    await expect(signArbitrary({ text: "shown message", b64: b64encode(hidden) })).rejects.toThrow("exactly one");
    await expect(signArbitrary({ text: "", b64: b64encode(hidden) })).rejects.toThrow("exactly one");
    expect(approvals).toHaveLength(0);
  });

  it("rejects a request with neither field or a non-string field", async () => {
    const { approvals, signArbitrary } = await setup();
    await expect(signArbitrary({})).rejects.toThrow("exactly one");
    await expect(signArbitrary(null)).rejects.toThrow("exactly one");
    await expect(signArbitrary({ b64: 7 })).rejects.toThrow("exactly one");
    expect(approvals).toHaveLength(0);
  });

  it("shows the text that is signed, and the hex of the bytes that are signed", async () => {
    const { approvals, signArbitrary } = await setup();
    const fromText = await signArbitrary({ text: "hidden message" });
    const fromBytes = await signArbitrary({ b64: b64encode(hidden) });
    expect(approvals.map((a) => a.type === "sign" && a.data)).toEqual(["hidden message", `0x${Buffer.from(hidden).toString("hex")}`]);
    expect(fromBytes.signature).toBe(fromText.signature);
  });
});
