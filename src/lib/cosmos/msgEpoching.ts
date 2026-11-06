import { createStakingAminoConverters, type AminoConverter } from "@cosmjs/stargate";
import type { EncodeObject, GeneratedType } from "@cosmjs/proto-signing";
import { BinaryReader, BinaryWriter } from "cosmjs-types/binary";
import { MsgBeginRedelegate, MsgDelegate, MsgUndelegate } from "cosmjs-types/cosmos/staking/v1beta1/tx";

// Babylon has no x/staking message handlers: staking changes go through x/epoching, which wraps
// the standard message and queues it until the epoch ends.

const STAKING_DELEGATE = "/cosmos.staking.v1beta1.MsgDelegate";
const STAKING_UNDELEGATE = "/cosmos.staking.v1beta1.MsgUndelegate";
const STAKING_REDELEGATE = "/cosmos.staking.v1beta1.MsgBeginRedelegate";

export const WRAPPED_DELEGATE = "/babylon.epoching.v1.MsgWrappedDelegate";
export const WRAPPED_UNDELEGATE = "/babylon.epoching.v1.MsgWrappedUndelegate";
export const WRAPPED_REDELEGATE = "/babylon.epoching.v1.MsgWrappedBeginRedelegate";

const WRAPPED_BY_STAKING: Record<string, string> = {
  [STAKING_DELEGATE]: WRAPPED_DELEGATE,
  [STAKING_UNDELEGATE]: WRAPPED_UNDELEGATE,
  [STAKING_REDELEGATE]: WRAPPED_REDELEGATE,
};

const STAKING_BY_WRAPPED: Record<string, string> = Object.fromEntries(Object.entries(WRAPPED_BY_STAKING).map(([staking, wrapped]) => [wrapped, staking]));

interface InnerCodec<T> {
  encode(message: T, writer?: BinaryWriter): BinaryWriter;
  decode(input: BinaryReader | Uint8Array, length?: number): T;
  fromPartial(object: Partial<T>): T;
}

function wrappedType<T>(inner: InnerCodec<T>): GeneratedType {
  return {
    encode(message: { msg?: T }, writer: BinaryWriter = BinaryWriter.create()) {
      if (message.msg !== undefined) inner.encode(message.msg, writer.uint32(10).fork()).ldelim();
      return writer;
    },
    decode(input: BinaryReader | Uint8Array, length?: number) {
      const reader = input instanceof BinaryReader ? input : new BinaryReader(input);
      const end = length === undefined ? reader.len : reader.pos + length;
      const message: { msg?: T } = {};
      while (reader.pos < end) {
        const tag = reader.uint32();
        if (tag >>> 3 === 1) message.msg = inner.decode(reader, reader.uint32());
        else reader.skipType(tag & 7);
      }
      return message;
    },
    fromPartial(object: { msg?: Partial<T> }) {
      return { msg: object.msg === undefined ? undefined : inner.fromPartial(object.msg) };
    },
  } as unknown as GeneratedType;
}

export const epochingRegistryTypes: ReadonlyArray<[string, GeneratedType]> = [
  [WRAPPED_DELEGATE, wrappedType(MsgDelegate)],
  [WRAPPED_UNDELEGATE, wrappedType(MsgUndelegate)],
  [WRAPPED_REDELEGATE, wrappedType(MsgBeginRedelegate)],
];

/** These messages set no `amino.name`, so the SDK's amino JSON encoder uses the type URL as the type. */
function wrappedAminoConverter(typeUrl: string, staking: AminoConverter): AminoConverter {
  return {
    aminoType: typeUrl,
    toAmino: ({ msg }: { msg: unknown }) => ({ msg: staking.toAmino(msg) }),
    fromAmino: ({ msg }: { msg: unknown }) => ({ msg: staking.fromAmino(msg) }),
  };
}

export function createEpochingAminoConverters(): Record<string, AminoConverter> {
  const staking = createStakingAminoConverters() as Record<string, AminoConverter>;
  return Object.fromEntries(
    Object.entries(WRAPPED_BY_STAKING).map(([stakingType, wrapped]) => [wrapped, wrappedAminoConverter(wrapped, staking[stakingType])]),
  );
}

/** Whether a chain queues staking changes through x/epoching (Babylon mainnet and testnets). */
export function usesEpochedStaking(chainId: string): boolean {
  return chainId.startsWith("bbn-");
}

/** The message a chain accepts for a standard staking change. Anything else passes through. */
export function stakingMsgForChain(chainId: string, m: EncodeObject): EncodeObject {
  const wrapped = WRAPPED_BY_STAKING[m.typeUrl];
  return wrapped && usesEpochedStaking(chainId) ? { typeUrl: wrapped, value: { msg: m.value } } : m;
}

/** The standard staking message inside a wrapped one, if `typeUrl` is a wrapper with a message set. */
export function unwrapStakingMsg(m: EncodeObject): EncodeObject | undefined {
  const staking = STAKING_BY_WRAPPED[m.typeUrl];
  const inner = (m.value as { msg?: unknown } | undefined)?.msg;
  return staking && inner ? { typeUrl: staking, value: inner } : undefined;
}
