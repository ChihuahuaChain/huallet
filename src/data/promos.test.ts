import { describe, expect, it } from "vitest";
import { BUNDLED_FEED, feedForCache, parseFeed, parsePromo } from "./promos";

const base = { id: "news", title: "Title", url: "https://tags.chihuahua.wtf/news", targets: ["huallet"] };

describe("promos feed", () => {
  it("parses the bundled copy", () => {
    expect(parseFeed(BUNDLED_FEED).map((p) => p.id)).toEqual(["dogtags", "predict", "burn"]);
  });

  it("keeps only Huallet entries with a safe https link", () => {
    expect(parsePromo({ ...base, targets: ["explorer"] })).toBeNull();
    expect(parsePromo({ ...base, url: "javascript:alert(1)" })).toBeNull();
    expect(parsePromo({ ...base, url: "http://tags.chihuahua.wtf" })).toBeNull();
    expect(parsePromo({ ...base, id: "Bad Id" })).toBeNull();
    expect(parsePromo(base)?.cta).toBe("Learn more");
  });

  it("links only to Chihuahua hosts", () => {
    for (const p of BUNDLED_FEED.promos) expect(parsePromo(p)?.url).toBe(p.url);
    for (const url of [
      "https://example.org",
      "https://tags.chihuahua.wtf.example.org",
      "https://tags.chihuahua.wtf@example.org",
      "https://user:pass@tags.chihuahua.wtf",
      "https://tags.chihuahua.wtf:8443",
      "https://notchihuahua.wtf",
    ]) {
      expect(parsePromo({ ...base, url })).toBeNull();
    }
    for (const url of ["https://chihuahua.wtf", "https://wm.chihuahua.wtf", "https://p2p.chihuahua.wtf/x"]) {
      expect(parsePromo({ ...base, url })?.url).toBe(url);
    }
  });

  it("caches only the entries it can show", () => {
    const other = { ...base, id: "other", targets: ["explorer"], body: "x".repeat(1000) };
    const phishing = { ...base, id: "bad", url: "https://example.org" };
    expect(feedForCache({ version: 1, extra: "y".repeat(1000), promos: [base, other, phishing, "junk"] })).toEqual({ promos: [base] });
    expect(feedForCache({ nope: 1 })).toEqual({ promos: [] });
  });

  it("honours weight 0 and the date window", () => {
    const now = Date.parse("2026-10-11T12:00:00Z");
    expect(parsePromo({ ...base, weight: 0 }, now)).toBeNull();
    expect(parsePromo({ ...base, start: "2026-10-12" }, now)).toBeNull();
    expect(parsePromo({ ...base, end: "2026-10-01" }, now)).toBeNull();
    expect(parsePromo({ ...base, start: "2026-10-01", end: "2026-10-31" }, now)?.id).toBe("news");
  });

  it("falls back to a default icon and accent, and drops duplicate ids", () => {
    const p = parsePromo({ ...base, icon: "nope", accent: "red" });
    expect(p?.accent).toBe("#F0A841");
    expect(p?.icon).toBeTruthy();
    expect(parseFeed({ promos: [base, { ...base, title: "Again" }] })).toHaveLength(1);
    expect(parseFeed({ nope: 1 })).toEqual([]);
  });
});
