import type { AminoSignResponse, Coin, StdSignDoc } from "@cosmjs/amino";
import { fromBech32 } from "@cosmjs/encoding";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { AuthInfo, SignDoc, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { BUILTIN_CHAINS, BUILTIN_CHAIN_IDS } from "@/lib/chains/builtin";
import type { ChainInfo } from "@/lib/chains/types";
import { createMlDsa65Support } from "@/lib/chains/postQuantum";
import { assertSameDecimals, validateChainInfo, withoutSiteClaims } from "@/lib/chains/validate";
import { isFaithfulSignDoc } from "@/lib/cosmos/canonical";
import { aminoSignExtras, defaultFeeAmount, directSignExtras, msgsToJson, registry, summarize, summarizeAmino } from "@/lib/cosmos/tx";
import { verifyAminoSignature } from "@/lib/crypto/aminoVerify";
import { WrongPasswordError } from "@/lib/crypto/vault";
import { Keyring, KeyringLockedError, mlDsa65SupportsChain, UnlockThrottledError, type KeyMeta } from "@/lib/keyring/keyring";
import type { KV } from "@/lib/kv";
import {
  b64decode,
  b64encode,
  type Approval,
  type ApprovalInput,
  type ApprovalMsg,
  type Permissions,
  type SerializedKey,
  type SerializedSignDoc,
  type SignOptions,
  type UiRequest,
  type WalletStatus,
} from "../shared/protocol";

/** What the wallet core needs from where it runs: the browser extension's
 * service worker, or the Android app, where it runs in the page itself. */
export interface Platform {
  /** Persistent storage (vault, permissions, selected account). */
  local: KV;
  /** Storage cleared when the wallet process ends (unlocked session). */
  session: KV;
  /** Raw zustand-persisted app state (chains, settings), by storage name. */
  readAppState(name: string): Promise<string | undefined>;
  writeAppState(name: string, value: string): Promise<void>;
  /** Shows the approval screen for request `id`; returns a handle for closeApproval. */
  openApproval(id: string): Promise<unknown>;
  closeApproval(handle: unknown): void;
  /** Tells connected dApps and the wallet UI that the keystore changed. */
  broadcastKeystoreChange(): void | Promise<void>;
  /** Tells the wallet UI alone that the wallet locked, where it has no other way to notice. */
  walletLocked?(): void;
  /** Set where approvals share one screen, so a new request can't replace the one under review. */
  singleApprovalScreen?: boolean;
}

const POST_QUANTUM_DIRECT_ONLY = "Post-quantum accounts can only sign direct transactions. The dApp should use getOfflineSigner().";

/** Requests an origin may have waiting at once, and the pause after one is turned down. */
const MAX_PENDING_PER_ORIGIN = 8;
const MAX_PENDING_TOTAL = 12;
const REJECTION_COOLDOWN_MS = 2_000;
/** Screens sites with no grant may open between them: the pause above is per origin, and subdomains are free. */
const MAX_NEW_SITE_OPENINGS = 10;
const NEW_SITE_OPENINGS_PERIOD_MS = 60_000;
/** How long an origin connected before a wallet reset still hears about that reset. */
const RESET_NOTICE_MS = 5_000;

/** Whoever is waiting for an answer; once gone, an approval nobody else waits for is cancelled. */
export interface Requester {
  gone?: boolean;
}

export class UserRejectedError extends Error {
  constructor() {
    super("Request rejected");
    this.name = "UserRejectedError";
  }
}

export function createWalletCore(platform: Platform) {
  const { local, session } = platform;
  const keyring = new Keyring(local, session, async () => (await allChains()).map((c) => c.bip44.coinType));

  async function readZustand<T>(name: string): Promise<{ state: T; version: number } | undefined> {
    const raw = await platform.readAppState(name);
    if (typeof raw !== "string") return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  async function customChains(): Promise<ChainInfo[]> {
    const s = await readZustand<{ customChains?: unknown[] }>("huallet:chains");
    return (s?.state.customChains ?? []).flatMap((c) => {
      try {
        return [validateChainInfo(c)];
      } catch {
        return [];
      }
    });
  }

  async function allChains(): Promise<ChainInfo[]> {
    return [...BUILTIN_CHAINS, ...(await customChains())];
  }

  async function chainById(chainId: string): Promise<ChainInfo> {
    const c = (await allChains()).find((x) => x.chainId === chainId);
    if (!c) throw new Error("Unknown chain id");
    return c;
  }

  async function saveCustomChain(chain: ChainInfo) {
    const s = (await readZustand<Record<string, unknown> & { customChains?: ChainInfo[]; enabledChainIds?: string[] }>("huallet:chains")) ?? {
      state: {},
      version: 1,
    };
    const customChainsList = [...(s.state.customChains ?? []).filter((c) => c.chainId !== chain.chainId), chain];
    const enabled = s.state.enabledChainIds ?? ["chihuahua-1", "osmosis-1", "cosmoshub-4"];
    s.state = { ...s.state, customChains: customChainsList, enabledChainIds: enabled.includes(chain.chainId) ? enabled : [...enabled, chain.chainId] };
    await platform.writeAppState("huallet:chains", JSON.stringify(s));
  }

  async function autoLockMinutes(): Promise<number> {
    const s = await readZustand<{ autoLockMinutes?: number }>("huallet:settings");
    return s?.state.autoLockMinutes ?? 15;
  }

  async function getPermissions(): Promise<Permissions> {
    return (await local.get<Permissions>("permissions")) ?? {};
  }

  // Each change reads and writes the whole map, so changes run one at a time: otherwise a write
  // that started earlier would land later and bring back a grant the user has just revoked.
  let permissionsQueue: Promise<unknown> = Promise.resolve();

  function changePermissions(change: (p: Permissions) => boolean | void): Promise<void> {
    const run = permissionsQueue.then(async () => {
      const perms = await getPermissions();
      if (change(perms) !== false) await local.set("permissions", perms);
    });
    permissionsQueue = run.catch(() => {});
    return run;
  }

  let resetNotice: { origins: Set<string>; until: number } | undefined;

  /** Keystore events tell a page when the wallet unlocks or changes account: connected sites only. */
  async function mayReceiveKeystoreEvents(origin: string): Promise<boolean> {
    if (resetNotice && Date.now() < resetNotice.until && resetNotice.origins.has(origin)) return true;
    return !!(await getPermissions())[origin]?.length;
  }

  const mlDsa65 = createMlDsa65Support(local);

  /** The chain as `key` may use it: a post-quantum account needs to know whether the chain accepts it. */
  async function chainFor(key: Pick<KeyMeta, "algo"> | undefined, chain: ChainInfo): Promise<ChainInfo> {
    return key?.algo ? mlDsa65.resolve(chain) : chain;
  }

  async function chainForKeyId(keyId: string, chain: ChainInfo): Promise<ChainInfo> {
    return chainFor((await keyring.listKeys()).find((k) => k.id === keyId), chain);
  }

  async function selectedKey(): Promise<KeyMeta> {
    const keys = await keyring.listKeys();
    if (!keys.length) throw new KeyringLockedError();
    const id = await local.get<string>("selected-key");
    return keys.find((k) => k.id === id) ?? keys[0];
  }

  async function broadcastKeystoreChange() {
    await platform.broadcastKeystoreChange();
  }

  /**
   * Connected dApps are not told: they answer a keystore event by reading the key again, which on a
   * locked wallet asks the user to unlock. They hear about the next unlock instead.
   */
  async function lock() {
    await keyring.lock();
    cancelPending(() => true);
    platform.walletLocked?.();
  }

  async function touch() {
    await session.set("last-activity", Date.now());
  }

  async function checkAutoLock() {
    if (!(await keyring.isUnlocked())) return;
    const last = (await session.get<number>("last-activity")) ?? 0;
    if (Date.now() - last >= (await autoLockMinutes()) * 60_000) await lock();
  }

  interface Pending {
    approval: Approval;
    resolve: (result: unknown) => void;
    reject: (e: Error) => void;
    handle?: unknown;
    requesters: Set<Requester>;
  }

  const pending = new Map<string, Pending>();
  /** Identical connect and unlock requests in flight, which share one window and one outcome. */
  const shared = new Map<string, { id: string; done: Promise<unknown> }>();
  const lastRejection = new Map<string, number>();
  const coolingDown = new Map<string, number>();
  let newSiteOpenings: number[] = [];
  let screenFree: Promise<unknown> = Promise.resolve();

  async function showApproval(id: string) {
    try {
      const handle = await platform.openApproval(id);
      const p = pending.get(id);
      if (p) p.handle = handle;
      // Ended while the screen was still opening, so nothing else will close it.
      else if (handle !== undefined) platform.closeApproval(handle);
    } catch (e) {
      const p = pending.get(id);
      pending.delete(id);
      p?.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /** A retry right after a rejection waits for the pause to end. Callers that look a chain up must wait before the lookup, or the timing would reveal which chains this wallet has. */
  async function waitOutCooldown(origin: string) {
    const left = (lastRejection.get(origin) ?? 0) + REJECTION_COOLDOWN_MS - Date.now();
    if (left <= 0) return;
    const waiting = coolingDown.get(origin) ?? 0;
    if (waiting >= MAX_PENDING_PER_ORIGIN || [...coolingDown.values()].reduce((a, b) => a + b, 0) >= MAX_PENDING_TOTAL) {
      throw new Error("Too many pending requests");
    }
    coolingDown.set(origin, waiting + 1);
    await new Promise((resolve) => setTimeout(resolve, left));
    const remaining = coolingDown.get(origin)! - 1;
    if (remaining) coolingDown.set(origin, remaining);
    else coolingDown.delete(origin);
  }

  function assertMayPrompt(origin: string) {
    if (Date.now() - (lastRejection.get(origin) ?? 0) < REJECTION_COOLDOWN_MS) throw new UserRejectedError();
    if ([...pending.values()].filter((p) => p.approval.origin === origin).length >= MAX_PENDING_PER_ORIGIN) {
      throw new Error("Too many pending requests");
    }
  }

  /** Sites nobody connected can't crowd out the requests of those the user did. */
  function assertRoomForNewSite() {
    if (pending.size >= MAX_PENDING_TOTAL) throw new Error("Too many pending requests");
    const since = Date.now() - NEW_SITE_OPENINGS_PERIOD_MS;
    newSiteOpenings = newSiteOpenings.filter((t) => t > since);
    if (newSiteOpenings.length >= MAX_NEW_SITE_OPENINGS) throw new Error("Too many requests, try again shortly");
  }

  async function requestApproval(input: ApprovalInput, requester?: Requester): Promise<unknown> {
    const key =
      input.type === "unlock" ? `unlock|${input.origin}` : input.type === "connect" ? `connect|${input.origin}|${input.chainIds.join()}` : undefined;
    if (!key || !shared.has(key)) await waitOutCooldown(input.origin);
    const newSite = !(await getPermissions())[input.origin]?.length;
    if (requester?.gone) throw new UserRejectedError();

    const existing = key && shared.get(key);
    if (existing) {
      if (requester) pending.get(existing.id)?.requesters.add(requester);
      return existing.done;
    }

    assertMayPrompt(input.origin);
    if (newSite) {
      assertRoomForNewSite();
      newSiteOpenings.push(Date.now());
    }

    const id = crypto.randomUUID();
    const approval = { ...input, id } as Approval;
    const requesters = new Set(requester ? [requester] : []);
    const done = new Promise<unknown>((resolve, reject) => pending.set(id, { approval, resolve, reject, requesters }));
    if (platform.singleApprovalScreen) {
      // Shown in arrival order: the screen only moves on once the user has answered this one.
      const settled = done.catch(() => {});
      const turn = screenFree;
      screenFree = turn.then(() => settled);
      void turn.then(() => (pending.has(id) ? showApproval(id) : undefined));
    } else {
      void showApproval(id);
    }
    if (key) {
      const clear = () => shared.delete(key);
      shared.set(key, { id, done });
      done.then(clear, clear);
    }
    return done;
  }

  function rejectPending(id: string, p: Pending) {
    pending.delete(id);
    const now = Date.now();
    for (const [origin, at] of lastRejection) {
      if (now - at >= REJECTION_COOLDOWN_MS) lastRejection.delete(origin);
    }
    lastRejection.set(p.approval.origin, now);
    p.reject(new UserRejectedError());
  }

  function endPending(id: string, p: Pending) {
    rejectPending(id, p);
    if (p.handle !== undefined) platform.closeApproval(p.handle);
  }

  function cancelPending(matches: (approval: Approval) => boolean) {
    for (const [id, p] of pending) {
      if (matches(p.approval)) endPending(id, p);
    }
  }

  /** The page behind a request closed or navigated away. */
  function requesterGone(requester: Requester) {
    requester.gone = true;
    for (const [id, p] of pending) {
      if (p.requesters.delete(requester) && !p.requesters.size) endPending(id, p);
    }
  }

  function approvalForChains(approval: Approval, chainIds: string[]): boolean {
    if (approval.type === "connect") return approval.chainIds.some((c) => chainIds.includes(c));
    if (approval.type === "sign") return chainIds.includes(approval.chainId);
    return approval.type === "suggest-chain" && chainIds.includes(approval.chain.chainId);
  }

  /** Only a grant that still stands may be signed under, however late the answer came. */
  async function assertStillGranted(origin: string, chainId: string) {
    if (!(await getPermissions())[origin]?.includes(chainId)) throw new UserRejectedError();
  }

  /** The approval screen was closed without an answer: reject its requests. */
  function approvalClosed(handle: unknown) {
    for (const [id, p] of pending) {
      if (p.handle === handle) rejectPending(id, p);
    }
  }

  function settleApproval(id: string, approved: boolean, result?: unknown) {
    const p = pending.get(id);
    if (!p) throw new Error("This request has expired");
    if (approved) {
      pending.delete(id);
      p.resolve(result);
    } else {
      rejectPending(id, p);
    }
    if (p.handle !== undefined) platform.closeApproval(p.handle);
  }

  async function ensureUnlocked(origin: string, requester?: Requester) {
    if (!(await keyring.hasVault())) throw new Error("Huallet has no wallet yet. Open the extension to create one.");
    if (!(await keyring.isUnlocked())) await requestApproval({ type: "unlock", origin }, requester);
    if (!(await keyring.isUnlocked())) throw new KeyringLockedError();
  }

  async function enable(origin: string, chainIds: string[], requester?: Requester) {
    if (!chainIds.length) throw new Error("No chain ids provided");
    const granted = (await getPermissions())[origin] ?? [];
    // Limits apply before the lookup, or their answers would reveal which chains this wallet has.
    if (chainIds.some((id) => !granted.includes(id))) {
      await waitOutCooldown(origin);
      assertMayPrompt(origin);
      if (!granted.length) assertRoomForNewSite();
    }
    const known = await allChains();
    const chains = chainIds.flatMap((id) => known.filter((c) => c.chainId === id));
    // The error names no chain, so a batch can't be used to learn which chains this wallet has.
    if (chains.length !== chainIds.length) throw new Error("Unknown chain id");
    await ensureUnlocked(origin, requester);
    const perms = await getPermissions();
    const missing = chains.filter((c) => !perms[origin]?.includes(c.chainId));
    if (!missing.length) return;
    await requestApproval({ type: "connect", origin, chainIds: missing.map((c) => c.chainId), chainNames: missing.map((c) => c.chainName) }, requester);
    await changePermissions((latest) => {
      latest[origin] = [...new Set([...(latest[origin] ?? []), ...missing.map((c) => c.chainId)])];
    });
  }

  async function requirePermission(origin: string, chainId: string, requester?: Requester): Promise<ChainInfo> {
    const perms = await getPermissions();
    if (!perms[origin]?.includes(chainId)) await enable(origin, [chainId], requester);
    else await ensureUnlocked(origin, requester);
    return chainById(chainId);
  }

  async function serializedKey(chain: ChainInfo): Promise<SerializedKey> {
    const key = await selectedKey();
    const account = await keyring.getAccount(key.id, await chainFor(key, chain));
    return {
      name: key.name,
      algo: account.algo,
      pubKey: b64encode(account.pubkey),
      address: b64encode(fromBech32(account.address).data),
      bech32Address: account.address,
      isNanoLedger: key.type === "ledger",
      isKeystone: false,
    };
  }

  async function ledgerSignature(key: KeyMeta, doc: StdSignDoc, result: unknown): Promise<AminoSignResponse> {
    const res = result as AminoSignResponse | undefined;
    const pub = await keyring.ledgerPubkey(key.id);
    if (!res?.signature || !pub || !(await verifyAminoSignature(pub, doc, res.signature))) {
      throw new Error("Invalid signature returned by the Ledger");
    }
    return { signed: doc, signature: res.signature };
  }

  /**
   * What to put in a fee amount the dApp left empty. Sites built for other Cosmos wallets do so and
   * expect the wallet to fill it in, unless they set `preferNoSetFee`. Another fee payer signs the
   * same document, so there it stays as given.
   */
  function missingFee(chain: ChainInfo, signer: string, fee: { amount: readonly Coin[]; gas: string; payer?: string }, options?: SignOptions | null): Coin[] {
    if (options?.preferNoSetFee || fee.amount.length || (fee.payer && fee.payer !== signer)) return [];
    return defaultFeeAmount(chain, fee.gas);
  }

  /** The document to show and sign: as given, or with the missing fee filled in. */
  function directWithFee(chain: ChainInfo, signer: string, doc: SerializedSignDoc, options?: SignOptions | null): SerializedSignDoc {
    const authInfoBytes = b64decode(doc.authInfoBytes);
    // Left alone here, for directApproval to refuse.
    if (!isFaithfulSignDoc(b64decode(doc.bodyBytes), authInfoBytes)) return doc;
    const authInfo = AuthInfo.decode(authInfoBytes);
    const { fee, signerInfos } = authInfo;
    // The other signers of a shared transaction sign these same bytes.
    if (!fee || signerInfos.length > 1) return doc;
    const amount = missingFee(chain, signer, { amount: fee.amount, gas: fee.gasLimit.toString(), payer: fee.payer }, options);
    if (!amount.length) return doc;
    return { ...doc, authInfoBytes: b64encode(AuthInfo.encode({ ...authInfo, fee: { ...fee, amount } }).finish()) };
  }

  function aminoWithFee(chain: ChainInfo, signer: string, doc: StdSignDoc, options?: SignOptions | null): StdSignDoc {
    const amount = missingFee(chain, signer, { ...doc.fee, gas: String(doc.fee.gas) }, options);
    return amount.length ? { ...doc, fee: { ...doc.fee, amount } } : doc;
  }

  function directApproval(chain: ChainInfo, doc: SerializedSignDoc) {
    const bodyBytes = b64decode(doc.bodyBytes);
    const authInfoBytes = b64decode(doc.authInfoBytes);
    if (!isFaithfulSignDoc(bodyBytes, authInfoBytes)) {
      throw new Error("This transaction is encoded in a way Huallet can't show faithfully, so it can't be signed");
    }
    const body = TxBody.decode(bodyBytes);
    const authInfo = AuthInfo.decode(authInfoBytes);
    const msgs: EncodeObject[] = body.messages.map((any) => {
      try {
        return { typeUrl: any.typeUrl, value: registry.decode(any) };
      } catch {
        return { typeUrl: any.typeUrl, value: { unknown: b64encode(any.value) } };
      }
    });
    const fee = authInfo.fee
      ? { amount: authInfo.fee.amount.map((c) => ({ denom: c.denom, amount: c.amount })), gas: authInfo.fee.gasLimit.toString() }
      : undefined;
    return {
      messages: msgs.map((m) => summarize(m) as ApprovalMsg),
      json: msgsToJson(msgs),
      memo: body.memo,
      fee,
      extras: directSignExtras(body, authInfo),
      chainName: chain.chainName,
    };
  }

  function aminoApproval(doc: StdSignDoc) {
    return {
      messages: doc.msgs.map((m) => summarizeAmino(m) as ApprovalMsg),
      json: JSON.stringify(doc.msgs, null, 2),
      memo: doc.memo,
      fee: { amount: doc.fee.amount.map((c) => ({ denom: c.denom, amount: c.amount })), gas: doc.fee.gas },
      extras: aminoSignExtras(doc),
    };
  }

  async function checkSigner(chain: ChainInfo, signer: string) {
    const key = await selectedKey();
    const address = await keyring.getAddress(key.id, await chainFor(key, chain));
    if (address !== signer) throw new Error("Signer address does not match the active Huallet account");
    return key;
  }

  async function handleProvider(origin: string, method: string, params: unknown[], requester?: Requester): Promise<unknown> {
    // Requests from a page wake the extension worker, and with it could keep rescheduling the
    // periodic check: the timeout is enforced here too, before anything uses the unlocked session.
    await checkAutoLock();
    switch (method) {
      case "enable": {
        const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [params[0] as string];
        await enable(origin, ids.filter((x) => typeof x === "string"), requester);
        return null;
      }
      case "disable": {
        // disable() arrives as [undefined], which JSON transports turn into [null].
        const raw = params[0];
        const ids = raw === undefined || raw === null ? undefined : (Array.isArray(raw) ? raw : [raw]).filter((x): x is string => typeof x === "string");
        cancelPending((a) => a.origin === origin && (!ids || approvalForChains(a, ids)));
        await changePermissions((perms) => {
          if (!perms[origin]) return false;
          if (!ids) delete perms[origin];
          else perms[origin] = perms[origin].filter((c) => !ids.includes(c));
        });
        return null;
      }
      case "getKey": {
        const chain = await requirePermission(origin, String(params[0]), requester);
        return serializedKey(chain);
      }
      case "getKeysSettled": {
        const ids = (params[0] as string[]) ?? [];
        if (!ids.length) return [];
        await enable(origin, ids, requester);
        return Promise.all(
          ids.map(async (id) => {
            try {
              return { status: "fulfilled", value: await serializedKey(await chainById(id)) };
            } catch (e) {
              return { status: "rejected", reason: String(e) };
            }
          }),
        );
      }
      case "signDirect": {
        const [chainId, signer, given, options] = params as [string, string, SerializedSignDoc, (SignOptions | null)?];
        const chain = await requirePermission(origin, chainId, requester);
        if (given.chainId !== chainId) throw new Error("Sign doc chain-id mismatch");
        const key = await checkSigner(chain, signer);
        if (key.type === "ledger") {
          throw new Error("Ledger accounts can only sign Amino transactions. The dApp should use getOfflineSignerAuto() or getOfflineSignerOnlyAmino().");
        }
        const doc = directWithFee(chain, signer, given, options);
        await requestApproval({ type: "sign", origin, chainId, signer, mode: "direct", ...directApproval(chain, doc) }, requester);
        await assertStillGranted(origin, chainId);
        await touch();
        const wallet = await keyring.getDirectSigner(key.id, await chainFor(key, chain));
        const signDoc = SignDoc.fromPartial({
          bodyBytes: b64decode(doc.bodyBytes),
          authInfoBytes: b64decode(doc.authInfoBytes),
          chainId: doc.chainId,
          accountNumber: BigInt(doc.accountNumber),
        });
        const res = await wallet.signDirect(signer, signDoc);
        return {
          signed: {
            bodyBytes: b64encode(res.signed.bodyBytes),
            authInfoBytes: b64encode(res.signed.authInfoBytes),
            chainId: res.signed.chainId,
            accountNumber: res.signed.accountNumber.toString(),
          } satisfies SerializedSignDoc,
          signature: res.signature,
        };
      }
      case "signAmino": {
        const [chainId, signer, given, options] = params as [string, string, StdSignDoc, (SignOptions | null)?];
        const chain = await requirePermission(origin, chainId, requester);
        if (given.chain_id !== chainId) throw new Error("Sign doc chain-id mismatch");
        const key = await checkSigner(chain, signer);
        if (key.algo) throw new Error(POST_QUANTUM_DIRECT_ONLY);
        const doc = aminoWithFee(chain, signer, given, options);
        const ledger = key.type === "ledger" ? { hdAccount: key.hdAccount, hdIndex: key.hdIndex, prefix: chain.bech32Config.bech32PrefixAccAddr } : undefined;
        const result = await requestApproval({
          type: "sign",
          origin,
          chainId,
          chainName: chain.chainName,
          signer,
          mode: "amino",
          ...aminoApproval(doc),
          ledger,
          signDoc: ledger ? doc : undefined,
        }, requester);
        await assertStillGranted(origin, chainId);
        await touch();
        if (ledger) return ledgerSignature(key, doc, result);
        return (await keyring.getAminoSigner(key.id, chain)).signAmino(signer, doc);
      }
      case "signArbitrary": {
        const [chainId, signer, data] = params as [string, string, { text?: string; b64?: string }];
        const chain = await requirePermission(origin, chainId, requester);
        const key = await checkSigner(chain, signer);
        if (key.algo) throw new Error(POST_QUANTUM_DIRECT_ONLY);
        const hasText = typeof data?.text === "string";
        const hasB64 = typeof data?.b64 === "string";
        if (hasText === hasB64) throw new Error("signArbitrary needs exactly one of text or b64");
        const bytes = hasB64 ? b64decode(data.b64!) : new TextEncoder().encode(data.text!);
        // The approval shows only what is derived from the bytes being signed.
        const shown = hasText ? data.text! : `0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
        const doc: StdSignDoc = {
          chain_id: "",
          account_number: "0",
          sequence: "0",
          fee: { gas: "0", amount: [] },
          msgs: [{ type: "sign/MsgSignData", value: { signer, data: b64encode(bytes) } }],
          memo: "",
        };
        const ledger = key.type === "ledger" ? { hdAccount: key.hdAccount, hdIndex: key.hdIndex, prefix: chain.bech32Config.bech32PrefixAccAddr } : undefined;
        const result = await requestApproval({
          type: "sign",
          origin,
          chainId,
          chainName: chain.chainName,
          signer,
          mode: "arbitrary",
          messages: [],
          json: JSON.stringify(doc, null, 2),
          memo: "",
          data: shown,
          ledger,
          signDoc: ledger ? doc : undefined,
        }, requester);
        await assertStillGranted(origin, chainId);
        await touch();
        if (ledger) return (await ledgerSignature(key, doc, result)).signature;
        return (await (await keyring.getAminoSigner(key.id, chain)).signAmino(signer, doc)).signature;
      }
      case "experimentalSuggestChain": {
        const chain = withoutSiteClaims(validateChainInfo(params[0]));
        if (BUILTIN_CHAIN_IDS.has(chain.chainId)) return null;
        const stored = (await customChains()).find((c) => c.chainId === chain.chainId);
        if (stored && (await getPermissions())[origin]?.includes(chain.chainId)) return null;
        assertSameDecimals(chain);
        // Answering differently for a stored chain would tell any site which chains were added.
        await ensureUnlocked(origin, requester);
        await requestApproval({ type: "suggest-chain", origin, chain: stored ?? chain }, requester);
        // Another site's suggestion may have been approved while this one waited.
        if (!(await customChains()).some((c) => c.chainId === chain.chainId)) await saveCustomChain(chain);
        return null;
      }
      case "getChainInfosWithoutEndpoints": {
        const granted = (await getPermissions())[origin] ?? [];
        const visible = [...BUILTIN_CHAINS, ...(await customChains()).filter((c) => granted.includes(c.chainId))];
        return visible.map((c) => ({ ...c, rpc: undefined, rest: undefined, rpcFallbacks: undefined, restFallbacks: undefined }));
      }
      default:
        throw new Error(`Method not supported: ${method}`);
    }
  }

  async function status(): Promise<WalletStatus> {
    const s = await keyring.status();
    const selected = await local.get<string>("selected-key");
    return { ...s, selectedKeyId: s.keys.some((k) => k.id === selected) ? selected! : (s.keys[0]?.id ?? null) };
  }

  async function handleUi(req: UiRequest): Promise<unknown> {
    switch (req.type) {
      case "status":
        return status();
      case "activity":
        // Activity can't revive a session whose time is already up.
        await checkAutoLock();
        if (await keyring.isUnlocked()) await touch();
        return null;
      case "create": {
        // Before the keyring reports unlocked, so a concurrent request can't see a stale time and lock it.
        await touch();
        const meta = await keyring.create(req.password, req.key);
        await local.set("selected-key", meta.id);
        return meta;
      }
      case "unlock":
        await touch();
        await keyring.unlock(req.password);
        await broadcastKeystoreChange();
        return null;
      case "lock":
        await lock();
        return null;
      case "addKey": {
        const meta = await keyring.addKey(req.key);
        await local.set("selected-key", meta.id);
        await broadcastKeystoreChange();
        return meta;
      }
      case "renameKey":
        await keyring.renameKey(req.id, req.name);
        await broadcastKeystoreChange();
        return null;
      case "markBackedUp":
        return keyring.markBackedUp(req.id);
      case "removeKey":
        await keyring.removeKey(req.id, req.password);
        await broadcastKeystoreChange();
        return null;
      case "revealSecret":
        return keyring.revealSecret(req.id, req.password);
      case "exportKeys":
        return keyring.exportKeys(req.password);
      case "importKeys": {
        const r = await keyring.importKeys(req.keys);
        if (r.added.length) await broadcastKeystoreChange();
        return r;
      }
      case "pendingBackupSecret":
        return keyring.pendingBackupSecret(req.id, req.password);
      case "changePassword":
        return keyring.changePassword(req.oldPassword, req.newPassword);
      case "verifyPassword":
        return keyring.verifyPassword(req.password);
      case "reset":
        if ((await keyring.isUnlocked()) && !(await keyring.verifyPassword(req.password))) throw new WrongPasswordError();
        await keyring.reset();
        // Answering one of these later would apply it to whatever wallet exists by then.
        for (const [id, p] of pending) {
          pending.delete(id);
          p.reject(new UserRejectedError());
          if (p.handle !== undefined) platform.closeApproval(p.handle);
        }
        await local.remove("selected-key");
        await changePermissions((perms) => {
          resetNotice = { origins: new Set(Object.keys(perms)), until: Date.now() + RESET_NOTICE_MS };
          for (const origin of Object.keys(perms)) delete perms[origin];
        });
        await local.remove("permissions");
        await broadcastKeystoreChange();
        return null;
      case "selectKey":
        if (!(await keyring.listKeys()).some((k) => k.id === req.id)) throw new Error("Account not found");
        await local.set("selected-key", req.id);
        await broadcastKeystoreChange();
        return null;
      case "mlDsa65Chains": {
        const chains = req.chains.slice(0, 64).map((c) => validateChainInfo(c));
        const resolved = await Promise.all(chains.map((c) => mlDsa65.resolve(c)));
        return resolved.filter(mlDsa65SupportsChain).map((c) => c.chainId);
      }
      case "getAccount": {
        const chain = await chainForKeyId(req.keyId, validateChainInfo(req.chain));
        const a = await keyring.getAccount(req.keyId, chain);
        return { address: a.address, algo: a.algo, pubkey: b64encode(a.pubkey) };
      }
      case "signDirect": {
        const chain = await chainForKeyId(req.keyId, validateChainInfo(req.chain));
        const wallet = await keyring.getDirectSigner(req.keyId, chain);
        await touch();
        const res = await wallet.signDirect(
          req.signerAddress,
          SignDoc.fromPartial({
            bodyBytes: b64decode(req.signDoc.bodyBytes),
            authInfoBytes: b64decode(req.signDoc.authInfoBytes),
            chainId: req.signDoc.chainId,
            accountNumber: BigInt(req.signDoc.accountNumber),
          }),
        );
        return {
          signed: {
            bodyBytes: b64encode(res.signed.bodyBytes),
            authInfoBytes: b64encode(res.signed.authInfoBytes),
            chainId: res.signed.chainId,
            accountNumber: res.signed.accountNumber.toString(),
          },
          signature: res.signature,
        };
      }
      case "getApproval": {
        const p = pending.get(req.id);
        if (!p) throw new Error("This request has expired");
        return p.approval;
      }
      case "resolveApproval":
        if (req.approved && pending.get(req.id)?.approval.type === "unlock" && !(await keyring.isUnlocked())) {
          throw new KeyringLockedError();
        }
        settleApproval(req.id, req.approved, req.result);
        return null;
      case "listPermissions":
        return getPermissions();
      case "revokePermission":
        cancelPending((a) => a.origin === req.origin);
        await changePermissions((perms) => {
          delete perms[req.origin];
        });
        return null;
    }
  }

  function errorCode(e: unknown): string | undefined {
    if (e instanceof WrongPasswordError) return "wrong-password";
    if (e instanceof UnlockThrottledError) return `throttled:${e.retryInMs}`;
    if (e instanceof KeyringLockedError) return "locked";
    return undefined;
  }

  return { handleUi, handleProvider, errorCode, checkAutoLock, approvalClosed, requesterGone, mayReceiveKeystoreEvents };
}

export type WalletCore = ReturnType<typeof createWalletCore>;
