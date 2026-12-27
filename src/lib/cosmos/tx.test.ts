import { toUtf8 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";
import { SendAuthorization } from "cosmjs-types/cosmos/bank/v1beta1/authz";
import { GenericAuthorization } from "cosmjs-types/cosmos/authz/v1beta1/authz";
import { AuthorizationType, StakeAuthorization } from "cosmjs-types/cosmos/staking/v1beta1/authz";
import type { Any } from "cosmjs-types/google/protobuf/any";
import { BaseAccount } from "cosmjs-types/cosmos/auth/v1beta1/auth";
import { AuthInfo, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import {
  BaseVestingAccount,
  ContinuousVestingAccount,
  DelayedVestingAccount,
  PeriodicVestingAccount,
  PermanentLockedAccount,
} from "cosmjs-types/cosmos/vesting/v1beta1/vesting";
import { BUILTIN_CHAINS } from "../chains/builtin";
import { DIRECT_SWAP_TYPE_URL } from "../dex/pools";
import { accountParser, aminoSignExtras, aminoTypes, computeFee, defaultFeeAmount, directSignExtras, isGasOutlier, msg, msgsToJson, reservedFee, summarize, summarizeAmino } from "./tx";

const execute = (msg: Uint8Array, funds: Array<{ denom: string; amount: string }> = []) => ({
  typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
  value: { sender: "chihuahua1sender", contract: "chihuahua1contract", msg, funds },
});

describe("summarize MsgExecuteContract", () => {
  it("shows a generic execute as a contract call, not an unknown message", () => {
    const s = summarize(execute(toUtf8('{"claim":{"epochs":[151]}}')));
    expect(s.kind).toBe("contract-execute");
    expect(s.fields).toEqual({ contract: "chihuahua1contract", msg: '{"claim":{"epochs":[151]}}' });
    expect(s.coins).toBeUndefined();
  });

  it("lists the funds sent with the call", () => {
    const s = summarize(execute(toUtf8('{"bet":{"side":"up"}}'), [{ denom: "uhuahua", amount: "5" }]));
    expect(s.kind).toBe("contract-execute");
    expect(s.coins).toEqual([{ denom: "uhuahua", amount: "5" }]);
  });

  it("falls back to unknown when the message is not JSON", () => {
    const m = execute(new Uint8Array([0xff, 0x00, 0x01]));
    expect(summarize(m).kind).toBe("unknown");
    expect(() => msgsToJson([m])).not.toThrow();
  });
});

describe("summarize funds and routing fields", () => {
  const transferMsg = { transfer: { recipient: "chihuahua1to", amount: "1" } };

  it("keeps a plain CW20 transfer as a token send", () => {
    const s = summarize(execute(toUtf8(JSON.stringify(transferMsg))));
    expect(s.kind).toBe("cw20-send");
    expect(s.fields.to).toBe("chihuahua1to");
    expect(s.coins).toEqual([{ denom: "cw20:chihuahua1contract", amount: "1" }]);
  });

  it("shows a transfer-shaped execute with funds as a contract call with those funds", () => {
    const funds = [{ denom: "uhuahua", amount: "999" }];
    const s = summarize(execute(toUtf8(JSON.stringify(transferMsg)), funds));
    expect(s.kind).toBe("contract-execute");
    expect(s.coins).toEqual(funds);
    expect(s.fields.msg).toBe(JSON.stringify(transferMsg));
    const amino = aminoTypes.fromAmino(aminoTypes.toAmino(execute(toUtf8(JSON.stringify(transferMsg)), funds)));
    expect(summarize(amino).coins).toEqual(funds);
  });

  it("does not class a malformed transfer as a token send", () => {
    for (const transfer of [true, { recipient: "chihuahua1to" }, { recipient: 1, amount: "1" }, { recipient: "chihuahua1to", amount: 1 }]) {
      expect(summarize(execute(toUtf8(JSON.stringify({ transfer })))).kind).toBe("contract-execute");
    }
  });

  const ibc = (memo: string) => msg.ibcTransfer("chihuahua1sender", "osmo1to", "channel-7", "uhuahua", 5n, memo);

  it("shows the packet memo of an IBC transfer when there is one", () => {
    const memo = '{"forward":{"receiver":"osmo1other"}}';
    expect(summarize(ibc(memo)).fields).toEqual({ to: "osmo1to", channel: "channel-7", msg: memo });
    expect(summarize(aminoTypes.fromAmino(aminoTypes.toAmino(ibc(memo)))).fields.msg).toBe(memo);
    expect(summarize(ibc("")).fields).toEqual({ to: "osmo1to", channel: "channel-7" });
  });
});

describe("summarize MsgGrant", () => {
  const expiration = { seconds: 1893456000n, nanos: 0 };
  const grantOf = (authorization: Any, exp: typeof expiration | null = expiration) => ({
    typeUrl: "/cosmos.authz.v1beta1.MsgGrant",
    value: { granter: "chihuahua1granter", grantee: "chihuahua1grantee", grant: { authorization, expiration: exp ?? undefined } },
  });
  const generic = (scope: string): Any => ({
    typeUrl: "/cosmos.authz.v1beta1.GenericAuthorization",
    value: GenericAuthorization.encode(GenericAuthorization.fromPartial({ msg: scope })).finish(),
  });
  const stake = (partial: Partial<StakeAuthorization>): Any => ({
    typeUrl: StakeAuthorization.typeUrl,
    value: StakeAuthorization.encode({ ...StakeAuthorization.fromPartial({}), ...partial }).finish(),
  });
  const DELEGATE = AuthorizationType.AUTHORIZATION_TYPE_DELEGATE;

  it("keeps the restake labels for the wallet's own grants", () => {
    const [delegate, withdraw] = msg.grantRestake("chihuahua1granter", "chihuahua1bot", "chihuahuavaloper1v", 1893456000);
    expect(summarize(delegate)).toMatchObject({
      kind: "grant",
      fields: { grantee: "chihuahua1bot", authz: "restake-delegate", validator: "chihuahuavaloper1v", expiration: "2030-01-01T00:00:00.000Z" },
    });
    expect(summarize(withdraw)).toMatchObject({ kind: "grant", fields: { authz: "restake-withdraw", expiration: "2030-01-01T00:00:00.000Z" } });
  });

  it("states the limit of a SendAuthorization", () => {
    const authorization = {
      typeUrl: SendAuthorization.typeUrl,
      value: SendAuthorization.encode(SendAuthorization.fromPartial({ spendLimit: [{ denom: "uhuahua", amount: "42" }] })).finish(),
    };
    expect(summarize(grantOf(authorization))).toMatchObject({
      kind: "grant-risky",
      fields: { grantee: "chihuahua1grantee", authz: SendAuthorization.typeUrl, limit: "42 uhuahua", expiration: "2030-01-01T00:00:00.000Z" },
    });
  });

  it("states the scope of a GenericAuthorization that is not reward withdrawal", () => {
    expect(summarize(grantOf(generic("/cosmos.bank.v1beta1.MsgSend"), null))).toMatchObject({
      kind: "grant-risky",
      fields: { scope: "/cosmos.bank.v1beta1.MsgSend", expiration: "none" },
    });
  });

  it("treats any StakeAuthorization beyond a single allow-listed delegate as a risky grant", () => {
    const allowList = { address: ["chihuahuavaloper1v"] };
    const cases = [
      stake({ authorizationType: AuthorizationType.AUTHORIZATION_TYPE_UNDELEGATE, allowList }),
      stake({ authorizationType: DELEGATE, denyList: { address: ["chihuahuavaloper1x"] } }),
      stake({ authorizationType: DELEGATE, allowList: { address: ["chihuahuavaloper1v", "chihuahuavaloper1w"] } }),
      stake({ authorizationType: DELEGATE, allowList, maxTokens: { denom: "uhuahua", amount: "7" } }),
    ];
    for (const auth of cases) expect(summarize(grantOf(auth)).kind).toBe("grant-risky");
    expect(summarize(grantOf(cases[0])).fields.scope).toContain("UNDELEGATE");
    expect(summarize(grantOf(cases[3])).fields.limit).toBe("7 uhuahua");
  });

  it("reports unknown and undecodable authorizations without a restake label", () => {
    expect(summarize(grantOf({ typeUrl: "/dummy.Authorization", value: new Uint8Array() }))).toMatchObject({
      kind: "grant-risky",
      fields: { authz: "/dummy.Authorization" },
    });
    const broken = summarize(grantOf({ typeUrl: StakeAuthorization.typeUrl, value: new Uint8Array([0xff, 0xff]) }));
    expect(broken.kind).toBe("grant-risky");
    expect(broken.fields.scope).toBe("undecodable");
    expect(broken.fields.authz).toBe(StakeAuthorization.typeUrl);
  });

  it("does not fail on an expiration outside the date range", () => {
    const exp = { seconds: 99999999999999999n, nanos: 0 };
    expect(summarize(grantOf(generic("/cosmos.bank.v1beta1.MsgSend"), exp)).fields.expiration).toBe("99999999999999999s");
  });

  it("applies the same rules to amino grants", () => {
    const amino = aminoTypes.toAmino(grantOf(generic("/cosmos.bank.v1beta1.MsgSend")));
    expect(summarize(aminoTypes.fromAmino(amino))).toMatchObject({ kind: "grant-risky", fields: { scope: "/cosmos.bank.v1beta1.MsgSend" } });
    const [delegate] = msg.grantRestake("chihuahua1granter", "chihuahua1bot", "chihuahuavaloper1v", 1893456000);
    expect(summarize(aminoTypes.fromAmino(aminoTypes.toAmino(delegate))).fields.authz).toBe("restake-delegate");
  });
});

describe("computeFee", () => {
  it("handles 18-decimal gas prices exactly", () => {
    const adydx = { coinDenom: "DYDX", coinMinimalDenom: "adydx", coinDecimals: 18, gasPriceStep: { low: 12500000000, average: 12500000000, high: 20000000000 } };
    expect(computeFee(adydx, "high", 200000)).toEqual({ amount: [{ denom: "adydx", amount: "4000000000000000" }], gas: "200000" });
  });
});

describe("defaultFeeAmount", () => {
  const chain = BUILTIN_CHAINS.find((c) => c.chainId === "osmosis-1")!;
  const priced = (average: number) => ({ ...chain, feeCurrencies: [{ ...chain.feeCurrencies[0], gasPriceStep: { low: 0, average, high: 1 } }] });

  it("is the average price of the chain's first fee currency, rounded up", () => {
    expect(defaultFeeAmount(chain, "200001")).toEqual([{ denom: "uosmo", amount: "20001" }]);
  });

  it("is empty without gas to price, or on a chain that charges nothing", () => {
    for (const gas of ["0", "", "-1", "1.5", "0x10", "9".repeat(20)]) expect(defaultFeeAmount(chain, gas)).toEqual([]);
    expect(defaultFeeAmount(priced(0), "200000")).toEqual([]);
  });
});

describe("summarize contract message text", () => {
  const LOSSY = '{"transfer":{"recipient":"a","amount":"1","recipient":"b"},"n":12345678901234567890}';

  it("keeps duplicate keys and big numbers exactly as sent", () => {
    const s = summarize(execute(toUtf8(LOSSY)));
    expect(s.kind).toBe("contract-execute");
    expect(s.fields.msg).toBe(LOSSY);
    expect(JSON.parse(msgsToJson([execute(toUtf8(LOSSY))]))[0].msg).toBe(LOSSY);
  });

  it("does not present a message that parsing altered as a token send", () => {
    const text = '{"transfer":{"recipient":"a","amount":"1","recipient":"b"}}';
    expect(summarize(execute(toUtf8(text))).kind).toBe("contract-execute");
  });

  it("keeps readable JSON in the raw view when parsing lost nothing", () => {
    const text = '{"claim":{"epochs":[151]}}';
    expect(JSON.parse(msgsToJson([execute(toUtf8(text))]))[0].msg).toEqual({ claim: { epochs: [151] } });
  });

  it("shows the message of curve buys and sells", () => {
    const funds = [{ denom: "uhuahua", amount: "5" }];
    for (const [text, kind] of [['{"buy":{"min_out":"9"}}', "curve-buy"], ['{"sell":{"min_out":"9"}}', "curve-sell"]]) {
      expect(summarize(execute(toUtf8(text), funds))).toMatchObject({ kind, fields: { contract: "chihuahua1contract", msg: text } });
    }
  });
});

describe("summarize MsgDirectSwap", () => {
  const swap = (orderPrice: string) => ({
    typeUrl: DIRECT_SWAP_TYPE_URL,
    value: { swapRequesterAddress: "a", poolId: 1n, swapTypeId: 1, offerCoin: { denom: "uhuahua", amount: "5" }, demandCoinDenom: "uatom", orderPrice },
  });

  it("shows the limit price as a decimal", () => {
    expect(summarize(swap("1500000000000000000")).fields.limitPrice).toBe("1.5");
    expect(summarize(swap("0.25")).fields.limitPrice).toBe("0.25");
    expect(summarize(swap("")).fields).not.toHaveProperty("limitPrice");
  });
});

describe("summarizeAmino MsgGrant", () => {
  const grant = (authorization: unknown) => ({
    type: "cosmos-sdk/MsgGrant",
    value: { granter: "a", grantee: "chihuahua1grantee", grant: { authorization } },
  });

  it("decodes a SendAuthorization with its limit and allow list", () => {
    const s = summarizeAmino(grant({ type: "cosmos-sdk/SendAuthorization", value: { spend_limit: [{ denom: "uhuahua", amount: "7" }], allow_list: ["chihuahua1to"] } }));
    expect(s).toMatchObject({ kind: "grant-risky", fields: { grantee: "chihuahua1grantee", limit: "7 uhuahua", scope: "allow=chihuahua1to" } });
    expect(summarizeAmino(grant({ type: "cosmos-sdk/SendAuthorization", value: {} })).fields.limit).toBe("unlimited");
  });

  it("marks any grant it can't decode as dangerous", () => {
    expect(summarizeAmino(grant({ type: "dummy/Authorization", value: {} }))).toMatchObject({
      kind: "grant-risky",
      fields: { grantee: "chihuahua1grantee", authz: "dummy/Authorization", scope: "undecodable" },
    });
    expect(summarizeAmino({ type: "cosmos-sdk/MsgGrant", value: null as never }).kind).toBe("grant-risky");
    expect(summarizeAmino({ type: "dummy/Msg", value: {} }).kind).toBe("unknown");
  });
});

describe("sign extras", () => {
  const doc = (extra: object, fee: object = {}) => ({ chain_id: "c", account_number: "0", sequence: "0", memo: "", msgs: [], fee: { amount: [], gas: "1", ...fee }, ...extra });

  it("reports nothing when nothing is set", () => {
    expect(directSignExtras(TxBody.fromPartial({}), AuthInfo.fromPartial({ fee: { gasLimit: 1n } }))).toEqual({});
    expect(aminoSignExtras(doc({}))).toEqual({});
  });

  it("reads fee payer, granter, tip, unordered and extension options from a direct doc", () => {
    const body = TxBody.fromPartial({
      unordered: true,
      extensionOptions: [{ typeUrl: "/dummy.Critical", value: new Uint8Array() }],
      nonCriticalExtensionOptions: [{ typeUrl: "/dummy.Optional", value: new Uint8Array() }],
    });
    const authInfo = AuthInfo.fromPartial({ fee: { payer: "p", granter: "g", gasLimit: 1n }, tip: { amount: [{ denom: "uhuahua", amount: "3" }], tipper: "t" } });
    expect(directSignExtras(body, authInfo)).toEqual({
      feePayer: "p",
      feeGranter: "g",
      tip: { amount: [{ denom: "uhuahua", amount: "3" }], tipper: "t" },
      unordered: true,
      extensionOptions: ["/dummy.Critical", "/dummy.Optional"],
    });
  });

  it("reads the same from an amino doc and tolerates odd shapes", () => {
    const odd = doc({ tip: { amount: [{ denom: "uhuahua", amount: "3" }, 5], tipper: "t" }, unordered: true, extension_options: [{ type: "dummy/Opt" }], non_critical_extension_options: "x" }, { payer: "p", granter: { a: 1 } });
    expect(aminoSignExtras(odd)).toEqual({
      feePayer: "p",
      feeGranter: '{"a":1}',
      tip: { amount: [{ denom: "uhuahua", amount: "3" }], tipper: "t" },
      unordered: true,
      extensionOptions: ['{"type":"dummy/Opt"}', "x"],
    });
  });
});

describe("isGasOutlier", () => {
  it("flags estimates out of proportion to the message count", () => {
    expect(isGasOutlier(50_000_000, 1)).toBe(true);
    expect(isGasOutlier(10_000_000, 2)).toBe(true);
    expect(isGasOutlier(1, 0)).toBe(false);
  });

  it("leaves heavy contract calls and large batches alone", () => {
    expect(isGasOutlier(2_500_000, 1)).toBe(false);
    expect(isGasOutlier(30_000_000, 100)).toBe(false);
  });
});

describe("accountParser", () => {
  const address = "chihuahua19rl4cm2hmr8afy4kldpxz3fka4jguq0al4qn7h";
  const parsed = { address, pubkey: null, accountNumber: 4242n, sequence: 7 };
  // A key type cosmjs cannot decode, so every account type goes through the fallback.
  const pubKey = { typeUrl: "/cosmos.crypto.future.PubKey", value: new Uint8Array([10, 2, 1, 2]) };
  const base = BaseAccount.fromPartial({ address, pubKey, accountNumber: 4242n, sequence: 7n });
  const baseVestingAccount = BaseVestingAccount.fromPartial({ baseAccount: base, originalVesting: [{ denom: "uhuahua", amount: "5" }], endTime: 9n });

  it.each<[string, Uint8Array]>([
    ["/cosmos.auth.v1beta1.BaseAccount", BaseAccount.encode(base).finish()],
    ["/cosmos.vesting.v1beta1.BaseVestingAccount", BaseVestingAccount.encode(baseVestingAccount).finish()],
    ["/cosmos.vesting.v1beta1.ContinuousVestingAccount", ContinuousVestingAccount.encode(ContinuousVestingAccount.fromPartial({ baseVestingAccount, startTime: 3n })).finish()],
    ["/cosmos.vesting.v1beta1.DelayedVestingAccount", DelayedVestingAccount.encode(DelayedVestingAccount.fromPartial({ baseVestingAccount })).finish()],
    ["/cosmos.vesting.v1beta1.PeriodicVestingAccount", PeriodicVestingAccount.encode(PeriodicVestingAccount.fromPartial({ baseVestingAccount, startTime: 3n })).finish()],
    ["/cosmos.vesting.v1beta1.PermanentLockedAccount", PermanentLockedAccount.encode(PermanentLockedAccount.fromPartial({ baseVestingAccount })).finish()],
  ])("reads the account number and sequence of %s", (typeUrl, value) => {
    expect(accountParser({ typeUrl, value })).toEqual(parsed);
  });

  it("reads a permanently locked account that has not signed yet", () => {
    const fresh = BaseVestingAccount.fromPartial({ baseAccount: { address, accountNumber: 4242n } });
    const value = PermanentLockedAccount.encode(PermanentLockedAccount.fromPartial({ baseVestingAccount: fresh })).finish();
    expect(accountParser({ typeUrl: "/cosmos.vesting.v1beta1.PermanentLockedAccount", value })).toEqual({ ...parsed, sequence: 0 });
  });

  it("refuses an account without a base account instead of guessing", () => {
    expect(() => accountParser({ typeUrl: "/x.Account", value: new Uint8Array([10, 2, 8, 1]) })).toThrow();
    expect(() => accountParser({ typeUrl: "/x.Account", value: new Uint8Array() })).toThrow();
  });
});

describe("reservedFee", () => {
  it("covers a first post-quantum transfer at the highest price", () => {
    const chihuahua = BUILTIN_CHAINS[0];
    // Gas limit of a first transfer on Cosmos SDK 0.55.
    const high = (gas: number) => BigInt(computeFee(chihuahua.feeCurrencies[0], "high", gas).amount[0].amount);
    expect(reservedFee(chihuahua, 300_000, false)).toBeLessThan(high(363_353));
    expect(reservedFee(chihuahua, 300_000, true)).toBeGreaterThan(high(363_353));
    expect(reservedFee(chihuahua, 300_000, false)).toBe(high(300_000));
  });
});
