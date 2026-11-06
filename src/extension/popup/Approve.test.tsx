import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MsgCard } from "./Approve";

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

  it("shows a contract message as its original text", () => {
    const text = '{"a":1,"a":2,"n":12345678901234567890}';
    expect(render("curve-buy", { contract: LONG, msg: text })).toContain(text.replaceAll('"', "&quot;"));
  });
});
