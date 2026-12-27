import { Secp256k1Wallet, type AminoSignResponse, type Coin, type StdSignature, type StdSignDoc } from "@cosmjs/amino";
import { Bip39, EnglishMnemonic, Secp256k1, Secp256k1Signature, sha256, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";
import { fromBase64, toHex } from "@cosmjs/encoding";
import { makeSignBytes } from "@cosmjs/proto-signing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthInfo, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { validateChainInfo } from "@/lib/chains/validate";
import { verifyAminoSignature } from "@/lib/crypto/aminoVerify";
import { ethAminoDigest } from "@/lib/crypto/ethAmino";
import { memoryKV } from "@/lib/kv";
import { b64decode, b64encode, type Approval, type SerializedSignDoc } from "../shared/protocol";
import { createWalletCore, type Platform } from "./core";

const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const CHAIN = "chihuahua-1";
const ORIGIN = "https://dapp.example";

async function setup(appState: Partial<Pick<Platform, "readAppState" | "writeAppState">> = {}) {
  const approvals: Approval[] = [];
  const device: { ledger?: Secp256k1Wallet } = {};
  const core = createWalletCore({
    local: memoryKV(),
    session: memoryKV(),
    readAppState: async () => undefined,
    writeAppState: async () => {},
    ...appState,
    async openApproval(id) {
      const approval = (await core.handleUi({ type: "getApproval", id })) as Approval;
      approvals.push(approval);
      const result = approval.type === "sign" && approval.signDoc ? await device.ledger?.signAmino(approval.signer, approval.signDoc) : undefined;
      await core.handleUi({ type: "resolveApproval", id, approved: true, result });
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
  return { approvals, signArbitrary, core, signer, device };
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

describe("provider boundaries", () => {
  const CUSTOM = { chainId: "private-1", chainName: "Private", rpc: "https://rpc.private.example", rest: "https://rest.private.example", bip44: { coinType: 118 }, bech32Config: { bech32PrefixAccAddr: "priv" }, currencies: [{ coinDenom: "P", coinMinimalDenom: "up", coinDecimals: 6 }], feeCurrencies: [{ coinDenom: "P", coinMinimalDenom: "up", coinDecimals: 6 }] };

  function makeCore(opts: { approve?: boolean; hold?: boolean; single?: boolean; appState?: string } = {}) {
    const opened: string[] = [];
    let state = opts.appState;
    const local = memoryKV();
    const core = createWalletCore({
      local,
      session: memoryKV(),
      readAppState: async () => state,
      writeAppState: async (_n, v) => {
        state = v;
      },
      singleApprovalScreen: opts.single,
      async openApproval(id) {
        opened.push(id);
        if (!opts.hold) await core.handleUi({ type: "resolveApproval", id, approved: opts.approve ?? true });
        return id;
      },
      closeApproval() {},
      broadcastKeystoreChange() {},
    });
    return { core, opened, local };
  }
  const realSetTimeout = setTimeout;
  const flush = () => new Promise((r) => realSetTimeout(r, 0));
  /** After this, only advancing the fake clock ends a cooldown. */
  const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  afterEach(() => {
    vi.useRealTimers();
  });
  const createWallet = (core: ReturnType<typeof createWalletCore>) =>
    core.handleUi({ type: "create", password: "password-123", key: { name: "Test", type: "mnemonic", secret: ABANDON } });

  it("disable() arriving as [null] removes the grant", async () => {
    const { core } = makeCore();
    await createWallet(core);
    await core.handleProvider(ORIGIN, "enable", [CHAIN]);
    await core.handleProvider(ORIGIN, "disable", [null]);
    expect(await core.handleUi({ type: "listPermissions" })).toEqual({});
  });

  it("an ungranted page's disable writes nothing, and concurrent calls can't undo a revoke", async () => {
    const { core } = makeCore();
    await createWallet(core);
    await core.handleProvider(ORIGIN, "enable", [CHAIN]);
    const racing = Array.from({ length: 20 }, () => core.handleProvider(ORIGIN, "disable", [["none"]]));
    await core.handleUi({ type: "revokePermission", origin: ORIGIN });
    await Promise.all(racing);
    await core.handleProvider("https://other.example", "disable", [["none"]]);
    expect(await core.handleUi({ type: "listPermissions" })).toEqual({});
  });

  it("an empty enable behaves the same in every wallet state", async () => {
    const { core, opened } = makeCore({ hold: true });
    await expect(core.handleProvider(ORIGIN, "enable", [[]])).rejects.toThrow("No chain ids");
    await createWallet(core);
    await expect(core.handleProvider(ORIGIN, "enable", [[]])).rejects.toThrow("No chain ids");
    await core.handleUi({ type: "lock" });
    await expect(core.handleProvider(ORIGIN, "enable", [[]])).rejects.toThrow("No chain ids");
    expect(await core.handleProvider(ORIGIN, "getKeysSettled", [[]])).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("keeps custom chains from pages without a grant", async () => {
    const appState = JSON.stringify({ state: { customChains: [CUSTOM] }, version: 1 });
    const { core } = makeCore({ appState });
    await createWallet(core);
    const list = async (o: string) => ((await core.handleProvider(o, "getChainInfosWithoutEndpoints", [])) as { chainId: string }[]).map((c) => c.chainId);
    expect(await list(ORIGIN)).not.toContain("private-1");
    await core.handleProvider(ORIGIN, "enable", ["private-1"]);
    expect(await list(ORIGIN)).toContain("private-1");
    await expect(core.handleProvider("https://other.example", "enable", [["private-1", "absent-1"]])).rejects.toThrow("Unknown chain id");
    await expect(core.handleProvider("https://other.example", "enable", [["absent-1", "absent-2"]])).rejects.toThrow("Unknown chain id");
  });

  it("compares a private key with a post-quantum account at the coin type of a custom chain", async () => {
    // The key of the phrase at m/44'/330'/0'/0/0.
    const seed = await Bip39.mnemonicToSeed(new EnglishMnemonic(ABANDON));
    const { privkey } = Slip10.derivePath(Slip10Curve.Secp256k1, seed, stringToPath("m/44'/330'/0'/0/0"));
    const { core } = makeCore({ appState: JSON.stringify({ state: { customChains: [{ ...CUSTOM, bip44: { coinType: 330 } }] }, version: 1 }) });
    await core.handleUi({ type: "create", password: "password-123", key: { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" } });
    await expect(core.handleUi({ type: "addKey", key: { name: "Raw", type: "privateKey", secret: toHex(privkey) } })).rejects.toThrow(/post-quantum account "PQ"/);
  });

  it("offers post-quantum accounts only on chains where they get an address", async () => {
    const params = { sig_verify_cost_mldsa65: "750" };
    const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ params })));
    const { core } = makeCore();
    const cosmos = validateChainInfo(CUSTOM);
    const evm = { ...cosmos, chainId: "evm-1", bip44: { coinType: 60 }, features: ["eth-key-sign", "eth-address-gen"] };
    expect(await core.handleUi({ type: "mlDsa65Chains", chains: [cosmos, evm] })).toEqual(["private-1"]);
    const { id } = (await core.handleUi({ type: "create", password: "password-123", key: { name: "PQ", type: "mnemonic", secret: ABANDON, algo: "ml_dsa_65" } })) as { id: string };
    await expect(core.handleUi({ type: "getAccount", keyId: id, chain: cosmos })).resolves.toMatchObject({ algo: "ml_dsa_65" });
    await expect(core.handleUi({ type: "getAccount", keyId: id, chain: evm })).rejects.toThrow("does not accept post-quantum accounts");
    fetched.mockRestore();
  });

  it("a suggested chain can't claim a registry name or replace a stored chain", async () => {
    let saved: { registryName?: string }[] = [];
    const { core: c2, opened } = makeCore();
    await createWallet(c2);
    await c2.handleProvider(ORIGIN, "experimentalSuggestChain", [{ ...CUSTOM, registryName: "osmosis" }]);
    expect(opened).toHaveLength(1);
    saved = ((await c2.handleProvider(ORIGIN, "enable", ["private-1"]), await c2.handleProvider(ORIGIN, "getChainInfosWithoutEndpoints", [])) as typeof saved).filter((c) => (c as { chainId?: string }).chainId === "private-1");
    expect(saved[0].registryName).toBeUndefined();
    const before = opened.length;
    await c2.handleProvider(ORIGIN, "experimentalSuggestChain", [{ ...CUSTOM, rest: "https://evil.example" }]);
    expect(opened).toHaveLength(before);
    await c2.handleProvider("https://other.example", "experimentalSuggestChain", [{ ...CUSTOM, rest: "https://evil.example" }]);
    expect(opened).toHaveLength(before + 1);
    await c2.handleProvider(ORIGIN, "disable", []);
  });

  it("shares one window between identical requests and limits what an origin can queue", async () => {
    const { core, opened } = makeCore({ hold: true });
    await createWallet(core);
    fakeClock();
    const calls = Array.from({ length: 25 }, () => core.handleProvider(ORIGIN, "enable", [CHAIN]).catch((e: Error) => e.message));
    await flush();
    expect(opened).toHaveLength(1);
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: false });
    expect(new Set(await Promise.all(calls))).toEqual(new Set(["Request rejected"]));
    void core.handleProvider(ORIGIN, "enable", [CHAIN]).catch(() => {});
    await flush();
    expect(opened).toHaveLength(1);
    void core.handleProvider("https://other.example", "enable", [CHAIN]).catch(() => {});
    await flush();
    expect(opened).toHaveLength(2);
  });

  it("with one shared screen, a newer request waits for the one under review", async () => {
    const { core, opened } = makeCore({ hold: true, single: true });
    await createWallet(core);
    const first = core.handleProvider(ORIGIN, "enable", [CHAIN]).catch(() => {});
    const second = core.handleProvider("https://other.example", "enable", [CHAIN]).catch(() => {});
    await flush();
    expect(opened).toHaveLength(1);
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: true });
    await first;
    await flush();
    expect(opened).toHaveLength(2);
    await core.handleUi({ type: "resolveApproval", id: opened[1], approved: true });
    await second;
  });

  it("locks an expired session on the next page request, even if the periodic check never ran", async () => {
    const { core } = makeCore();
    await createWallet(core);
    await core.handleProvider(ORIGIN, "enable", [CHAIN]);
    const now = Date.now;
    Date.now = () => now() + 16 * 60_000;
    try {
      await core.handleProvider(ORIGIN, "getChainInfosWithoutEndpoints", []);
      expect(((await core.handleUi({ type: "status" })) as { unlocked: boolean }).unlocked).toBe(false);
    } finally {
      Date.now = now;
    }
  });

  it("only connected sites may receive keystore events", async () => {
    const { core } = makeCore();
    await createWallet(core);
    expect(await core.mayReceiveKeystoreEvents(ORIGIN)).toBe(false);
    await core.handleProvider(ORIGIN, "enable", [CHAIN]);
    expect(await core.mayReceiveKeystoreEvents(ORIGIN)).toBe(true);
    await core.handleUi({ type: "reset", password: "password-123" });
    expect(await core.mayReceiveKeystoreEvents(ORIGIN)).toBe(true);
    expect(await core.mayReceiveKeystoreEvents("https://other.example")).toBe(false);
  });

  it("refuses a sign document with a repeated embedded field before any approval opens", async () => {
    const { core, opened } = makeCore();
    await createWallet(core);
    await core.handleProvider(ORIGIN, "enable", [CHAIN]);
    const { bech32Address: signer } = (await core.handleProvider(ORIGIN, "getKey", [CHAIN])) as { bech32Address: string };
    const before = opened.length;
    const fee = (d: string, a: string) => [0x12, 2 + d.length + 2 + a.length + 2, 0x0a, 2 + d.length + 2 + a.length, 0x0a, d.length, ...new TextEncoder().encode(d), 0x12, a.length, ...new TextEncoder().encode(a)];
    const doc = { bodyBytes: b64encode(new Uint8Array()), authInfoBytes: b64encode(new Uint8Array([...fee("aaaa", "999"), ...fee("uhuahua", "5")])), chainId: CHAIN, accountNumber: "1" };
    await expect(core.handleProvider(ORIGIN, "signDirect", [CHAIN, signer, doc])).rejects.toThrow("faithfully");
    expect(opened).toHaveLength(before);
  });

  it("waits the same for known and unknown chains while prompts are limited", async () => {
    const appState = JSON.stringify({ state: { customChains: [CUSTOM] }, version: 1 });
    const { core, opened } = makeCore({ hold: true, appState });
    await createWallet(core);
    fakeClock();
    const first = core.handleProvider(ORIGIN, "enable", [CHAIN]).catch(() => {});
    await flush();
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: false });
    await first;
    const settled: string[] = [];
    const watch = (name: string, chain: string, method = "enable") =>
      core.handleProvider(ORIGIN, method, [chain]).then(
        () => settled.push(name),
        () => settled.push(name),
      );
    void watch("known", "private-1");
    void watch("absent", "absent-1");
    void watch("absent key", "absent-1", "getKey");
    await flush();
    expect(settled).toEqual([]);
    expect(opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await flush();
    expect(settled.sort()).toEqual(["absent", "absent key"]);
    expect(opened).toHaveLength(2);
  });

  it("a retry right after a rejection succeeds once the cooldown ends", async () => {
    const { core, opened } = makeCore({ hold: true });
    await createWallet(core);
    fakeClock();
    const first = core.handleProvider(ORIGIN, "enable", [CHAIN]);
    await flush();
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: false });
    await expect(first).rejects.toThrow("Request rejected");
    const retry = core.handleProvider(ORIGIN, "enable", [CHAIN]);
    await flush();
    expect(opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await flush();
    expect(opened).toHaveLength(2);
    await core.handleUi({ type: "resolveApproval", id: opened[1], approved: true });
    await retry;
    expect(await core.handleUi({ type: "listPermissions" })).toEqual({ [ORIGIN]: [CHAIN] });
  });

  it("limits how many requests can wait out a cooldown", async () => {
    const { core, opened } = makeCore({ hold: true });
    await createWallet(core);
    fakeClock();
    const first = core.handleProvider(ORIGIN, "enable", [CHAIN]).catch(() => {});
    await flush();
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: false });
    await first;
    const calls = Array.from({ length: 20 }, () => core.handleProvider(ORIGIN, "enable", ["cosmoshub-4"]).then(() => "ok", (e: Error) => e.message));
    await flush();
    const settled = await Promise.all(calls.slice(8));
    expect(new Set(settled)).toEqual(new Set(["Too many pending requests"]));
  });

  it("rotating origins can't keep opening screens, and connected sites stay unaffected", async () => {
    const { core, opened } = makeCore({ hold: true });
    await createWallet(core);
    const first = core.handleProvider(ORIGIN, "enable", [CHAIN]).catch(() => {});
    await flush();
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: true });
    await first;
    fakeClock();
    opened.length = 0;
    // The first connection above used one of the ten.
    for (let i = 0; i < 9; i++) {
      void core.handleProvider(`https://s${i}.example`, "enable", [CHAIN]).catch(() => {});
      await flush();
      await core.handleUi({ type: "resolveApproval", id: opened[i], approved: false });
      await flush();
    }
    await expect(core.handleProvider("https://s10.example", "enable", [CHAIN])).rejects.toThrow("Too many");
    expect(opened).toHaveLength(9);
    void core.handleProvider(ORIGIN, "enable", ["osmosis-1"]).catch(() => {});
    await flush();
    expect(opened).toHaveLength(10);
    await vi.advanceTimersByTimeAsync(60_000);
    void core.handleProvider("https://s10.example", "enable", [CHAIN]).catch(() => {});
    await flush();
    expect(opened).toHaveLength(11);
  });

  function closingCore() {
    const opened: string[] = [];
    const closed: unknown[] = [];
    const local = memoryKV();
    const core = createWalletCore({
      local,
      session: memoryKV(),
      readAppState: async () => undefined,
      writeAppState: async () => {},
      async openApproval(id) {
        opened.push(id);
        return id;
      },
      closeApproval(handle) {
        closed.push(handle);
      },
      broadcastKeystoreChange() {},
    });
    return { core, opened, closed, local };
  }
  const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

  it("revoking a site ends its pending requests and leaves other sites' alone", async () => {
    const { core, opened, closed } = closingCore();
    await createWallet(core);
    const mine = outcome(core.handleProvider(ORIGIN, "enable", [CHAIN]));
    const other = outcome(core.handleProvider("https://other.example", "enable", [CHAIN]));
    await flush();
    await core.handleUi({ type: "revokePermission", origin: ORIGIN });
    expect(await mine).toBe("Request rejected");
    expect(closed).toEqual([opened[0]]);
    await core.handleUi({ type: "resolveApproval", id: opened[1], approved: true });
    expect(await other).toBe("ok");
  });

  it("disable ends the origin's pending requests, for the named chains only when it names some", async () => {
    const { core, opened, local } = closingCore();
    await createWallet(core);
    const set = vi.spyOn(local, "set");
    const a = outcome(core.handleProvider(ORIGIN, "enable", [CHAIN]));
    const b = outcome(core.handleProvider(ORIGIN, "enable", ["osmosis-1"]));
    await flush();
    await core.handleProvider(ORIGIN, "disable", [["osmosis-1"]]);
    expect(await b).toBe("Request rejected");
    expect(opened).toHaveLength(2);
    await core.handleProvider(ORIGIN, "disable", []);
    expect(await a).toBe("Request rejected");
    expect(set.mock.calls.filter(([k]) => k === "permissions")).toEqual([]);
  });

  it("locking ends every pending request, by hand or on the timeout", async () => {
    const { core, opened, closed } = closingCore();
    await createWallet(core);
    const a = outcome(core.handleProvider(ORIGIN, "enable", [CHAIN]));
    await flush();
    await core.handleUi({ type: "lock" });
    expect(await a).toBe("Request rejected");
    expect(closed).toEqual([opened[0]]);
    await core.handleUi({ type: "unlock", password: "password-123" });

    const b = outcome(core.handleProvider("https://other.example", "enable", [CHAIN]));
    await flush();
    const now = Date.now;
    Date.now = () => now() + 16 * 60_000;
    try {
      await core.checkAutoLock();
    } finally {
      Date.now = now;
    }
    expect(await b).toBe("Request rejected");
  });

  it("locking opens no window on a dApp that reads the key again at every keystore event", async () => {
    const opened: string[] = [];
    const events: string[] = [];
    const core = createWalletCore({
      local: memoryKV(),
      session: memoryKV(),
      readAppState: async () => undefined,
      writeAppState: async () => {},
      async openApproval(id) {
        const { type } = (await core.handleUi({ type: "getApproval", id })) as Approval;
        opened.push(type);
        await core.handleUi({ type: "resolveApproval", id, approved: type !== "unlock" });
      },
      closeApproval() {},
      broadcastKeystoreChange() {
        events.push("dapp");
        void core.handleProvider(ORIGIN, "getKey", [CHAIN]).catch(() => {});
      },
      walletLocked() {
        events.push("ui");
      },
    });
    const unlocked = async () => ((await core.handleUi({ type: "status" })) as { unlocked: boolean }).unlocked;
    await createWallet(core);
    await core.handleProvider(ORIGIN, "enable", [CHAIN]);
    expect(opened).toEqual(["connect"]);

    await core.handleUi({ type: "lock" });
    await flush();
    expect(await unlocked()).toBe(false);
    await core.handleUi({ type: "unlock", password: "password-123" });
    await flush();
    const now = Date.now;
    Date.now = () => now() + 16 * 60_000;
    try {
      await core.checkAutoLock();
      await flush();
    } finally {
      Date.now = now;
    }
    expect(await unlocked()).toBe(false);
    expect(opened).toEqual(["connect"]);
    expect(events).toEqual(["ui", "dapp", "ui"]);

    await core.handleUi({ type: "unlock", password: "password-123" });
    const { id } = (await core.handleUi({ type: "addKey", key: { name: "Second", type: "privateKey", secret: "11".repeat(32) } })) as { id: string };
    await core.handleUi({ type: "selectKey", id });
    await flush();
    expect(events.slice(3)).toEqual(["dapp", "dapp", "dapp"]);

    // Asking for something while locked still opens the unlock window.
    await core.handleUi({ type: "lock" });
    await expect(core.handleProvider(ORIGIN, "getKey", [CHAIN])).rejects.toThrow("Request rejected");
    expect(opened).toEqual(["connect", "unlock"]);
  });

  it("a screen still opening when its request ends gets closed", async () => {
    let finishOpening = (_: string) => {};
    const closed: unknown[] = [];
    const core = createWalletCore({
      local: memoryKV(),
      session: memoryKV(),
      readAppState: async () => undefined,
      writeAppState: async () => {},
      openApproval: () => new Promise<string>((r) => (finishOpening = r)),
      closeApproval(handle) {
        closed.push(handle);
      },
      broadcastKeystoreChange() {},
    });
    await createWallet(core);
    const request = outcome(core.handleProvider(ORIGIN, "enable", [CHAIN]));
    await flush();
    await core.handleUi({ type: "revokePermission", origin: ORIGIN });
    expect(await request).toBe("Request rejected");
    expect(closed).toEqual([]);
    finishOpening("window");
    await flush();
    expect(closed).toEqual(["window"]);
  });

  it("does not sign when the grant is gone by the time of the answer", async () => {
    const { core, opened, local } = closingCore();
    await createWallet(core);
    const connect = core.handleProvider(ORIGIN, "enable", [CHAIN]);
    await flush();
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: true });
    await connect;
    const { bech32Address: signer } = (await core.handleProvider(ORIGIN, "getKey", [CHAIN])) as { bech32Address: string };
    const sign = outcome(core.handleProvider(ORIGIN, "signArbitrary", [CHAIN, signer, { text: "hello" }]));
    await flush();
    await local.set("permissions", {});
    await core.handleUi({ type: "resolveApproval", id: opened[1], approved: true });
    expect(await sign).toBe("Request rejected");
  });

  it("a closed page's request ends, unless another page still waits for the same answer", async () => {
    const { core, opened, closed } = closingCore();
    await createWallet(core);
    const tabA = {};
    const tabB = {};
    const a = outcome(core.handleProvider(ORIGIN, "enable", [CHAIN], tabA));
    const b = outcome(core.handleProvider(ORIGIN, "enable", [CHAIN], tabB));
    await flush();
    expect(opened).toHaveLength(1);
    core.requesterGone(tabA);
    expect(closed).toEqual([]);
    core.requesterGone(tabB);
    expect(closed).toEqual([opened[0]]);
    expect([await a, await b]).toEqual(["Request rejected", "Request rejected"]);
  });

  it("a page that is already gone opens nothing", async () => {
    const { core, opened } = closingCore();
    await createWallet(core);
    const tab = {};
    core.requesterGone(tab);
    await expect(core.handleProvider(ORIGIN, "enable", [CHAIN], tab)).rejects.toThrow("Request rejected");
    expect(opened).toEqual([]);
  });

  it("a page's disable leaves no record with no wallet or a locked one", async () => {
    const { core, local } = closingCore();
    const set = vi.spyOn(local, "set");
    await core.handleProvider(ORIGIN, "disable", []);
    await createWallet(core);
    await core.handleUi({ type: "lock" });
    set.mockClear();
    await core.handleProvider(ORIGIN, "disable", [[CHAIN]]);
    expect(set.mock.calls.filter(([k]) => k === "permissions")).toEqual([]);
    expect(await local.get("permissions")).toBeUndefined();
  });

  it("two pending suggestions can't overwrite the chain approved first", async () => {
    let state: string | undefined;
    const ids: string[] = [];
    const core = createWalletCore({
      local: memoryKV(),
      session: memoryKV(),
      readAppState: async () => state,
      writeAppState: async (_n, v) => {
        state = v;
      },
      async openApproval(id) {
        ids.push(id);
        return id;
      },
      closeApproval() {},
      broadcastKeystoreChange() {},
    });
    await createWallet(core);
    const a = core.handleProvider("https://a.example", "experimentalSuggestChain", [CUSTOM]);
    const b = core.handleProvider("https://b.example", "experimentalSuggestChain", [{ ...CUSTOM, rest: "https://evil.example" }]);
    await flush();
    await flush();
    await core.handleUi({ type: "resolveApproval", id: ids[0], approved: true });
    await a;
    await core.handleUi({ type: "resolveApproval", id: ids[1], approved: true });
    await b;
    expect(JSON.parse(state!).state.customChains[0].rest).toBe(CUSTOM.rest);
  });

  it("refuses a suggestion that gives one token two decimals, without opening a window", async () => {
    // The fee token looks right on the approval, while the list that sent amounts use says 18.
    const mismatched = { ...CUSTOM, currencies: [{ ...CUSTOM.currencies[0], coinDecimals: 18 }] };
    const { core, opened } = makeCore();
    await createWallet(core);
    await expect(core.handleProvider(ORIGIN, "experimentalSuggestChain", [mismatched])).rejects.toThrow("up: coinDecimals must be the same");
    expect(opened).toHaveLength(0);
    await expect(core.handleProvider(ORIGIN, "enable", ["private-1"])).rejects.toThrow("Unknown chain id");
    // A site that already uses the chain keeps working, whatever it suggests: the stored chain stays.
    await core.handleProvider(ORIGIN, "experimentalSuggestChain", [CUSTOM]);
    await core.handleProvider(ORIGIN, "enable", ["private-1"]);
    await expect(core.handleProvider(ORIGIN, "experimentalSuggestChain", [mismatched])).resolves.toBeNull();
  });

  it("a suggested chain keeps no price id for its tokens", async () => {
    const { core } = makeCore();
    await createWallet(core);
    const priced = { coinDenom: "BTC", coinMinimalDenom: "ufake", coinDecimals: 6, coinGeckoId: "bitcoin" };
    await core.handleProvider(ORIGIN, "experimentalSuggestChain", [{ ...CUSTOM, currencies: [priced], feeCurrencies: [priced] }]);
    await core.handleProvider(ORIGIN, "enable", ["private-1"]);
    const list = (await core.handleProvider(ORIGIN, "getChainInfosWithoutEndpoints", [])) as { chainId: string; currencies: { coinGeckoId?: string }[] }[];
    expect(list.find((c) => c.chainId === "private-1")!.currencies[0].coinGeckoId).toBeUndefined();
  });

  it("activity can't revive an expired session", async () => {
    const { core } = makeCore();
    await createWallet(core);
    const now = Date.now;
    Date.now = () => now() + 16 * 60_000;
    try {
      await core.handleUi({ type: "activity" });
      expect(((await core.handleUi({ type: "status" })) as { unlocked: boolean }).unlocked).toBe(false);
    } finally {
      Date.now = now;
    }
  });

  it("a wallet reset ends every pending request", async () => {
    const { core, opened } = makeCore({ hold: true });
    await createWallet(core);
    const pendingConnect = core.handleProvider(ORIGIN, "enable", [CHAIN]).then(() => "ok", (e: Error) => e.message);
    await flush();
    await core.handleUi({ type: "reset", password: "password-123" });
    expect(await pendingConnect).toBe("Request rejected");
    await expect(core.handleUi({ type: "resolveApproval", id: opened[0], approved: true })).rejects.toThrow("expired");
  });

  it("sites nobody connected can't crowd out a connected one", async () => {
    const { core, opened } = makeCore({ hold: true });
    await createWallet(core);
    const first = core.handleProvider(ORIGIN, "enable", [CHAIN]).catch(() => {});
    await flush();
    await core.handleUi({ type: "resolveApproval", id: opened[0], approved: true });
    await first;
    for (let site = 0; site < 3; site++) {
      for (const chain of ["cosmoshub-4", "osmosis-1", CHAIN, "cosmoshub-4,osmosis-1"]) {
        void core.handleProvider(`https://s${site}.example`, "enable", [chain.split(",")]).catch(() => {});
      }
    }
    await flush();
    await expect(core.handleProvider("https://s9.example", "enable", [CHAIN])).rejects.toThrow("Too many");
    void core.handleProvider(ORIGIN, "enable", ["osmosis-1"]).catch(() => {});
    const before = opened.length;
    await flush();
    expect(opened.length).toBe(before + 1);
  });
});

