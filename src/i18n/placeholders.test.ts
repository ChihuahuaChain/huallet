import { describe, expect, it } from "vitest";
import { en } from "./en";

const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const locales = import.meta.glob<string>("/src/i18n/locales/*.ts", { query: "?raw", import: "default", eager: true });

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("i18n placeholders", () => {
  it("every call to a key with placeholders passes values", () => {
    const missing: string[] = [];
    for (const [path, src] of Object.entries(sources)) {
      if (path.includes("/i18n/")) continue;
      for (const m of src.matchAll(/\bt\(\s*["']([\w.-]+)["']\s*\)/g)) {
        const text = (en as Record<string, string>)[m[1]];
        if (text && placeholders(text).length) missing.push(`${path}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every language has every text", () => {
    const missing = Object.entries(locales).flatMap(([path, src]) => {
      const keys = new Set([...src.matchAll(/^\s*"([\w.-]+)":/gm)].map((m) => m[1]));
      return Object.keys(en).filter((k) => !keys.has(k)).map((k) => `${path}: ${k}`);
    });
    expect(missing).toEqual([]);
  });

  it("translations use the same placeholders as English", () => {
    const mismatched: string[] = [];
    for (const [path, src] of Object.entries(locales)) {
      for (const m of src.matchAll(/"([\w.-]+)":\s*"((?:[^"\\]|\\.)*)"/g)) {
        const text = (en as Record<string, string>)[m[1]];
        if (text && placeholders(text).join() !== placeholders(m[2]).join()) mismatched.push(`${path}: ${m[1]}`);
      }
    }
    expect(mismatched).toEqual([]);
  });
});
