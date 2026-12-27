import { encodeSecp256k1Pubkey, type AminoMsg, type Coin, type StdSignDoc } from "@cosmjs/amino";
import { fromBase64, fromUtf8, toBase64, toUtf8 } from "@cosmjs/encoding";
import { encodePubkey, Registry, type AccountData, type EncodeObject, type GeneratedType, type OfflineSigner } from "@cosmjs/proto-signing";
import {
  accountFromAny,
  AminoTypes,
  createDefaultAminoConverters,
  defaultRegistryTypes,
  SigningStargateClient,
  type Account,
  type DeliverTxResponse,
  type StdFee,
} from "@cosmjs/stargate";
import { BinaryReader } from "cosmjs-types/binary";
import { SendAuthorization } from "cosmjs-types/cosmos/bank/v1beta1/authz";
import { BaseAccount } from "cosmjs-types/cosmos/auth/v1beta1/auth";
import { VoteOption as ProtoVoteOption } from "cosmjs-types/cosmos/gov/v1beta1/gov";
import { GenericAuthorization } from "cosmjs-types/cosmos/authz/v1beta1/authz";
import { AuthorizationType, StakeAuthorization } from "cosmjs-types/cosmos/staking/v1beta1/authz";
import type { Any } from "cosmjs-types/google/protobuf/any";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { AuthInfo, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { MsgExecuteContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import type { ChainInfo, FeeCurrency } from "../chains/types";
import { feeCurrencyOf } from "../chains/types";
import { fromBaseUnits, toBaseUnits } from "../format";
import { DIRECT_SWAP_TYPE_URL } from "../dex/pools";
import { directSwapAminoConverter, MsgDirectSwap } from "../dex/msgDirectSwap";
import {
  MsgSplitRouteSwapExactAmountIn,
  MsgSwapExactAmountIn,
  splitRouteSwapExactAmountInAminoConverter,
  swapExactAmountInAminoConverter,
  type SplitRouteSwapExactAmountInValue,
  type SwapExactAmountInValue,
} from "../dex/msgOsmosis";
import { isMlDsa65Account, ML_DSA_65_SIGNATURE_SIZE, mlDsa65PubkeyAny } from "../crypto/mldsa65";
import { mixnetAction } from "../nym/mixnet";
import { createAuthzAminoConverters } from "./authzAmino";
import { createEpochingAminoConverters, epochingRegistryTypes, unwrapStakingMsg } from "./msgEpoching";
import { restPost, type VoteOption } from "./rest";

export const registry = new Registry([
  ...defaultRegistryTypes,
  ["/cosmwasm.wasm.v1.MsgExecuteContract", MsgExecuteContract],
  [MsgDirectSwap.typeUrl, MsgDirectSwap as unknown as GeneratedType],
  [MsgSwapExactAmountIn.typeUrl, MsgSwapExactAmountIn as unknown as GeneratedType],
  [MsgSplitRouteSwapExactAmountIn.typeUrl, MsgSplitRouteSwapExactAmountIn as unknown as GeneratedType],
  ...epochingRegistryTypes,
]);

export const aminoTypes = new AminoTypes({
  [MsgDirectSwap.typeUrl]: directSwapAminoConverter,
  [MsgSwapExactAmountIn.typeUrl]: swapExactAmountInAminoConverter,
  [MsgSplitRouteSwapExactAmountIn.typeUrl]: splitRouteSwapExactAmountInAminoConverter,
  ...createDefaultAminoConverters(),
  ...createAuthzAminoConverters(),
  ...createEpochingAminoConverters(),
  "/cosmwasm.wasm.v1.MsgExecuteContract": {
    aminoType: "wasm/MsgExecuteContract",
    toAmino: ({ sender, contract, msg, funds }: MsgExecuteContract) => ({
      sender,
      contract,
      msg: JSON.parse(fromUtf8(msg)),
      funds,
    }),
    fromAmino: ({ sender, contract, msg, funds }: { sender: string; contract: string; msg: unknown; funds: MsgExecuteContract["funds"] }) =>
      MsgExecuteContract.fromPartial({ sender, contract, msg: toUtf8(JSON.stringify(msg)), funds }),
  },
});

/**
 * The base account inside an account type cosmjs cannot read. Such types hold it in field 1, directly
 * or one level down in a BaseVestingAccount; its own field 1 is the address, which ends the search.
 */
function innerBaseAccount(bytes: Uint8Array, depth = 0): BaseAccount | undefined {
  const reader = new BinaryReader(bytes);
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (tag !== 10) {
      reader.skipType(tag & 7);
      continue;
    }
    const first = reader.bytes();
    if (/^[a-z0-9]+1[a-z0-9]{38,}$/.test(new TextDecoder().decode(first))) return BaseAccount.decode(bytes);
    return depth < 2 ? innerBaseAccount(first, depth + 1) : undefined;
  }
  return undefined;
}

export function accountParser(any: Any): Account {
  try {
    return accountFromAny(any);
  } catch (e) {
    const base = innerBaseAccount(any.value);
    if (!base) throw e;
    return { address: base.address, pubkey: null, accountNumber: base.accountNumber, sequence: Number(base.sequence) };
  }
}

function rpcEndpoints(chain: ChainInfo): string[] {
  return [chain.rpc, ...(chain.rpcFallbacks ?? [])];
}

async function connect(chain: ChainInfo, signer: OfflineSigner): Promise<{ client: SigningStargateClient; address: string }> {
  const [account] = await signer.getAccounts();
  let lastErr: unknown;
  for (const rpc of rpcEndpoints(chain)) {
    try {
      const client = await SigningStargateClient.connectWithSigner(rpc, signer, { registry, aminoTypes, accountParser, broadcastTimeoutMs: 60_000 });
      const remoteChainId = await client.getChainId();
      if (remoteChainId !== chain.chainId) {
        client.disconnect();
        throw new Error(`RPC ${rpc} serves "${remoteChainId}", expected "${chain.chainId}"`);
      }
      return { client, address: account.address };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("No RPC endpoint reachable");
}

export type FeeLevel = "low" | "average" | "high";

// Margin over a fee-inclusive simulation (see simulate()), which lands within ~1% of execution.
export const GAS_ADJUSTMENT = 1.3;

/** Gas the ante handler spends deducting the fee (Chihuahua: transfer + burn, ~33k). Fallback only. */
const FEE_DEDUCTION_GAS = 40_000;

function priceToString(n: number): string {
  return n.toFixed(18).replace(/\.?0+$/, "") || "0";
}

export function gasPriceOf(currency: FeeCurrency, level: FeeLevel): number {
  const step = currency.gasPriceStep ?? { low: 0.01, average: 0.025, high: 0.04 };
  return step[level];
}

export function computeFee(currency: FeeCurrency, level: FeeLevel, gasLimit: number): StdFee {
  const priceAtomics = toBaseUnits(priceToString(gasPriceOf(currency, level)), 18);
  const scale = 10n ** 18n;
  const raw = priceAtomics * BigInt(gasLimit);
  const amount = (raw + scale - 1n) / scale;
  return { amount: [{ denom: currency.coinMinimalDenom, amount: amount.toString() }], gas: String(gasLimit) };
}

/**
 * The fee for a transaction a dApp left without one: the average price, as in the wallet's own
 * transactions. Empty when there is nothing to charge, since chains refuse a coin of zero.
 */
export function defaultFeeAmount(chain: ChainInfo, gas: string): Coin[] {
  const gasLimit = /^\d+$/.test(gas) ? Number(gas) : NaN;
  if (!Number.isSafeInteger(gasLimit)) return [];
  return computeFee(feeCurrencyOf(chain), "average", gasLimit).amount.filter((c) => c.amount !== "0");
}

/** What an ML-DSA-65 key adds to a transaction's gas limit: about 254,000 for the first one, which also stores the key on chain. */
const ML_DSA_65_EXTRA_GAS = 260_000;

/** The fee to keep back for a later transaction of up to `gasLimit`, at the highest price it may be sent with. */
export function reservedFee(chain: ChainInfo, gasLimit: number, postQuantum: boolean): bigint {
  return BigInt(computeFee(feeCurrencyOf(chain), "high", postQuantum ? gasLimit + ML_DSA_65_EXTRA_GAS : gasLimit).amount[0].amount);
}

// Generous per message: a warning, not a cap, so a heavy contract call can still go through.
const GAS_OUTLIER_PER_MSG = 3_000_000;

/** True when a gas limit is out of proportion to the transaction, as from a bad or hostile endpoint. */
export function isGasOutlier(gasLimit: number, msgCount: number): boolean {
  return gasLimit > GAS_OUTLIER_PER_MSG * Math.max(msgCount, 1);
}

export interface Simulation {
  gasUsed: number;
  gasLimit: number;
}

/**
 * cosmjs simulates with an empty fee, so the ante handler skips fee deduction entirely. On
 * Chihuahua that is a bank transfer plus a burn, ~33k gas the estimate never saw: small txs
 * (a REStake revoke executes in ~50k) ran out of gas even with a 1.6 margin. So the estimate
 * is re-simulated with a realistic fee attached; if that fails (e.g. the balance can't cover
 * the probe fee) a fixed allowance stands in for the deduction.
 */
export async function simulate(chain: ChainInfo, signer: OfflineSigner, msgs: EncodeObject[], memo: string): Promise<Simulation> {
  const { client, address } = await connect(chain, signer);
  try {
    const [account] = await signer.getAccounts();
    // cosmjs can only describe a secp256k1 signer, so a post-quantum account is simulated here.
    const withoutFee = isMlDsa65Account(account)
      ? await simulateOverRest(chain, account, (await client.getSequence(address)).sequence, msgs, memo)
      : await client.simulate(address, msgs, memo);
    const probeGas = Math.ceil(withoutFee * GAS_ADJUSTMENT) + FEE_DEDUCTION_GAS;
    const gasUsed = await simulateOverRest(chain, account, (await client.getSequence(address)).sequence, msgs, memo, probeGas).catch(
      () => withoutFee + FEE_DEDUCTION_GAS,
    );
    return { gasUsed, gasLimit: Math.ceil(gasUsed * GAS_ADJUSTMENT) };
  } finally {
    client.disconnect();
  }
}

/** The signer's public key as transactions carry it. */
function signerPubkeyAny(account: AccountData): Any {
  return isMlDsa65Account(account) ? mlDsa65PubkeyAny(account.pubkey) : encodePubkey(encodeSecp256k1Pubkey(account.pubkey));
}

/** Simulates over REST; with `probeGas`, a realistic fee for that much gas is attached. */
async function simulateOverRest(chain: ChainInfo, account: AccountData, sequence: number, msgs: EncodeObject[], memo: string, probeGas?: number): Promise<number> {
  const feeAmount = probeGas === undefined ? [] : [...computeFee(feeCurrencyOf(chain), "high", probeGas).amount];
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: msgs.map((m) => registry.encodeAsAny(m)), memo })).finish();
  const authInfoBytes = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [
        {
          publicKey: signerPubkeyAny(account),
          modeInfo: { single: { mode: SignMode.SIGN_MODE_UNSPECIFIED } },
          sequence: BigInt(sequence),
        },
      ],
      fee: { amount: feeAmount, gasLimit: 0n },
    }),
  ).finish();
  // A placeholder signature of the real size, so the per-byte tx size cost matches the signed tx.
  const signatureSize = isMlDsa65Account(account) ? ML_DSA_65_SIGNATURE_SIZE : 64;
  const txBytes = TxRaw.encode({ bodyBytes, authInfoBytes, signatures: [new Uint8Array(signatureSize)] }).finish();
  const r = await restPost<{ gas_info?: { gas_used?: string } }>(chain, "/cosmos/tx/v1beta1/simulate", { tx_bytes: toBase64(txBytes) });
  const used = Number(r.gas_info?.gas_used);
  if (!Number.isSafeInteger(used) || used <= 0) throw new Error("Simulation returned no gas estimate");
  return used;
}

