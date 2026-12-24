// Which chains accept ML-DSA-65 account keys.
//
// Support is read from the chain itself: Cosmos SDK 0.55 and later publish the gas cost of an
// ML-DSA-65 signature check in the auth parameters. A chain description never carries the feature
// on its own word, since a post-quantum address shown for a chain that cannot verify its
// signatures could receive funds nothing can spend.

import type { KV } from "../kv";
import { restGet } from "../cosmos/rest";
import { ML_DSA_65_FEATURE } from "../keyring/keyring";
import type { ChainInfo } from "./types";

const CACHE_KEY = "ml-dsa-65-support";
/** A chain does not lose the key type once it has it; the answer is still refreshed now and then. */
const SUPPORTED_TTL_MS = 7 * 24 * 60 * 60_000;
/** A chain that lacks it may gain it at its next upgrade. */
const UNSUPPORTED_TTL_MS = 10 * 60_000;

type Cache = Record<string, { ok: boolean; at: number }>;

/** The chain with the feature set from what was detected, whatever its description claimed. */
export function withMlDsa65(chain: ChainInfo, supported: boolean): ChainInfo {
  const features = (chain.features ?? []).filter((f) => f !== ML_DSA_65_FEATURE);
  return { ...chain, features: supported ? [...features, ML_DSA_65_FEATURE] : features };
}

export async function detectMlDsa65(chain: ChainInfo): Promise<boolean> {
  const r = await restGet<{ params?: { sig_verify_cost_mldsa65?: unknown } }>(chain, "/cosmos/auth/v1beta1/params");
  const cost = r.params?.sig_verify_cost_mldsa65;
  return typeof cost === "string" && /^[1-9]\d*$/.test(cost);
}

export function createMlDsa65Support(local: KV, detect: (chain: ChainInfo) => Promise<boolean> = detectMlDsa65, now: () => number = Date.now) {
  const pending = new Map<string, Promise<boolean>>();
  // The endpoints are part of the question: an answer for other endpoints is not reused.
  const idOf = (chain: ChainInfo) => `${chain.chainId}|${chain.rest}`;

  async function supports(chain: ChainInfo): Promise<boolean> {
    const id = idOf(chain);
    const hit = ((await local.get<Cache>(CACHE_KEY)) ?? {})[id];
    if (hit && now() - hit.at < (hit.ok ? SUPPORTED_TTL_MS : UNSUPPORTED_TTL_MS)) return hit.ok;
    let p = pending.get(id);
    if (!p) {
      p = (async () => {
        let ok: boolean;
        try {
          ok = await detect(chain);
        } catch {
          // Unreachable: the last answer stands, since support is never withdrawn, and it is asked again next time.
          return hit?.ok ?? false;
        }
        const cache = (await local.get<Cache>(CACHE_KEY)) ?? {};
        cache[id] = { ok, at: now() };
        await local.set(CACHE_KEY, cache);
        return ok;
      })().finally(() => pending.delete(id));
      pending.set(id, p);
    }
    return p;
  }

  return {
    supports,
    /** The chain as a post-quantum account may use it. */
    resolve: async (chain: ChainInfo) => withMlDsa65(chain, await supports(chain)),
  };
}