describe("sign approval extras", () => {
  it("carries what a direct document sets beyond its messages to the approval", async () => {
    const { approvals, core, signer } = await setup();
    const body = TxBody.encode(TxBody.fromPartial({ unordered: true, extensionOptions: [{ typeUrl: "/dummy.Option", value: new Uint8Array([1]) }] })).finish();
    const authInfo = AuthInfo.encode(AuthInfo.fromPartial({ fee: { amount: [], gasLimit: 1n, payer: "chihuahua1payer", granter: "chihuahua1granter" }, tip: { amount: [{ denom: "uhuahua", amount: "3" }], tipper: "chihuahua1tipper" } })).finish();
    await core.handleProvider(ORIGIN, "signDirect", [CHAIN, signer, { bodyBytes: b64encode(body), authInfoBytes: b64encode(authInfo), chainId: CHAIN, accountNumber: "1" }]);
    expect(approvals[0]).toMatchObject({
      extras: {
        feePayer: "chihuahua1payer",
        feeGranter: "chihuahua1granter",
        tip: { amount: [{ denom: "uhuahua", amount: "3" }], tipper: "chihuahua1tipper" },
        unordered: true,
        extensionOptions: ["/dummy.Option"],
      },
    });
  });

  it("carries amino extras and marks an undecodable grant as dangerous", async () => {
    const { approvals, core, signer } = await setup();
    const doc = {
      chain_id: CHAIN,
      account_number: "1",
      sequence: "0",
      memo: "",
      fee: { amount: [], gas: "1", granter: "chihuahua1granter" },
      msgs: [{ type: "cosmos-sdk/MsgGrant", value: { granter: signer, grantee: "chihuahua1grantee", grant: { authorization: { type: "dummy/Authorization", value: {} } } } }],
    };
    await core.handleProvider(ORIGIN, "signAmino", [CHAIN, signer, doc]);
    expect(approvals[0]).toMatchObject({ extras: { feeGranter: "chihuahua1granter" }, messages: [{ kind: "grant-risky", fields: { grantee: "chihuahua1grantee", scope: "undecodable" } }] });
  });
});