export interface BroadcastResult {
  txHash: string;
  code: number;
  height: number;
  gasUsed: number;
  rawLog?: string;
}

export async function signAndBroadcast(
  chain: ChainInfo,
  signer: OfflineSigner,
  msgs: EncodeObject[],
  fee: StdFee,
  memo: string,
): Promise<BroadcastResult> {
  const { client, address } = await connect(chain, signer);
  try {
    const [account] = await signer.getAccounts();
    const res: DeliverTxResponse = isMlDsa65Account(account)
      ? await client.broadcastTx(await signDirectTx(chain, signer, account, await client.getSequence(address), msgs, fee, memo))
      : await client.signAndBroadcast(address, msgs, fee, memo);
    return { txHash: res.transactionHash, code: res.code, height: res.height, gasUsed: Number(res.gasUsed), rawLog: res.rawLog };
  } finally {
    client.disconnect();
  }
}

/** Builds and signs a SIGN_MODE_DIRECT transaction for a key type cosmjs has no encoder for. */
async function signDirectTx(
  chain: ChainInfo,
  signer: OfflineSigner,
  account: AccountData,
  { accountNumber, sequence }: { accountNumber: number | bigint; sequence: number },
  msgs: EncodeObject[],
  fee: StdFee,
  memo: string,
): Promise<Uint8Array> {
  if (!("signDirect" in signer)) throw new Error("This account can only sign direct transactions");
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages: msgs.map((m) => registry.encodeAsAny(m)), memo })).finish();
  const authInfoBytes = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [{ publicKey: signerPubkeyAny(account), modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } }, sequence: BigInt(sequence) }],
      fee: { amount: [...fee.amount], gasLimit: BigInt(fee.gas) },
    }),
  ).finish();
  const { signed, signature } = await signer.signDirect(account.address, { bodyBytes, authInfoBytes, chainId: chain.chainId, accountNumber: BigInt(accountNumber) });
  return TxRaw.encode({ bodyBytes: signed.bodyBytes, authInfoBytes: signed.authInfoBytes, signatures: [fromBase64(signature.signature)] }).finish();
}

