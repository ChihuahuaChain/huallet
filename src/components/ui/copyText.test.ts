import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNative } from "@/lib/native";
import { copyText } from ".";

let clip: string;
let readText: () => Promise<string>;
const listeners: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers();
  clip = "";
  readText = async () => clip;
  listeners.length = 0;
  vi.stubGlobal("navigator", {
    clipboard: {
      readText: () => readText(),
      writeText: async (t: string) => {
        clip = t;
      },
    },
  });
  vi.stubGlobal("window", { addEventListener: (_: string, cb: () => void) => listeners.push(cb) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setNative({ clipboard: undefined });
});

const refuseReads = () => {
  readText = () => Promise.reject(new Error("refused"));
};

describe("copyText", () => {
  it("clears a sensitive copy after the delay", async () => {
    await copyText("phrase", true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clip).toBe("");
  });

  it("leaves other copies alone", async () => {
    await copyText("address");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(clip).toBe("address");
  });

  it("still clears the phrase when reading is refused", async () => {
    refuseReads();
    await copyText("phrase", true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clip).toBe("");
  });

  it("does not erase this page's later copy when reading is refused", async () => {
    refuseReads();
    await copyText("phrase", true);
    await copyText("address");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(clip).toBe("address");
  });

  it("does not erase a copy made while the read is stalled", async () => {
    readText = () => new Promise(() => {});
    await copyText("phrase", true);
    await vi.advanceTimersByTimeAsync(60_000);
    await copyText("address");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(clip).toBe("address");
  });

  it("does not erase a later copy when retrying on focus", async () => {
    refuseReads();
    const write = navigator.clipboard.writeText;
    await copyText("phrase", true);
    navigator.clipboard.writeText = () => Promise.reject(new Error("not focused"));
    await vi.advanceTimersByTimeAsync(60_000);
    navigator.clipboard.writeText = write;
    await copyText("address");
    listeners.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(clip).toBe("address");
  });

  it("hands sensitive copies to the native clipboard and sets no page timer", async () => {
    const copy = vi.fn(async () => {});
    setNative({ clipboard: { copy } });
    await copyText("phrase", true);
    expect(copy).toHaveBeenCalledWith("phrase", 60_000);
    expect(clip).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps ordinary copies off the native path", async () => {
    const copy = vi.fn(async () => {});
    setNative({ clipboard: { copy } });
    await copyText("address");
    expect(copy).not.toHaveBeenCalled();
    expect(clip).toBe("address");
  });

  it("falls back to the page when the native copy fails", async () => {
    setNative({ clipboard: { copy: () => Promise.reject(new Error("no")) } });
    await copyText("phrase", true);
    expect(clip).toBe("phrase");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clip).toBe("");
  });
});