describe("a fee left empty", () => {
  // The built-in average price of chihuahua-1 is 1250uhuahua.
  const FILLED = [{ denom: "uhuahua", amount: "250000000" }];
  const amino = (fee: object, more: object = {}) => ({ chain_id: CHAIN, account_number: "1", sequence: "0", memo: "", msgs: [], fee: { amount: [], gas: "200000", ...fee }, ...more });
  const direct = (fee?: { amount: Coin[]; gasLimit: bigint; payer?: string }, signers = 1): SerializedSignDoc => ({
    bodyBytes: b64encode(TxBody.encode(TxBody.fromPartial({ memo: "hi" })).finish()),
    authInfoBytes: b64encode(AuthInfo.encode(AuthInfo.fromPartial({ signerInfos: Array.from({ length: signers }, () => ({ sequence: 7n })), fee })).finish()),
    chainId: CHAIN,
    accountNumber: "1",
  });

  it("is filled in for amino, shown in the approval and returned as signed", async () => {
    const { approvals, core, signer } = await setup();
    const doc = amino({}, { timeout_height: "9" });
    const res = (await core.handleProvider(ORIGIN, "signAmino", [CHAIN, signer, doc, { preferNoSetFee: false }])) as AminoSignResponse;
    expect(approvals[0]).toMatchObject({ fee: { amount: FILLED, gas: "200000" } });
    expect(res.signed).toEqual({ ...doc, fee: { amount: FILLED, gas: "200000" } });
    expect(await verifyAminoSignature(toHex(fromBase64(res.signature.pub_key.value)), res.signed, res.signature)).toBe(true);
    expect(doc.fee.amount).toEqual([]);
  });

  it("is filled in for direct, changing nothing else in the document", async () => {
    const { approvals, core, signer } = await setup();
    const doc = direct({ amount: [], gasLimit: 200000n });
    const res = (await core.handleProvider(ORIGIN, "signDirect", [CHAIN, signer, doc])) as { signed: SerializedSignDoc; signature: StdSignature };
    expect(approvals[0]).toMatchObject({ fee: { amount: FILLED, gas: "200000" } });
    expect(res.signed).toEqual(direct({ amount: FILLED, gasLimit: 200000n }));
    const bytes = makeSignBytes({ bodyBytes: b64decode(res.signed.bodyBytes), authInfoBytes: b64decode(res.signed.authInfoBytes), chainId: CHAIN, accountNumber: 1n });
    const signature = Secp256k1Signature.fromFixedLength(fromBase64(res.signature.signature));
    expect(await Secp256k1.verifySignature(signature, sha256(bytes), fromBase64(res.signature.pub_key.value))).toBe(true);
  });

  it("goes to a Ledger filled in too", async () => {
    const { approvals, core, device } = await setup();
    device.ledger = await Secp256k1Wallet.fromKey(new Uint8Array(32).fill(7), "chihuahua");
    const [{ address, pubkey }] = await device.ledger.getAccounts();
    const { id } = (await core.handleUi({ type: "addKey", key: { name: "Nano", type: "ledger", secret: toHex(pubkey) } })) as { id: string };
    await core.handleUi({ type: "selectKey", id });
    const res = (await core.handleProvider(ORIGIN, "signAmino", [CHAIN, address, amino({})])) as AminoSignResponse;
    expect(approvals[0]).toMatchObject({ fee: { amount: FILLED, gas: "200000" }, signDoc: res.signed });
    expect(res.signed).toEqual(amino({ amount: FILLED }));
    expect(await verifyAminoSignature(toHex(pubkey), res.signed, res.signature)).toBe(true);
  });

  it("is filled in and the granter shown when an allowance pays it", async () => {
    const { approvals, core, signer } = await setup();
    const fee = { granter: "chihuahua1granter", payer: signer };
    const res = (await core.handleProvider(ORIGIN, "signAmino", [CHAIN, signer, amino(fee)])) as AminoSignResponse;
    expect(res.signed).toEqual(amino({ ...fee, amount: FILLED }));
    expect(approvals[0]).toMatchObject({ fee: { amount: FILLED }, extras: { feeGranter: "chihuahua1granter" } });
  });

  it("stays empty when the dApp asks for that, somebody else pays, or there is no gas to price", async () => {
    const { approvals, core, signer } = await setup();
    const same = async (method: string, doc: unknown, options?: unknown) => {
      const { signed } = (await core.handleProvider(ORIGIN, method, [CHAIN, signer, doc, options])) as { signed: unknown };
      expect(signed).toEqual(doc);
    };
    await same("signAmino", amino({}), { preferNoSetFee: true });
    await same("signDirect", direct({ amount: [], gasLimit: 200000n }), { preferNoSetFee: true });
    await same("signAmino", amino({ payer: "chihuahua1payer" }), null);
    await same("signDirect", direct({ amount: [], gasLimit: 200000n, payer: "chihuahua1payer" }));
    await same("signDirect", direct({ amount: [], gasLimit: 200000n }, 2));
    await same("signDirect", direct(undefined));
    await same("signAmino", amino({ gas: "0" }));
    await same("signAmino", amino({ gas: "1e3" }));
    expect(approvals.map((a) => a.type === "sign" && (a.fee?.amount ?? []))).toEqual(approvals.map(() => []));
  });

  it("leaves a fee the dApp did set alone", async () => {
    const { approvals, core, signer } = await setup();
    const doc = amino({ amount: [{ denom: "uhuahua", amount: "5" }] });
    expect(((await core.handleProvider(ORIGIN, "signAmino", [CHAIN, signer, doc])) as AminoSignResponse).signed).toEqual(doc);
    expect(approvals[0]).toMatchObject({ fee: { amount: [{ denom: "uhuahua", amount: "5" }] } });
  });
});