export { feeCurrencyOf };

const MSG_DELEGATE = "/cosmos.staking.v1beta1.MsgDelegate";
const MSG_WITHDRAW_REWARD = "/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward";
const GENERIC_AUTHORIZATION = "/cosmos.authz.v1beta1.GenericAuthorization";
const MSG_GRANT = "/cosmos.authz.v1beta1.MsgGrant";
const MSG_REVOKE = "/cosmos.authz.v1beta1.MsgRevoke";

/** REStake grants expire after one year, matching the restake.app default. */
export const RESTAKE_GRANT_DURATION_SECONDS = 365 * 24 * 60 * 60;

/** The two message type URLs an auto-compound (REStake) grant authorizes a validator's bot to send. */
export const RESTAKE_GRANTED_MSGS = [MSG_DELEGATE, MSG_WITHDRAW_REWARD] as const;

export const msg = {
  send(from: string, to: string, denom: string, amount: bigint): EncodeObject {
    return {
      typeUrl: "/cosmos.bank.v1beta1.MsgSend",
      value: { fromAddress: from, toAddress: to, amount: [{ denom, amount: amount.toString() }] },
    };
  },
  cw20Transfer(from: string, contract: string, to: string, amount: bigint): EncodeObject {
    return {
      typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
      value: MsgExecuteContract.fromPartial({
        sender: from,
        contract,
        msg: toUtf8(JSON.stringify({ transfer: { recipient: to, amount: amount.toString() } })),
        funds: [],
      }),
    };
  },
  delegate(delegator: string, validator: string, denom: string, amount: bigint): EncodeObject {
    return {
      typeUrl: "/cosmos.staking.v1beta1.MsgDelegate",
      value: { delegatorAddress: delegator, validatorAddress: validator, amount: { denom, amount: amount.toString() } },
    };
  },
  undelegate(delegator: string, validator: string, denom: string, amount: bigint): EncodeObject {
    return {
      typeUrl: "/cosmos.staking.v1beta1.MsgUndelegate",
      value: { delegatorAddress: delegator, validatorAddress: validator, amount: { denom, amount: amount.toString() } },
    };
  },
  redelegate(delegator: string, from: string, to: string, denom: string, amount: bigint): EncodeObject {
    return {
      typeUrl: "/cosmos.staking.v1beta1.MsgBeginRedelegate",
      value: {
        delegatorAddress: delegator,
        validatorSrcAddress: from,
        validatorDstAddress: to,
        amount: { denom, amount: amount.toString() },
      },
    };
  },
  withdrawRewards(delegator: string, validator: string): EncodeObject {
    return {
      typeUrl: MSG_WITHDRAW_REWARD,
      value: { delegatorAddress: delegator, validatorAddress: validator },
    };
  },
  /**
   * Auto-compound (REStake): authorize a validator's bot (`grantee`) to claim and re-delegate
   * rewards for `validator` on the granter's behalf. Emits two MsgGrant: a StakeAuthorization
   * restricted to delegating to `validator`, and a generic grant to withdraw rewards. The grant
   * expires at `expirationEpochSeconds` and carries no spend limit, mirroring restake.app.
   */
  grantRestake(granter: string, grantee: string, validator: string, expirationEpochSeconds: number): EncodeObject[] {
    const expiration = { seconds: BigInt(Math.floor(expirationEpochSeconds)), nanos: 0 };
    const stakeAuth: Any = {
      typeUrl: StakeAuthorization.typeUrl,
      value: StakeAuthorization.encode(
        StakeAuthorization.fromPartial({
          authorizationType: AuthorizationType.AUTHORIZATION_TYPE_DELEGATE,
          allowList: { address: [validator] },
        }),
      ).finish(),
    };
    const withdrawAuth: Any = {
      typeUrl: "/cosmos.authz.v1beta1.GenericAuthorization",
      value: GenericAuthorization.encode(GenericAuthorization.fromPartial({ msg: MSG_WITHDRAW_REWARD })).finish(),
    };
    return [stakeAuth, withdrawAuth].map((authorization) => ({
      typeUrl: MSG_GRANT,
      value: { granter, grantee, grant: { authorization, expiration } },
    }));
  },
  /** Turn auto-compound off: revoke both grants previously given to the validator's bot. */
  revokeRestake(granter: string, grantee: string): EncodeObject[] {
    return RESTAKE_GRANTED_MSGS.map((msgTypeUrl) => ({
      typeUrl: MSG_REVOKE,
      value: { granter, grantee, msgTypeUrl },
    }));
  },
  vote(voter: string, proposalId: string, option: VoteOption): EncodeObject {
    const map: Record<VoteOption, ProtoVoteOption> = {
      VOTE_OPTION_YES: ProtoVoteOption.VOTE_OPTION_YES,
      VOTE_OPTION_ABSTAIN: ProtoVoteOption.VOTE_OPTION_ABSTAIN,
      VOTE_OPTION_NO: ProtoVoteOption.VOTE_OPTION_NO,
      VOTE_OPTION_NO_WITH_VETO: ProtoVoteOption.VOTE_OPTION_NO_WITH_VETO,
    };
    return {
      typeUrl: "/cosmos.gov.v1beta1.MsgVote",
      value: { proposalId: BigInt(proposalId), voter, option: map[option] },
    };
  },
  ibcTransfer(
    sender: string,
    receiver: string,
    sourceChannel: string,
    denom: string,
    amount: bigint,
    memo = "",
    timeoutMinutes = 10,
  ): EncodeObject {
    return {
      typeUrl: "/ibc.applications.transfer.v1.MsgTransfer",
      value: {
        sourcePort: "transfer",
        sourceChannel,
        token: { denom, amount: amount.toString() },
        sender,
        receiver,
        timeoutHeight: undefined,
        timeoutTimestamp: BigInt(Date.now() + timeoutMinutes * 60_000) * 1_000_000n,
        memo,
      },
    };
  },
};

