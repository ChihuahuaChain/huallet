import { rawSecp256k1PubkeyToRawAddress, Secp256k1HdWallet, Secp256k1Wallet, type OfflineAminoSigner } from "@cosmjs/amino";
import { Bip39, EnglishMnemonic, Random, Secp256k1, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";
import { fromBech32, fromHex, toBech32, toHex } from "@cosmjs/encoding";
import {
  DirectEthSecp256k1HdWallet,
  DirectEthSecp256k1Wallet,
  DirectSecp256k1HdWallet,
  DirectSecp256k1Wallet,
  type AccountData,
  type OfflineDirectSigner,
} from "@cosmjs/proto-signing";
import { keyAlgoOf, supportsFeature, type ChainInfo } from "../chains/types";
import { AminoEthSecp256k1Wallet } from "../crypto/ethAmino";
import { DirectMlDsa65Wallet, ML_DSA_65_ALGO, mlDsa65KeypairFromMnemonic, mlDsa65RawAddress } from "../crypto/mldsa65";
import {
  decrypt,
  decryptWithKey,
  deriveKey,
  encrypt,
  encryptWithKey,
  exportRawKey,
  importRawKey,
  isEncryptedVault,
  needsRehash,
  WrongPasswordError,
  type EncryptedVault,
  type KdfParams,
} from "../crypto/vault";
import type { KV } from "../kv";

export type KeyType = "mnemonic" | "privateKey" | "ledger";

/** Set on an account whose keys are not the chain's default: today only post-quantum ML-DSA-65. */
export type KeyAlgorithm = typeof ML_DSA_65_ALGO;

/** Chains that accept ML-DSA-65 account keys carry this feature (Cosmos SDK 0.55 and later). */
export const ML_DSA_65_FEATURE = "ml-dsa-65";

export interface KeyMeta {
  id: string;
  name: string;
  type: KeyType;
  hdAccount: number;
  hdIndex: number;
  createdAt: number;
  backedUp: boolean;
  algo?: KeyAlgorithm;
}

interface StoredKey extends KeyMeta {
  secret: string;
}

/**
 * An account as written to storage. Huallet before 1.4.0 does not know `algo` and would make a
 * classic account from `secret`, so a post-quantum phrase has a field of its own: after a downgrade
 * that account just fails to open, while its entry is kept for the next upgrade.
 */
interface SavedKey extends StoredKey {
  pqSecret?: string;
}

interface VaultPlaintext {
  keys: SavedKey[];
}

interface SessionState {
  keys: SavedKey[];
  kdf: KdfParams;
  aesKey: string;
}

interface UnlockedCache {
  keys: StoredKey[];
  kdf: KdfParams;
  aesKey: CryptoKey;
}

export interface NewKey {
  name: string;
  type: KeyType;
  secret: string;
  hdAccount?: number;
  hdIndex?: number;
  backedUp?: boolean;
  algo?: KeyAlgorithm;
}

export interface KeyringStatus {
  hasVault: boolean;
  unlocked: boolean;
  keys: KeyMeta[];
  /** Some account has no confirmed backup. Known while locked too, as of the last unlock or change. */
  backupPending: boolean;
}

export interface ImportResult {
  added: KeyMeta[];
  skipped: number;
  refused: string[];
}

/** An account with its secret, complete enough to recreate it elsewhere. */
export type ExportedKey = Required<Omit<NewKey, "algo">> & Pick<NewKey, "algo">;

const VAULT_KEY = "vault";
const THROTTLE_KEY = "unlock-throttle";
const SESSION_KEY = "session";
const BACKUP_PENDING_KEY = "backup-pending";

export class KeyringLockedError extends Error {
  constructor() {
    super("Wallet is locked");
    this.name = "KeyringLockedError";
  }
}

export class LedgerKeyError extends Error {
  constructor(message = "This is a Ledger account: sign on the device") {
    super(message);
    this.name = "LedgerKeyError";
  }
}

export class PostQuantumKeyError extends Error {
  constructor(message = "This post-quantum account cannot be used here") {
    super(message);
    this.name = "PostQuantumKeyError";
  }
}

/**
 * A post-quantum account exists only on chains that verify ML-DSA-65 signatures. Anywhere else its
 * address could receive funds that nothing can spend, so Huallet never derives it there.
 */
export function mlDsa65SupportsChain(chain: ChainInfo): boolean {
  return keyAlgoOf(chain) === "secp256k1" && supportsFeature(chain, ML_DSA_65_FEATURE);
}

/** Whether an account can hold an address and sign on a chain. */
export function keySupportsChain(key: Pick<KeyMeta, "type" | "algo">, chain: ChainInfo): boolean {
  if (key.algo === ML_DSA_65_ALGO) return mlDsa65SupportsChain(chain);
  return key.type !== "ledger" || ledgerSupportsChain(chain);
}

export const LEDGER_COIN_TYPE = 118;

/**
 * A Ledger account holds one Cosmos-app key (44'/118'/…) and uses it on every secp256k1 chain,
 * whatever that chain's registered coin type. This is the common wallet convention, so a
 * Ledger shows the same address on e.g. Secret or Provenance across wallets. The Cosmos app
 * accepts any non-reserved HRP on the 118' path. Ethermint chains need the Ethereum app.
 */
export function ledgerSupportsChain(chain: ChainInfo): boolean {
  return keyAlgoOf(chain) === "secp256k1";
}

export function isValidCompressedPubkey(hex: string): boolean {
  return /^0[23][0-9a-f]{64}$/.test(hex.trim().toLowerCase());
}

export class UnlockThrottledError extends Error {
  constructor(public readonly retryInMs: number) {
    super(`Too many attempts. Retry in ${Math.ceil(retryInMs / 1000)}s`);
    this.name = "UnlockThrottledError";
  }
}

export function generateMnemonic(words: 12 | 24 = 24): string {
  return Bip39.encode(Random.getBytes(words === 24 ? 32 : 16)).toString();
}

export function normalizeMnemonic(input: string): string {
  return input.trim().toLowerCase().split(/\s+/).join(" ");
}

export function isValidMnemonic(input: string): boolean {
  const m = normalizeMnemonic(input);
  if (![12, 15, 18, 21, 24].includes(m.split(" ").length)) return false;
  try {
    new EnglishMnemonic(m);
    return true;
  } catch {
    return false;
  }
}

export function normalizePrivateKey(input: string): string {
  return input.trim().replace(/^0x/i, "").toLowerCase();
}

export function isValidPrivateKey(input: string): boolean {
  const k = normalizePrivateKey(input);
  if (!/^[0-9a-f]{64}$/.test(k)) return false;
  try {
    Secp256k1.makeKeypair(fromHex(k));
    return true;
  } catch {
    return false;
  }
}

/** A typed account or address index; NaN unless it is plain digits up to 2^31-1. */
export function parseHdField(input: string): number {
  if (!/^\d+$/.test(input)) return NaN;
  const n = Number(input);
  return n <= 2 ** 31 - 1 ? n : NaN;
}

export function hdPathFor(coinType: number, account: number, index: number): string {
  return `m/44'/${coinType}'/${account}'/0/${index}`;
}

/** The address of an account that is not stored yet, for review before importing it. */
export async function previewAddress(k: Required<Pick<NewKey, "type" | "secret" | "hdAccount" | "hdIndex">> & Pick<NewKey, "algo">, prefix = "chihuahua"): Promise<string> {
  if (k.algo === ML_DSA_65_ALGO) {
    if (k.type !== "mnemonic") throw new PostQuantumKeyError("A post-quantum account needs a recovery phrase");
    const { publicKey } = await mlDsa65KeypairFromMnemonic(normalizeMnemonic(k.secret), hdPathFor(118, k.hdAccount, k.hdIndex));
    return toBech32(prefix, mlDsa65RawAddress(publicKey));
  }
  if (k.type === "ledger") return toBech32(prefix, rawSecp256k1PubkeyToRawAddress(fromHex(k.secret)));
  const wallet =
    k.type === "privateKey"
      ? await Secp256k1Wallet.fromKey(fromHex(k.secret), prefix)
      : await Secp256k1HdWallet.fromMnemonic(k.secret, { prefix, hdPaths: [stringToPath(hdPathFor(118, k.hdAccount, k.hdIndex))] });
  return (await wallet.getAccounts())[0].address;
}

function toMeta(k: StoredKey): KeyMeta {
  return {
    id: k.id,
    name: k.name,
    type: k.type,
    hdAccount: k.hdAccount,
    hdIndex: k.hdIndex,
    createdAt: k.createdAt,
    backedUp: k.backedUp,
    ...(k.algo ? { algo: k.algo } : {}),
  };
}

function toSaved(k: StoredKey): SavedKey {
  return k.algo ? { ...k, secret: "", pqSecret: k.secret } : k;
}

function fromSaved({ pqSecret, ...k }: SavedKey): StoredKey {
  return pqSecret ? { ...k, secret: pqSecret } : k;
}

function vaultText(keys: StoredKey[]): string {
  return JSON.stringify({ keys: keys.map(toSaved) } satisfies VaultPlaintext);
}

/** The same secret at the same path and key algorithm is the same account. */
function sameAccount(a: StoredKey, b: StoredKey): boolean {
  return a.type === b.type && a.secret === b.secret && a.hdAccount === b.hdAccount && a.hdIndex === b.hdIndex && a.algo === b.algo;
}

function toStored(k: NewKey): StoredKey {
  const secret =
    k.type === "mnemonic" ? normalizeMnemonic(k.secret) : k.type === "ledger" ? k.secret.trim().toLowerCase() : normalizePrivateKey(k.secret);
  if (k.type === "mnemonic" && !isValidMnemonic(secret)) throw new Error("Invalid recovery phrase");
  if (k.type === "privateKey" && !isValidPrivateKey(secret)) throw new Error("Invalid private key");
  if (k.type === "ledger" && !isValidCompressedPubkey(secret)) throw new Error("Invalid Ledger public key");
  if (k.algo !== undefined && k.algo !== ML_DSA_65_ALGO) throw new Error("Unknown key algorithm");
  if (k.algo && k.type !== "mnemonic") throw new PostQuantumKeyError("A post-quantum account needs a recovery phrase");
  const hdAccount = k.hdAccount ?? 0;
  const hdIndex = k.hdIndex ?? 0;
  if (!Number.isInteger(hdAccount) || hdAccount < 0 || hdAccount > 2 ** 31 - 1) throw new Error("Invalid account number");
  if (!Number.isInteger(hdIndex) || hdIndex < 0 || hdIndex > 2 ** 31 - 1) throw new Error("Invalid address index");
  return {
    id: globalThis.crypto.randomUUID(),
    name: k.name.trim().slice(0, 40) || "Account",
    type: k.type,
    secret,
    hdAccount,
    hdIndex,
    createdAt: Date.now(),
    backedUp: k.type === "ledger" ? true : (k.backedUp ?? k.type === "privateKey"),
    ...(k.algo ? { algo: k.algo } : {}),
  };
}

/** The secp256k1 public key of an account held without its phrase. */
function barePubkey(k: StoredKey): string | undefined {
  if (k.type === "ledger") return k.secret;
  if (k.type === "privateKey") return toHex(Secp256k1.compressPubkey(Secp256k1.makeKeypair(fromHex(k.secret)).pubkey));
  return undefined;
}

/** The secp256k1 public keys at a phrase's account and index, one per coin type. */
async function classicPubkeys(k: StoredKey, coinTypes: number[]): Promise<Set<string>> {
  const master = await Bip39.mnemonicToSeed(new EnglishMnemonic(k.secret));
  return new Set(
    coinTypes.map((coinType) => {
      const { privkey } = Slip10.derivePath(Slip10Curve.Secp256k1, master, stringToPath(hdPathFor(coinType, k.hdAccount, k.hdIndex)));
      const pubkey = toHex(Secp256k1.compressPubkey(Secp256k1.makeKeypair(privkey).pubkey));
      privkey.fill(0);
      return pubkey;
    }),
  );
}

/**
 * The ML-DSA-65 key at a path is generated from the secp256k1 private key at that same path. Once
 * the classic account there has signed anything its public key is on-chain, and whoever can break
 * the curve gets the private key, hence the post-quantum key too. So one phrase and path may back
 * a classic account or a post-quantum one, never both, even when the classic one is held as a
 * private key or on a Ledger.
 */
async function seedConflict(keys: StoredKey[], candidate: StoredKey, coinTypes: number[]): Promise<StoredKey | undefined> {
  const others = keys.filter((x) => x.algo !== candidate.algo);
  if (candidate.type === "mnemonic") {
    const same = others.find((x) => x.type === "mnemonic" && x.secret === candidate.secret && x.hdAccount === candidate.hdAccount && x.hdIndex === candidate.hdIndex);
    if (same || !candidate.algo) return same;
    const bare = others.filter((x) => x.type !== "mnemonic");
    if (!bare.length) return undefined;
    const pubkeys = await classicPubkeys(candidate, coinTypes);
    return bare.find((x) => pubkeys.has(barePubkey(x)!));
  }
  const pubkey = barePubkey(candidate)!;
  for (const x of others) if ((await classicPubkeys(x, coinTypes)).has(pubkey)) return x;
  return undefined;
}

async function assertNoSeedConflict(keys: StoredKey[], candidate: StoredKey, coinTypes: number[]) {
  const other = await seedConflict(keys, candidate, coinTypes);
  if (!other) return;
  throw new PostQuantumKeyError(
    candidate.algo
      ? `This recovery phrase and path are already used by the classic account "${other.name}". A post-quantum account made from them would be only as safe as that one. Use a new recovery phrase, or another address index.`
      : candidate.type === "mnemonic"
        ? `This recovery phrase and path are already used by the post-quantum account "${other.name}". A classic account made from them would weaken it. Use another address index.`
        : `This key belongs to the recovery phrase and path of the post-quantum account "${other.name}". Using it as a classic account would weaken that one.`,
  );
}

export class Keyring {
  private cache: UnlockedCache | null = null;
  private addressCache = new Map<string, Uint8Array>();
  private directCache = new Map<string, Promise<OfflineDirectSigner>>();
  private aminoCache = new Map<string, Promise<OfflineAminoSigner>>();
  private loading: Promise<UnlockedCache | null> | null = null;
  private generation = 0;
  private locking = 0;
  private attempts: Promise<unknown> = Promise.resolve();
  private additions: Promise<unknown> = Promise.resolve();

  /** `coinTypes`: those of the chains the wallet knows, where a phrase's keys are in use. */
  constructor(
    private readonly local: KV,
    private readonly session: KV,
    private readonly coinTypes: () => Promise<number[]> = async () => [],
  ) {}

  async hasVault(): Promise<boolean> {
    return isEncryptedVault(await this.local.get(VAULT_KEY));
  }

  private async load(): Promise<UnlockedCache | null> {
    if (this.cache) return this.cache;
    if (this.locking) return null;
    if (this.loading) return this.loading;
    const generation = this.generation;
    const loading: Promise<UnlockedCache | null> = (async () => {
      const s = await this.session.get<SessionState>(SESSION_KEY);
      if (!s) return null;
      const aesKey = await importRawKey(s.aesKey);
      if (generation !== this.generation) return null;
      this.cache ??= { keys: s.keys.map(fromSaved), kdf: s.kdf, aesKey };
      return this.cache;
    })().finally(() => {
      if (this.loading === loading) this.loading = null;
    });
    this.loading = loading;
    return loading;
  }

  private async saveSession() {
    const c = this.cache;
    if (!c) return;
    const aesKey = await exportRawKey(c.aesKey);
    // Locked or re-keyed meanwhile: this snapshot must not put the session back.
    if (this.cache !== c) return;
    await this.session.set(SESSION_KEY, { keys: c.keys.map(toSaved), kdf: c.kdf, aesKey } satisfies SessionState);
  }

  private async saveBackupState(keys: StoredKey[]) {
    await this.local.set(BACKUP_PENDING_KEY, keys.some((k) => !k.backedUp));
  }

  private invalidate() {
    this.generation++;
    this.loading = null;
    this.cache = null;
  }

  async isUnlocked(): Promise<boolean> {
    return (await this.load()) !== null;
  }

  async status(): Promise<KeyringStatus> {
    const c = await this.load();
    return {
      hasVault: await this.hasVault(),
      unlocked: !!c,
      keys: c ? c.keys.map(toMeta) : [],
      backupPending: c ? c.keys.some((k) => !k.backedUp) : (await this.local.get(BACKUP_PENDING_KEY)) === true,
    };
  }

  async listKeys(): Promise<KeyMeta[]> {
    return (await this.load())?.keys.map(toMeta) ?? [];
  }

  private async requireUnlocked() {
    const c = await this.load();
    if (!c) throw new KeyringLockedError();
    return c;
  }

  private async persist() {
    const c = await this.requireUnlocked();
    await this.local.set(VAULT_KEY, await encryptWithKey(c.aesKey, c.kdf, vaultText(c.keys)));
    await this.saveBackupState(c.keys);
    await this.saveSession();
  }

  private async setUnlocked(keys: StoredKey[], kdf: KdfParams, aesKey: CryptoKey) {
    this.cache = { keys, kdf, aesKey };
    await this.saveBackupState(keys);
    await this.saveSession();
  }

  async create(password: string, first: NewKey): Promise<KeyMeta> {
    if (await this.hasVault()) throw new Error("A wallet already exists on this device");
    const stored = toStored(first);
    const { vault, key } = await encrypt(password, vaultText([stored]), true);
    await this.local.set(VAULT_KEY, vault);
    await this.setUnlocked([stored], vault.kdf, key);
    return toMeta(stored);
  }

  /**
   * Runs one password check under the shared throttle. Checks run one at a time, so parallel
   * guesses each count; a correct password clears the counter, so typos never add up over time.
   */
  private passwordAttempt<T>(attempt: () => Promise<T>): Promise<T> {
    const run = this.attempts.then(async () => {
      const throttle = (await this.local.get<{ failures: number; until: number }>(THROTTLE_KEY)) ?? { failures: 0, until: 0 };
      const wait = throttle.until - Date.now();
      if (wait > 0) throw new UnlockThrottledError(wait);
      let result: T;
      try {
        result = await attempt();
      } catch (e) {
        if (e instanceof WrongPasswordError) {
          const failures = throttle.failures + 1;
          const delay = failures < 3 ? 0 : Math.min(1000 * 2 ** (failures - 2), 5 * 60_000);
          await this.local.set(THROTTLE_KEY, { failures, until: Date.now() + delay });
        }
        throw e;
      }
      await this.local.remove(THROTTLE_KEY);
      return result;
    });
    this.attempts = run.catch(() => undefined);
    return run;
  }

  async unlock(password: string): Promise<void> {
    await this.passwordAttempt(async () => {
      const vault = await this.local.get<EncryptedVault>(VAULT_KEY);
      if (!isEncryptedVault(vault)) throw new Error("No wallet found");
      const { plaintext, key } = await decrypt(password, vault, true);
      const saved = (JSON.parse(plaintext) as VaultPlaintext).keys;
      const keys = saved.map(fromSaved);
      if (needsRehash(vault)) {
        const fresh = await encrypt(password, vaultText(keys), true);
        await this.local.set(VAULT_KEY, fresh.vault);
        await this.setUnlocked(keys, fresh.vault.kdf, fresh.key);
      } else {
        // Written by a 1.4.0 development build, with the phrase where older versions read it.
        if (saved.some((k) => k.algo && k.secret)) await this.local.set(VAULT_KEY, await encryptWithKey(key, vault.kdf, vaultText(keys)));
        await this.setUnlocked(keys, vault.kdf, key);
      }
    });
  }

  async lock(): Promise<void> {
    this.locking++;
    this.invalidate();
    this.addressCache.clear();
    this.directCache.clear();
    this.aminoCache.clear();
    try {
      await this.session.remove(SESSION_KEY);
    } finally {
      this.locking--;
      this.invalidate();
    }
  }

  /** False for a wrong password or no wallet; throws UnlockThrottledError during a wait. */
  async verifyPassword(password: string): Promise<boolean> {
    try {
      return await this.passwordAttempt(async () => {
        const vault = await this.local.get<EncryptedVault>(VAULT_KEY);
        if (!isEncryptedVault(vault)) return false;
        await decryptWithKey(await deriveKey(password, vault.kdf), vault);
        return true;
      });
    } catch (e) {
      if (e instanceof UnlockThrottledError) throw e;
      return false;
    }
  }

  private async requirePassword(password: string) {
    if (!(await this.verifyPassword(password))) throw new WrongPasswordError();
  }

  async reset(): Promise<void> {
    await this.attempts;
    await this.local.remove(VAULT_KEY);
    await this.local.remove(THROTTLE_KEY);
    await this.local.remove(BACKUP_PENDING_KEY);
    await this.lock();
  }

  /** Accounts are added one at a time: the check against the others takes a while, and none may slip in meanwhile. */
  private addition<T>(add: (c: UnlockedCache, assertAllowed: (keys: StoredKey[], candidate: StoredKey) => Promise<void>) => Promise<T>): Promise<T> {
    const run = this.additions.then(async () => {
      const c = await this.requireUnlocked();
      // A chain may claim a coin type no path can hold; it has no keys to compare.
      const coinTypes = [...new Set([LEDGER_COIN_TYPE, ...(await this.coinTypes())])].filter((n) => n < 2 ** 31);
      return add(c, async (keys, candidate) => {
        await assertNoSeedConflict(keys, candidate, coinTypes);
        // Locked or replaced by another wallet during the check.
        if (this.cache !== c) throw new KeyringLockedError();
      });
    });
    this.additions = run.catch(() => undefined);
    return run;
  }

  addKey(k: NewKey): Promise<KeyMeta> {
    return this.addition(async (c, assertAllowed) => {
      const stored = toStored(k);
      const dup = c.keys.find((x) => sameAccount(x, stored));
      if (dup) throw new Error(`This account is already imported as "${dup.name}"`);
      await assertAllowed(c.keys, stored);
      c.keys.push(stored);
      await this.persist();
      return toMeta(stored);
    });
  }

  /** Every account with its secret, for moving them to another device. Needs the password. */
  async exportKeys(password: string): Promise<ExportedKey[]> {
    const c = await this.requireUnlocked();
    await this.requirePassword(password);
    return c.keys.map((k) => ({ name: k.name, type: k.type, secret: k.secret, hdAccount: k.hdAccount, hdIndex: k.hdIndex, backedUp: k.backedUp, ...(k.algo ? { algo: k.algo } : {}) }));
  }

  /**
   * Adds several accounts at once; ones already present are skipped, not errors. `refused` names those
   * left out because their phrase and path back an account of the other kind.
   */
  importKeys(keys: NewKey[]): Promise<ImportResult> {
    return this.addition(async (c, assertAllowed) => {
      const added: StoredKey[] = [];
      const refused: string[] = [];
      let skipped = 0;
      for (const k of keys) {
        const stored = toStored(k);
        const dup = [...c.keys, ...added].some((x) => sameAccount(x, stored));
        if (dup) {
          skipped++;
          continue;
        }
        try {
          await assertAllowed([...c.keys, ...added], stored);
        } catch (e) {
          if (!(e instanceof PostQuantumKeyError)) throw e;
          refused.push(stored.name);
          continue;
        }
        added.push(stored);
      }
      if (added.length) {
        c.keys.push(...added);
        try {
          await this.persist();
        } catch (e) {
          c.keys = c.keys.filter((k) => !added.includes(k));
          throw e;
        }
      }
      return { added: added.map(toMeta), skipped, refused };
    });
  }

  async renameKey(id: string, name: string): Promise<void> {
    const k = (await this.requireUnlocked()).keys.find((x) => x.id === id);
    if (!k) throw new Error("Account not found");
    k.name = name.trim().slice(0, 40) || k.name;
    await this.persist();
  }

  async markBackedUp(id: string): Promise<void> {
    const k = (await this.requireUnlocked()).keys.find((x) => x.id === id);
    if (!k) return;
    k.backedUp = true;
    await this.persist();
  }

  async removeKey(id: string, password: string): Promise<void> {
    const c = await this.requireUnlocked();
    await this.requirePassword(password);
    if (c.keys.length <= 1) throw new Error("You can't remove the last account. Reset the wallet instead.");
    c.keys = c.keys.filter((k) => k.id !== id);
    for (const m of [this.addressCache, this.directCache, this.aminoCache] as Map<string, unknown>[]) {
      for (const key of [...m.keys()]) if (key.startsWith(`${id}|`)) m.delete(key);
    }
    await this.persist();
  }

  async revealSecret(id: string, password: string): Promise<string> {
    const c = await this.requireUnlocked();
    await this.requirePassword(password);
    const k = c.keys.find((x) => x.id === id);
    if (!k) throw new Error("Account not found");
    if (k.type === "ledger") throw new LedgerKeyError("Ledger accounts have no secret stored in Huallet");
    return k.secret;
  }

  async pendingBackupSecret(id: string, password: string): Promise<string> {
    const c = await this.requireUnlocked();
    await this.requirePassword(password);
    const k = c.keys.find((x) => x.id === id);
    if (!k || k.backedUp || k.type !== "mnemonic") throw new Error("Not available");
    return k.secret;
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    const c = await this.requireUnlocked();
    await this.requirePassword(oldPassword);
    const { vault, key } = await encrypt(newPassword, vaultText(c.keys), true);
    await this.local.set(VAULT_KEY, vault);
    await this.setUnlocked(c.keys, vault.kdf, key);
  }

  private async stored(keyId: string): Promise<StoredKey> {
    const k = (await this.requireUnlocked()).keys.find((x) => x.id === keyId);
    if (!k) throw new Error("Account not found");
    return k;
  }

  /** Checked on every use, ahead of any cache: whether a chain qualifies can change between calls. */
  private async assertUsableOn(keyId: string, chain: ChainInfo): Promise<void> {
    const k = await this.stored(keyId);
    if (k.algo === ML_DSA_65_ALGO && !mlDsa65SupportsChain(chain)) {
      throw new PostQuantumKeyError(`${chain.chainName} does not accept post-quantum accounts`);
    }
  }

  async getDirectSigner(keyId: string, chain: ChainInfo): Promise<OfflineDirectSigner> {
    await this.assertUsableOn(keyId, chain);
    return this.cachedDirectSigner(keyId, chain);
  }

  private cachedDirectSigner(keyId: string, chain: ChainInfo): Promise<OfflineDirectSigner> {
    const cacheKey = `${keyId}|${chain.chainId}|${chain.bip44.coinType}|${chain.bech32Config.bech32PrefixAccAddr}|${keyAlgoOf(chain)}`;
    let p = this.directCache.get(cacheKey);
    if (!p) {
      p = (async () => {
        const k = await this.stored(keyId);
        if (k.type === "ledger") throw new LedgerKeyError();
        const prefix = chain.bech32Config.bech32PrefixAccAddr;
        if (k.algo === ML_DSA_65_ALGO) {
          return DirectMlDsa65Wallet.fromMnemonic(k.secret, { prefix, hdPath: hdPathFor(chain.bip44.coinType, k.hdAccount, k.hdIndex) });
        }
        const eth = keyAlgoOf(chain) === "ethsecp256k1";
        if (k.type === "privateKey") {
          const pk = fromHex(k.secret);
          return eth ? DirectEthSecp256k1Wallet.fromKey(pk, prefix) : DirectSecp256k1Wallet.fromKey(pk, prefix);
        }
        const hdPaths = [stringToPath(hdPathFor(chain.bip44.coinType, k.hdAccount, k.hdIndex))];
        return eth
          ? DirectEthSecp256k1HdWallet.fromMnemonic(k.secret, { prefix, hdPaths })
          : DirectSecp256k1HdWallet.fromMnemonic(k.secret, { prefix, hdPaths });
      })();
      this.directCache.set(cacheKey, p);
      p.catch(() => this.directCache.delete(cacheKey));
    }
    return p;
  }

  getAminoSigner(keyId: string, chain: ChainInfo): Promise<OfflineAminoSigner> {
    const cacheKey = `${keyId}|${chain.chainId}|${chain.bip44.coinType}|${chain.bech32Config.bech32PrefixAccAddr}|${keyAlgoOf(chain)}`;
    let p = this.aminoCache.get(cacheKey);
    if (!p) {
      p = (async () => {
        const k = await this.stored(keyId);
        if (k.type === "ledger") throw new LedgerKeyError();
        if (k.algo === ML_DSA_65_ALGO) throw new PostQuantumKeyError("Post-quantum accounts sign direct transactions only");
        const prefix = chain.bech32Config.bech32PrefixAccAddr;
        const eth = keyAlgoOf(chain) === "ethsecp256k1";
        if (k.type === "privateKey") {
          const pk = fromHex(k.secret);
          return eth ? new AminoEthSecp256k1Wallet(pk, prefix) : Secp256k1Wallet.fromKey(pk, prefix);
        }
        const hdPath = hdPathFor(chain.bip44.coinType, k.hdAccount, k.hdIndex);
        return eth ? AminoEthSecp256k1Wallet.fromMnemonic(k.secret, { prefix, hdPath }) : Secp256k1HdWallet.fromMnemonic(k.secret, { prefix, hdPaths: [stringToPath(hdPath)] });
      })();
      this.aminoCache.set(cacheKey, p);
      p.catch(() => this.aminoCache.delete(cacheKey));
    }
    return p;
  }

  async getAccount(keyId: string, chain: ChainInfo): Promise<AccountData> {
    const k = await this.stored(keyId);
    if (k.type === "ledger") {
      if (!ledgerSupportsChain(chain)) {
        throw new LedgerKeyError(`${chain.chainName} uses Ethereum-style keys, which the Ledger Cosmos app does not support`);
      }
      const pubkey = fromHex(k.secret);
      return { address: toBech32(chain.bech32Config.bech32PrefixAccAddr, rawSecp256k1PubkeyToRawAddress(pubkey)), algo: "secp256k1", pubkey };
    }
    const [account] = await (await this.getDirectSigner(keyId, chain)).getAccounts();
    return account;
  }

  async ledgerPubkey(keyId: string): Promise<string | undefined> {
    const k = await this.stored(keyId);
    return k.type === "ledger" ? toHex(fromHex(k.secret)) : undefined;
  }

  async getAddress(keyId: string, chain: ChainInfo): Promise<string> {
    const cacheKey = `${keyId}|${chain.bip44.coinType}|${keyAlgoOf(chain)}`;
    const k = await this.stored(keyId);
    // Never from the cache: support is decided per chain, not per coin type.
    if (k.type === "ledger" || k.algo === ML_DSA_65_ALGO) return (await this.getAccount(keyId, chain)).address;
    let data = this.addressCache.get(cacheKey);
    if (!data) {
      data = fromBech32((await this.getAccount(keyId, chain)).address).data;
      this.addressCache.set(cacheKey, data);
    }
    return toBech32(chain.bech32Config.bech32PrefixAccAddr, data);
  }
}
