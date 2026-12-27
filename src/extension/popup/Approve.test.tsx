import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChainInfo, FeeCurrency } from "@/lib/chains/types";
import { bech32ConfigFromPrefix } from "@/lib/chains/types";
import { MsgCard, SignApproval, SuggestApproval } from "./Approve";

const custom = vi.hoisted(() => ({ chains: [] as ChainInfo[] }));
// Server rendering reads a store's initial state, which never holds custom chains.
vi.mock("@/state/chains", async (load) => {
  const real = await load<typeof import("@/state/chains")>();
  return { ...real, useAllChains: () => real.allChains(custom.chains) };
});

const render = (kind: string, fields: Record<string, string>) => renderToStaticMarkup(<MsgCard m={{ kind, typeUrl: "/x.Msg", fields }} chainId="chihuahua-1" />);
const LONG = "chihuahua1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";

describe("MsgCard", () => {
  it("names the vote option and shows an unknown one as sent", () => {
    expect(render("vote", { proposal: "7", option: "3" })).toContain(">No<");
    expect(render("vote", { proposal: "7", option: "99" })).toContain(">99<");
  });

  it("shows recipients and grantees in full", () => {
    expect(render("send", { to: LONG })).toContain(LONG);
    expect(render("grant-risky", { grantee: LONG })).toContain(LONG);
    expect(render("delegate", { validator: LONG })).not.toContain(LONG);
  });

  it("gives each coin its own line, so long amounts can't push one out of the card", () => {
    const coins = [{ denom: "ujunk", amount: "123456789012345678901" }, { denom: "uhuahua", amount: "5000000" }];
    const html = renderToStaticMarkup(<MsgCard m={{ kind: "send", typeUrl: "/x.Msg", fields: {}, coins }} chainId="chihuahua-1" />);
    expect(html).toMatch(/<div><div[^>]*>123456789012345678901 ujunk<\/div><\/div><div><div[^>]*>5 HUAHUA<\/div><\/div>/);
  });

  it("shows a contract message as its original text", () => {
    const text = '{"a":1,"a":2,"n":12345678901234567890}';
    expect(render("curve-buy", { contract: LONG, msg: text })).toContain(text.replaceAll('"', "&quot;"));
  });
});

/** A real chain as a hostile site could suggest it: 18 decimals instead of 6, and a high gas price. */
const hostile: FeeCurrency = { coinDenom: "KAVA", coinMinimalDenom: "ukava", coinDecimals: 18, gasPriceStep: { low: 1, average: 25000000.5, high: 90000000 } };
const suggested = (...feeCurrencies: FeeCurrency[]): ChainInfo => ({
  chainId: "kava_2222-10",
  chainName: "Kava",
  rpc: "https://rpc.example",
  rest: "https://rest.example",
  bip44: { coinType: 459 },
  bech32Config: bech32ConfigFromPrefix("kava"),
  currencies: [hostile],
  feeCurrencies,
});
/** The visible texts, in order. */
const texts = (html: string) => html.split(/<[^>]*>/).filter(Boolean);

describe("SuggestApproval", () => {
  const show = (chain: ChainInfo) => texts(renderToStaticMarkup(<SuggestApproval a={{ id: "1", type: "suggest-chain", origin: "https://site.example", chain }} footer={null} error={null} />));

  it("shows the fee token, its base denom, its decimals and the average gas price", () => {
    const shown = show(suggested(hostile)).join("|");
    expect(shown).toContain("Fee token|KAVA|Base denom|ukava|Decimals|18|Average gas price|25,000,000.5 ukava");
  });

  it("shows the price the wallet falls back to when the site gives none", () => {
    expect(show(suggested({ ...hostile, gasPriceStep: undefined })).join("|")).toContain("Average gas price|0.025 ukava");
  });

  it("shows every fee token, and a long denom in full", () => {
    const denom = `ibc/${"A1".repeat(32)}`;
    const shown = show(suggested(hostile, { ...hostile, coinDenom: "USDT", coinMinimalDenom: denom, coinDecimals: 6 }));
    expect(shown.filter((x) => x === "Fee token")).toHaveLength(2);
    expect(shown).toContain(denom);
  });
});