export interface MsgSummary {
  kind: "send" | "cw20-send" | "delegate" | "undelegate" | "redelegate" | "claim" | "grant" | "grant-risky" | "revoke" | "vote" | "ibc" | "swap" | "curve-buy" | "curve-sell" | "contract-execute" | "unknown";
  typeUrl: string;
  fields: Record<string, string>;
  coins?: Array<{ denom: string; amount: string }>;
}

/** A CosmWasm execute message is JSON by convention, not by protocol. */
function contractMsgText(msg: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(msg);
  } catch {
    return undefined;
  }
}

function parseContractMsg(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Parsing drops duplicate keys and rounds big numbers, so only text that survives it unchanged may be read as parsed. */
const isExactJson = (text: string | undefined, parsed: unknown) => JSON.stringify(parsed) === text;

/** An sdk.Dec travels as 18-decimal atomics in protobuf, and may carry its own point in JSON. */
const decText = (v: string) => (/^\d+$/.test(v) ? fromBaseUnits(v, 18) : v);

/** Matches only the two authorizations built by msg.grantRestake. */
function restakeShape(auth: Any): { authz: string; validator?: string } | undefined {
  try {
    if (auth.typeUrl === StakeAuthorization.typeUrl) {
      const a = StakeAuthorization.decode(auth.value);
      const allow = a.allowList?.address ?? [];
      if (a.authorizationType === AuthorizationType.AUTHORIZATION_TYPE_DELEGATE && !a.maxTokens && !a.denyList && allow.length === 1) {
        return { authz: "restake-delegate", validator: allow[0] };
      }
    } else if (auth.typeUrl === GENERIC_AUTHORIZATION && GenericAuthorization.decode(auth.value).msg === MSG_WITHDRAW_REWARD) {
      return { authz: "restake-withdraw" };
    }
  } catch {
    // Undecodable authorization bytes are not a restake shape.
  }
  return undefined;
}

/** The scope and limit of an authorization, for grants that are not plain restake grants. */
function describeAuthorization(auth: Any): Record<string, string> {
  try {
    if (auth.typeUrl === GENERIC_AUTHORIZATION) return { scope: GenericAuthorization.decode(auth.value).msg };
    if (auth.typeUrl === SendAuthorization.typeUrl) {
      const a = SendAuthorization.decode(auth.value);
      return {
        ...(a.allowList.length ? { scope: `allow=${a.allowList.join(",")}` } : {}),
        limit: a.spendLimit.map((c) => `${c.amount} ${c.denom}`).join(", ") || "unlimited",
      };
    }
    if (auth.typeUrl === StakeAuthorization.typeUrl) {
      const a = StakeAuthorization.decode(auth.value);
      return {
        scope: `${AuthorizationType[a.authorizationType]} allow=${a.allowList?.address.join(",") ?? ""} deny=${a.denyList?.address.join(",") ?? ""}`,
        limit: a.maxTokens ? `${a.maxTokens.amount} ${a.maxTokens.denom}` : "unlimited",
      };
    }
  } catch {
    return { scope: "undecodable" };
  }
  return {};
}

function grantExpiration(expiration: { seconds: bigint } | undefined): string {
  if (!expiration) return "none";
  const date = new Date(Number(expiration.seconds) * 1000);
  return Number.isNaN(date.getTime()) ? `${expiration.seconds}s` : date.toISOString();
}

export function summarize(m: EncodeObject): MsgSummary {
  const unwrapped = unwrapStakingMsg(m);
  if (unwrapped) return { ...summarize(unwrapped), typeUrl: m.typeUrl };
  const v = m.value as Record<string, unknown>;
  const coin = (c: unknown) => c as { denom: string; amount: string };
  switch (m.typeUrl) {
    case "/cosmos.bank.v1beta1.MsgSend":
      return { kind: "send", typeUrl: m.typeUrl, fields: { to: String(v.toAddress) }, coins: (v.amount as unknown[]).map(coin) };
    case "/cosmwasm.wasm.v1.MsgExecuteContract": {
      const exec = v as unknown as MsgExecuteContract;
      const text = contractMsgText(exec.msg);
      const raw = parseContractMsg(text);
      const exact = isExactJson(text, raw);
      if (raw === undefined) return { kind: "unknown", typeUrl: m.typeUrl, fields: { contract: exec.contract } };
      const parsed = (raw && typeof raw === "object" ? raw : {}) as { buy?: unknown; sell?: unknown; transfer?: { recipient?: unknown; amount?: unknown } };
      if (parsed.buy && exec.funds.length === 1) {
        return { kind: "curve-buy", typeUrl: m.typeUrl, fields: { contract: exec.contract, msg: text! }, coins: exec.funds.map((c) => ({ denom: c.denom, amount: c.amount })) };
      }
      if (parsed.sell && exec.funds.length === 1) {
        return { kind: "curve-sell", typeUrl: m.typeUrl, fields: { contract: exec.contract, msg: text! }, coins: exec.funds.map((c) => ({ denom: c.denom, amount: c.amount })) };
      }
      // Attached funds leave the signer, so such a call is shown as a contract call, not a token send.
      const transfer = parsed.transfer;
      if (exact && transfer && exec.funds.length === 0 && typeof transfer.recipient === "string" && typeof transfer.amount === "string") {
        return {
          kind: "cw20-send",
          typeUrl: m.typeUrl,
          fields: { to: transfer.recipient, contract: exec.contract },
          coins: [{ denom: `cw20:${exec.contract}`, amount: transfer.amount }],
        };
      }
      const nym = exact ? mixnetAction(exec.contract, raw) : undefined;
      if (nym) {
        return {
          kind: nym.kind,
          typeUrl: m.typeUrl,
          fields: { node: `#${nym.nodeId}` },
          coins: exec.funds.length ? exec.funds.map((c) => ({ denom: c.denom, amount: c.amount })) : undefined,
        };
      }
      return {
        kind: "contract-execute",
        typeUrl: m.typeUrl,
        fields: { contract: exec.contract, msg: text! },
        coins: exec.funds.length ? exec.funds.map((c) => ({ denom: c.denom, amount: c.amount })) : undefined,
      };
    }
    case "/cosmos.staking.v1beta1.MsgDelegate":
      return { kind: "delegate", typeUrl: m.typeUrl, fields: { validator: String(v.validatorAddress) }, coins: [coin(v.amount)] };
    case "/cosmos.staking.v1beta1.MsgUndelegate":
      return { kind: "undelegate", typeUrl: m.typeUrl, fields: { validator: String(v.validatorAddress) }, coins: [coin(v.amount)] };
    case "/cosmos.staking.v1beta1.MsgBeginRedelegate":
      return {
        kind: "redelegate",
        typeUrl: m.typeUrl,
        fields: { from: String(v.validatorSrcAddress), to: String(v.validatorDstAddress) },
        coins: [coin(v.amount)],
      };
    case "/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward":
      return { kind: "claim", typeUrl: m.typeUrl, fields: { validator: String(v.validatorAddress) } };
    case "/cosmos.authz.v1beta1.MsgGrant": {
      const grant = v.grant as { authorization?: Any; expiration?: { seconds: bigint } } | undefined;
      const auth = grant?.authorization;
      const grantee = String(v.grantee);
      const expiration = grantExpiration(grant?.expiration);
      const restake = auth ? restakeShape(auth) : undefined;
      if (restake) {
        const { authz, validator } = restake;
        return { kind: "grant", typeUrl: m.typeUrl, fields: { grantee, authz, ...(validator ? { validator } : {}), expiration } };
      }
      return { kind: "grant-risky", typeUrl: m.typeUrl, fields: { grantee, authz: auth?.typeUrl ?? "none", ...(auth ? describeAuthorization(auth) : {}), expiration } };
    }
    case "/cosmos.authz.v1beta1.MsgRevoke":
      return { kind: "revoke", typeUrl: m.typeUrl, fields: { grantee: String(v.grantee), msg: String(v.msgTypeUrl) } };
    case "/cosmos.gov.v1beta1.MsgVote":
      return { kind: "vote", typeUrl: m.typeUrl, fields: { proposal: String(v.proposalId), option: String(v.option) } };
    case "/ibc.applications.transfer.v1.MsgTransfer":
      return {
        kind: "ibc",
        typeUrl: m.typeUrl,
        fields: { to: String(v.receiver), channel: String(v.sourceChannel), ...(v.memo ? { msg: String(v.memo) } : {}) },
        coins: [coin(v.token)],
      };
    case DIRECT_SWAP_TYPE_URL: {
      const d = v as unknown as { poolId: bigint; offerCoin: { denom: string; amount: string }; demandCoinDenom: string; orderPrice?: string };
      return {
        kind: "swap",
        typeUrl: m.typeUrl,
        fields: { pool: String(d.poolId), receive: d.demandCoinDenom, ...(d.orderPrice ? { limitPrice: decText(d.orderPrice) } : {}) },
        coins: [{ denom: d.offerCoin.denom, amount: d.offerCoin.amount }],
      };
    }
    case MsgSwapExactAmountIn.typeUrl: {
      const d = v as unknown as SwapExactAmountInValue;
      return {
        kind: "swap",
        typeUrl: m.typeUrl,
        fields: {
          pool: d.routes.map((r) => r.poolId.toString()).join(" → "),
          receive: d.routes[d.routes.length - 1]?.tokenOutDenom ?? "",
          minReceived: d.tokenOutMinAmount,
        },
        coins: [{ denom: d.tokenIn.denom, amount: d.tokenIn.amount }],
      };
    }
    case MsgSplitRouteSwapExactAmountIn.typeUrl: {
      const d = v as unknown as SplitRouteSwapExactAmountInValue;
      const total = d.routes.reduce((sum, r) => sum + BigInt(r.tokenInAmount || "0"), 0n);
      const last = d.routes[0]?.pools[d.routes[0].pools.length - 1];
      return {
        kind: "swap",
        typeUrl: m.typeUrl,
        fields: {
          pool: d.routes.map((r) => r.pools.map((p) => p.poolId.toString()).join(" → ")).join(" | "),
          receive: last?.tokenOutDenom ?? "",
          minReceived: d.tokenOutMinAmount,
        },
        coins: [{ denom: d.tokenInDenom, amount: total.toString() }],
      };
    }
    default:
      return { kind: "unknown", typeUrl: m.typeUrl, fields: {} };
  }
}

/** An Amino message for approval. A grant that can't be decoded states an unknown authority, so it never reads as harmless. */
export function summarizeAmino(m: AminoMsg): MsgSummary {
  try {
    return summarize(aminoTypes.fromAmino(m));
  } catch {
    if (m.type !== "cosmos-sdk/MsgGrant") return { kind: "unknown", typeUrl: m.type, fields: {} };
    const v = (m.value ?? {}) as { grantee?: unknown; grant?: { authorization?: { type?: unknown } } };
    return {
      kind: "grant-risky",
      typeUrl: MSG_GRANT,
      fields: { grantee: String(v.grantee), authz: String(v.grant?.authorization?.type ?? "none"), scope: "undecodable" },
    };
  }
}

/** What a sign doc sets beyond its messages, memo and fee amount. */
export interface SignExtras {
  feePayer?: string;
  feeGranter?: string;
  tip?: { amount: Array<{ denom: string; amount: string }>; tipper?: string };
  unordered?: boolean;
  extensionOptions?: string[];
}

export function directSignExtras(body: TxBody, authInfo: AuthInfo): SignExtras {
  const options = [...body.extensionOptions, ...body.nonCriticalExtensionOptions].map((o) => o.typeUrl);
  return {
    feePayer: authInfo.fee?.payer || undefined,
    feeGranter: authInfo.fee?.granter || undefined,
    tip: authInfo.tip && { amount: authInfo.tip.amount.map((c) => ({ denom: c.denom, amount: c.amount })), tipper: authInfo.tip.tipper || undefined },
    unordered: body.unordered || undefined,
    extensionOptions: options.length ? options : undefined,
  };
}

/** Sign doc values come from the page and are signed as given, so odd shapes are shown, not dropped. */
const looseText = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : typeof v === "string" ? v : JSON.stringify(v));

