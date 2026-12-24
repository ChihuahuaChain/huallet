import { BUILTIN_CHAINS, CHIHUAHUA_CHAIN_ID } from "@/lib/chains/builtin";
import type { ExportedKey, ImportResult, KeyMeta, NewKey } from "@/lib/keyring/keyring";
import { biometric } from "@/lib/biometric";
import type { ChainInfo } from "@/lib/chains/types";
import { clearAllStorage } from "@/lib/kv";
import { useKeyring } from "../state/keyringStore";
import { bg } from "./background";

const refresh = () => useKeyring.getState().refresh();

async function after<T>(p: Promise<T>): Promise<T> {
  const r = await p;
  await refresh();
  return r;
}

export const keyring = {
  create: (password: string, key: NewKey) => after(bg<KeyMeta>({ type: "create", password, key })),
  unlock: (password: string) => after(bg({ type: "unlock", password })),
  lock: () => after(bg({ type: "lock" })),
  addKey: (key: NewKey) => after(bg<KeyMeta>({ type: "addKey", key })),
  renameKey: (id: string, name: string) => after(bg({ type: "renameKey", id, name })),
  markBackedUp: (id: string) => after(bg({ type: "markBackedUp", id })),
  removeKey: (id: string, password: string) => after(bg({ type: "removeKey", id, password })),
  revealSecret: (id: string, password: string) => bg<string>({ type: "revealSecret", id, password }),
  /** Ids of the given chains that accept post-quantum (ML-DSA-65) accounts. */
  mlDsa65Chains: (chains: ChainInfo[]) => bg<string[]>({ type: "mlDsa65Chains", chains }),
  /**
   * Whether Huallet offers post-quantum accounts yet: only once Chihuahua itself accepts them. It is
   * asked of the built-in endpoints, so neither another chain nor an edited node brings the offer forward.
   */
  postQuantumOffered: async () => (await keyring.mlDsa65Chains(BUILTIN_CHAINS.filter((c) => c.chainId === CHIHUAHUA_CHAIN_ID))).length > 0,
  exportKeys: (password: string) => bg<ExportedKey[]>({ type: "exportKeys", password }),
  importKeys: (keys: NewKey[]) => after(bg<ImportResult>({ type: "importKeys", keys })),
  /** First run from a transfer: the wallet is created with the first account, the rest follow. */
  createWithKeys: async (password: string, keys: NewKey[]) => {
    await bg<KeyMeta>({ type: "create", password, key: keys[0] });
    const refused = keys.length > 1 ? (await bg<ImportResult>({ type: "importKeys", keys: keys.slice(1) })).refused : [];
    await refresh();
    return { refused };
  },
  pendingBackupSecret: (id: string, password: string) => bg<string>({ type: "pendingBackupSecret", id, password }),
  changePassword: async (oldPassword: string, newPassword: string) => {
    await bg({ type: "changePassword", oldPassword, newPassword });
    // The stored password is stale now; the user turns biometrics on again.
    await biometric()?.disable();
  },
  verifyPassword: (password: string) => bg<boolean>({ type: "verifyPassword", password }),
  reset: async (password = "") => {
    await bg({ type: "reset", password });
    await biometric()?.disable();
    await clearAllStorage();
    window.location.reload();
  },
};
