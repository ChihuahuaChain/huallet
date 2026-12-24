import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KeyFlow } from "./KeyFlow";
import { ImportSecret, ShowMnemonic } from "./parts";

const PHRASE_NOTE = "This phrase belongs to a post-quantum account";
const CLASSIC_NOTE = "If this phrase belongs to a post-quantum account, go back and choose &quot;Post-quantum account&quot;";
const noop = () => {};

describe("post-quantum accounts while adding an account", () => {
  it("are not offered before Chihuahua is known to accept them", () => {
    expect(renderToStaticMarkup(<KeyFlow withPassword defaultName="Account 1" onComplete={async () => {}} />)).not.toContain("Post-quantum account");
  });

  it("have their phrase labelled where it is written down", () => {
    expect(renderToStaticMarkup(<ShowMnemonic onNext={noop} postQuantum />)).toContain(PHRASE_NOTE);
    expect(renderToStaticMarkup(<ShowMnemonic onNext={noop} />)).not.toContain(PHRASE_NOTE);
  });

  it("are pointed out in the classic import only", () => {
    expect(renderToStaticMarkup(<ImportSecret onNext={noop} pointToPostQuantum />)).toContain(CLASSIC_NOTE);
    expect(renderToStaticMarkup(<ImportSecret onNext={noop} pointToPostQuantum postQuantum />)).not.toContain(CLASSIC_NOTE);
  });

  it("warn against typing in the phrase of a Ledger", () => {
    expect(renderToStaticMarkup(<ImportSecret onNext={noop} postQuantum />)).toContain("Never enter the recovery phrase of a Ledger here");
    expect(renderToStaticMarkup(<ImportSecret onNext={noop} pointToPostQuantum />)).not.toContain("Never enter the recovery phrase of a Ledger here");
  });

  it("are not mentioned by the classic import while they are not offered", () => {
    expect(renderToStaticMarkup(<ImportSecret onNext={noop} />)).not.toContain(CLASSIC_NOTE);
  });
});
