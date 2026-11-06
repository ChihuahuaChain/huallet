// Payment requests shared by QR codes and NFC:
//   cosmos:<bech32 address>?amount=1.5&denom=uhuahua&memo=...&chain_id=chihuahua-1
// Amount is in display units of `denom`. Parsing also takes a bare address
// or any "<scheme>:<address>?..." form, since other wallets' QR codes vary.

import { fromBech32 } from "@cosmjs/encoding";
import type { ChainInfo } from "./chains/types";

export interface PaymentRequest {
  address: string;
  prefix: string;
  amount?: string;
  denom?: string;
  memo?: string;
  chainId?: string;
}

export function buildPaymentUri(r: Omit<PaymentRequest, "prefix">): string {
  const q = new URLSearchParams();
  if (r.amount) q.set("amount", r.amount);
  if (r.denom) q.set("denom", r.denom);
  if (r.memo) q.set("memo", r.memo);
  if (r.chainId) q.set("chain_id", r.chainId);
  const qs = q.toString();
  return `cosmos:${r.address}${qs ? `?${qs}` : ""}`;
}

function bech32Prefix(address: string): string | null {
  try {
    const { prefix, data } = fromBech32(address);
    return data.length === 20 || data.length === 32 ? prefix : null;
  } catch {
    return null;
  }
}

/** A payment request from scanned or tapped text, or null if it has no address. */
export function parsePaymentRequest(input: string): PaymentRequest | null {
  const text = input.trim();
  if (!text) return null;

  let address = text;
  let query = "";
  const q = text.indexOf("?");
  if (q >= 0) {
    address = text.slice(0, q);
    query = text.slice(q + 1);
  }
  // Strip a scheme ("cosmos:", "chihuahua:", "https://host/path/") down to the last segment.
  address = address.replace(/^[a-z][a-z0-9+.-]*:(\/\/)?/i, "").split("/").pop() ?? "";
  const params = new URLSearchParams(query);
  if (!bech32Prefix(address) && params.get("to")) address = params.get("to")!;

  const prefix = bech32Prefix(address);
  if (!prefix) return null;
  const amount = params.get("amount") ?? undefined;
  return {
    address,
    prefix,
    amount: amount && /^\d+(\.\d+)?$/.test(amount) ? amount : undefined,
    denom: params.get("denom") ?? undefined,
    memo: params.get("memo") ?? undefined,
    chainId: params.get("chain_id") ?? undefined,
  };
}

export type RequestChain = { kind: "current" } | { kind: "switch"; chain: ChainInfo } | { kind: "mismatch" } | { kind: "unknown" };

/** Which chain a request can be filled in on. A named chain id must fit the address, whatever the current chain is. */
export function requestChain(r: PaymentRequest, current: ChainInfo, enabled: ChainInfo[]): RequestChain {
  const fits = (c: ChainInfo) => c.bech32Config.bech32PrefixAccAddr === r.prefix;
  if (r.chainId) {
    const named = r.chainId === current.chainId ? current : enabled.find((c) => c.chainId === r.chainId);
    if (!named || !fits(named)) return { kind: "mismatch" };
    return named === current ? { kind: "current" } : { kind: "switch", chain: named };
  }
  if (fits(current)) return { kind: "current" };
  const byPrefix = enabled.find(fits);
  return byPrefix ? { kind: "switch", chain: byPrefix } : { kind: "unknown" };
}

/** A send form after its token list or chain changed: an amount only has meaning in its token, so it never carries over. */
export function reselectToken(options: { key: string }[], tokenKey: string, chainChanged = false): { tokenKey?: string; clearAmount: boolean } {
  const replaced = options.length > 0 && !options.some((o) => o.key === tokenKey);
  return { tokenKey: replaced ? options[0].key : undefined, clearAmount: chainChanged || (replaced && !!tokenKey) };
}
