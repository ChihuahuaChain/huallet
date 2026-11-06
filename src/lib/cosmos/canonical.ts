import { BinaryReader } from "cosmjs-types/binary";
import { GenericAuthorization } from "cosmjs-types/cosmos/authz/v1beta1/authz";
import { SendAuthorization } from "cosmjs-types/cosmos/bank/v1beta1/authz";
import { StakeAuthorization } from "cosmjs-types/cosmos/staking/v1beta1/authz";
import { AuthInfo, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import type { Any } from "cosmjs-types/google/protobuf/any";
import { registry } from "./tx";

const LEN = 2;
const TX_BODY_MEMO = 2;

interface WireField {
  wire: number;
  value: Uint8Array;
}

function parseFields(bytes: Uint8Array): Map<number, WireField[]> {
  const reader = new BinaryReader(bytes);
  const fields = new Map<number, WireField[]>();
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const wire = tag & 7;
    let value: Uint8Array;
    if (wire === LEN) {
      value = reader.bytes();
    } else {
      const start = reader.pos;
      reader.skipType(wire);
      value = bytes.slice(start, reader.pos);
    }
    fields.set(tag >>> 3, [...(fields.get(tag >>> 3) ?? []), { wire, value }]);
  }
  return fields;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
/** An explicit default value: encoders differ on writing these, and they mean the same either way. */
const isDefault = (f: WireField) => (f.wire === LEN ? f.value.length === 0 : f.value.every((b) => b === 0));

function isText(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether `decoded`, the re-encoding of what the wallet decoded from `original`, still holds every
 * value of `original`. Field order and explicit defaults may differ; a dropped copy or value may not.
 */
function keepsEveryValue(original: Uint8Array, decoded: Uint8Array): boolean {
  if (sameBytes(original, decoded)) return true;
  let a: Map<number, WireField[]>;
  let b: Map<number, WireField[]>;
  try {
    a = parseFields(original);
    b = parseFields(decoded);
  } catch {
    return false;
  }
  for (const [n, fields] of a) {
    const kept = b.get(n) ?? [];
    if (kept.length === 0) {
      if (fields.length > 1 || !isDefault(fields[0])) return false;
      continue;
    }
    if (kept.length !== fields.length) return false;
    for (let i = 0; i < fields.length; i++) {
      if (sameBytes(fields[i].value, kept[i].value)) continue;
      if (fields[i].wire !== LEN) return false;
      // Text the decoder repaired, not a message it normalized, even if its bytes happen to parse as one.
      if (isText(kept[i].value) && !isText(fields[i].value)) return false;
      if (!keepsEveryValue(fields[i].value, kept[i].value)) return false;
    }
  }
  for (const [n, fields] of b) {
    if (!a.has(n) && !fields.every(isDefault)) return false;
  }
  return true;
}

const AUTHORIZATIONS: Record<string, { decode(b: Uint8Array): unknown; encode(m: never): { finish(): Uint8Array } }> = {
  [GenericAuthorization.typeUrl]: GenericAuthorization as never,
  [SendAuthorization.typeUrl]: SendAuthorization as never,
  [StakeAuthorization.typeUrl]: StakeAuthorization as never,
};

function isFaithfulMessage(any: Any): boolean {
  // Unregistered types show as unknown, with a warning and no decoded values to disagree with.
  if (!registry.lookupType(any.typeUrl)) return true;
  const value = registry.decode(any) as { grant?: { authorization?: Any } };
  if (!keepsEveryValue(any.value, registry.encode({ typeUrl: any.typeUrl, value }))) return false;
  const auth = any.typeUrl === "/cosmos.authz.v1beta1.MsgGrant" ? value.grant?.authorization : undefined;
  const codec = auth && AUTHORIZATIONS[auth.typeUrl];
  return !codec || keepsEveryValue(auth.value, codec.encode(codec.decode(auth.value) as never).finish());
}

/**
 * Protobuf decoders disagree on a repeated singular message field: the wallet's keeps the last
 * copy, while the chain's merges all of them. Values shown for approval would then differ from
 * what executes, so bytes holding anything the wallet's decoding dropped are never offered for signing.
 */
export function isFaithfulSignDoc(bodyBytes: Uint8Array, authInfoBytes: Uint8Array): boolean {
  try {
    const body = TxBody.decode(bodyBytes);
    if (!(parseFields(bodyBytes).get(TX_BODY_MEMO) ?? []).every((f) => isText(f.value))) return false;
    return (
      keepsEveryValue(bodyBytes, TxBody.encode(body).finish()) &&
      keepsEveryValue(authInfoBytes, AuthInfo.encode(AuthInfo.decode(authInfoBytes)).finish()) &&
      body.messages.every(isFaithfulMessage)
    );
  } catch {
    return false;
  }
}