describe("a chain with Ethereum-style keys", () => {
  it("signs amino documents and messages with keccak256", async () => {
    const inj = { coinDenom: "INJ", coinMinimalDenom: "inj", coinDecimals: 18 };
    const injective = {
      chainId: "injective-1",
      chainName: "Injective",
      rpc: "https://rpc.injective.example",
      rest: "https://rest.injective.example",
      bip44: { coinType: 60 },
      bech32Config: { bech32PrefixAccAddr: "inj" },
      currencies: [inj],
      feeCurrencies: [{ ...inj, gasPriceStep: { low: 160000000, average: 500000000, high: 900000000 } }],
      features: ["eth-address-gen", "eth-key-sign"],
    };
    let state: string | undefined = JSON.stringify({ state: { customChains: [injective] }, version: 1 });
    const { approvals, core } = await setup({
      readAppState: async () => state,
      writeAppState: async (_name, value) => {
        state = value;
      },
    });
    await core.handleProvider(ORIGIN, "enable", ["injective-1"]);
    approvals.length = 0;
    const key = (await core.handleProvider(ORIGIN, "getKey", ["injective-1"])) as { bech32Address: string; pubKey: string };
    expect(key.bech32Address).toBe("inj1npvwllfr9dqr8erajqqr6s0vxnk2ak55re90dz");
    const verify = (doc: StdSignDoc, { signature }: StdSignature) => Secp256k1.verifySignature(Secp256k1Signature.fromFixedLength(fromBase64(signature)), ethAminoDigest(doc), fromBase64(key.pubKey));

    const doc: StdSignDoc = { chain_id: "injective-1", account_number: "1", sequence: "0", memo: "", msgs: [], fee: { amount: [], gas: "150000" } };
    const res = (await core.handleProvider(ORIGIN, "signAmino", ["injective-1", key.bech32Address, doc])) as AminoSignResponse;
    const fee = { amount: [{ denom: "inj", amount: "75000000000000" }], gas: "150000" };
    expect(approvals[0]).toMatchObject({ mode: "amino", fee });
    expect(res.signed).toEqual({ ...doc, fee });
    expect(res.signature.pub_key.value).toBe(key.pubKey);
    expect(await verify(res.signed, res.signature)).toBe(true);

    const login = (await core.handleProvider(ORIGIN, "signArbitrary", ["injective-1", key.bech32Address, { text: "log in" }])) as StdSignature;
    const adr36 = { chain_id: "", account_number: "0", sequence: "0", fee: { gas: "0", amount: [] }, msgs: [{ type: "sign/MsgSignData", value: { signer: key.bech32Address, data: b64encode(new TextEncoder().encode("log in")) } }], memo: "" };
    expect(await verify(adr36, login)).toBe(true);
  });
});