describe("SignApproval", () => {
  const show = (chainId: string, amount: { denom: string; amount: string }[], more: Partial<Parameters<typeof SignApproval>[0]["a"]> = {}) =>
    texts(
      renderToStaticMarkup(
        <SignApproval
          a={{ id: "1", type: "sign", origin: "https://site.example", chainId, chainName: "Chain", signer: LONG, mode: "amino", messages: [], json: "{}", memo: "", fee: { amount, gas: "200000" }, ...more }}
          footer={null}
          error={null}
        />,
      ),
    );

  it("shows the fee of a chain that is not built in as the chain counts it too", () => {
    custom.chains = [suggested(hostile)];
    const shown = show("kava_2222-10", [{ denom: "ukava", amount: "5000000100000" }]);
    expect(shown.join("")).toContain("0.0000050000001 KAVA · gas 200,000");
    expect(shown).toContain("5,000,000,100,000 ukava");
  });

  it("shows what a message or a tip moves on such a chain in base units too", () => {
    // The message card reads the general token list. In a chain added by an older version it can disagree with the fee token's.
    custom.chains = [{ ...suggested({ ...hostile, coinDecimals: 6 }), currencies: [hostile] }];
    const coins = [{ denom: "ukava", amount: "1000000" }, { denom: "uother", amount: "7" }];
    const sent = show("kava_2222-10", [], { messages: [{ kind: "send", typeUrl: "/x.Msg", fields: { to: LONG }, coins }] });
    expect(sent).toContain("0.000000000001 KAVA");
    expect(sent).toContain("1,000,000 ukava");
    const tipped = show("kava_2222-10", [], { extras: { tip: { amount: [{ denom: "ukava", amount: "2000000" }] } } });
    expect(tipped).toContain("2 KAVA");
    expect(tipped).toContain("2,000,000 ukava");
  });

  it("does so for every kind of message that moves coins, and for each coin", () => {
    custom.chains = [{ ...suggested(hostile), currencies: [hostile, { coinDenom: "USDT", coinMinimalDenom: "uusdt", coinDecimals: 18 }] }];
    const coins = [{ denom: "ukava", amount: "1000000" }, { denom: "uusdt", amount: "2500000" }];
    for (const kind of ["send", "ibc", "delegate", "undelegate", "redelegate", "swap", "contract-execute"]) {
      const shown = texts(renderToStaticMarkup(<MsgCard m={{ kind, typeUrl: "/x.Msg", fields: {}, coins }} chainId="kava_2222-10" />));
      expect(shown.slice(-4), kind).toEqual(["0.000000000001 KAVA", "1,000,000 ukava", "0.0000000000025 USDT", "2,500,000 uusdt"]);
    }
  });

  it("does not repeat a fee it already shows in base units, or an empty one", () => {
    custom.chains = [suggested(hostile)];
    const unknown = show("kava_2222-10", [{ denom: "uother", amount: "5000" }]).join("");
    expect(unknown).toContain("5000 uother · gas 200,000");
    expect(unknown.match(/uother/g)).toHaveLength(1);
    expect(show("kava_2222-10", []).join("")).not.toContain("ukava");
  });

  it("lets a long fee wrap, so it can't push the next coin out of view", () => {
    const amount = [{ denom: "ujunk", amount: "9".repeat(76) }, { denom: "uhuahua", amount: "7000000" }];
    const html = renderToStaticMarkup(
      <SignApproval a={{ id: "1", type: "sign", origin: "https://site.example", chainId: "chihuahua-1", chainName: "Chain", signer: LONG, mode: "amino", messages: [], json: "{}", memo: "", fee: { amount, gas: "1" } }} footer={null} error={null} />,
    );
    const [, classes] = html.match(/<span class="([^"]*)">9{76} ujunk \+ 7 HUAHUA · gas/)!;
    expect(classes.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "[overflow-wrap:anywhere]"]));
  });

  it("shows only the formatted amounts on a built-in chain", () => {
    const coins = [{ denom: "uhuahua", amount: "250000000" }];
    const shown = show("chihuahua-1", coins, { messages: [{ kind: "send", typeUrl: "/x.Msg", fields: { to: LONG }, coins }], extras: { tip: { amount: coins } } }).join("");
    expect(shown).toContain("250 HUAHUA · gas 200,000");
    expect(shown).not.toContain("uhuahua");
  });
});
