import { toUtf8 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";
import { SendAuthorization } from "cosmjs-types/cosmos/bank/v1beta1/authz";
import { GenericAuthorization } from "cosmjs-types/cosmos/authz/v1beta1/authz";
import { AuthorizationType, StakeAuthorization } from "cosmjs-types/cosmos/staking/v1beta1/authz";
import type { Any } from "cosmjs-types/google/protobuf/any";
import { aminoTypes, computeFee, msg, msgsToJson, summarize } from "./tx";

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