export function aminoSignExtras(doc: StdSignDoc): SignExtras {
  const fee = doc.fee as unknown as { payer?: unknown; granter?: unknown };
  const d = doc as unknown as { tip?: { amount?: unknown; tipper?: unknown } | null; unordered?: unknown; extension_options?: unknown; non_critical_extension_options?: unknown };
  const coins = (Array.isArray(d.tip?.amount) ? d.tip.amount : []) as Array<{ denom?: unknown; amount?: unknown }>;
  const options = [d.extension_options, d.non_critical_extension_options].flatMap((o) => (o === undefined || o === null ? [] : Array.isArray(o) ? o : [o])).map((o) => looseText(o) ?? "");
  return {
    feePayer: looseText(fee.payer),
    feeGranter: looseText(fee.granter),
    tip: d.tip ? { amount: coins.filter((c) => typeof c?.denom === "string" && typeof c.amount === "string") as Array<{ denom: string; amount: string }>, tipper: looseText(d.tip.tipper) } : undefined,
    unordered: d.unordered ? true : undefined,
    extensionOptions: options.length ? options : undefined,
  };
}

function contractMsgJson(msg: Uint8Array): unknown {
  const text = contractMsgText(msg);
  const parsed = parseContractMsg(text);
  if (parsed === undefined) return toBase64(msg);
  return isExactJson(text, parsed) ? parsed : text;
}

export function msgsToJson(msgs: EncodeObject[]): string {
  return JSON.stringify(
    msgs.map((m) => {
      const value = m.typeUrl === "/cosmwasm.wasm.v1.MsgExecuteContract"
        ? { ...(m.value as MsgExecuteContract), msg: contractMsgJson((m.value as MsgExecuteContract).msg) }
        : m.value;
      return { "@type": m.typeUrl, ...value };
    }),
    (_k, val) => (typeof val === "bigint" ? val.toString() : val),
    2,
  );
}

export function explainTxError(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  if (/insufficient funds|insufficient fee|spendable balance .* is smaller/i.test(s)) return "insufficient-funds";
  if (/account .* not found/i.test(s)) return "account-not-found";
  if (/out of gas/i.test(s)) return "out-of-gas";
  if (/epoch .*(being advanced|advancement)|EpochAdvancement/i.test(s)) return "epoch-transition";
  if (/request rejected|rejected by user|user denied|cancel/i.test(s)) return "rejected";
  if (/timed out|timeout/i.test(s)) return "timeout";
  if (/failed to fetch|network|ECONN|Load failed/i.test(s)) return "network";
  return s;
}
