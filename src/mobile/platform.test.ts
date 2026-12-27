import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSitesOnReset, mobilePlatform } from "./platform";

describe("clearSitesOnReset", () => {
  it("clears site data once a reset has succeeded", async () => {
    const clear = vi.fn(async () => {});
    const handle = clearSitesOnReset(async () => "done", clear);
    await expect(handle({ type: "reset", password: "x" })).resolves.toBe("done");
    expect(clear).toHaveBeenCalledOnce();
  });

  it("keeps site data when the reset is refused", async () => {
    const clear = vi.fn(async () => {});
    const handle = clearSitesOnReset(() => Promise.reject(new Error("wrong password")), clear);
    await expect(handle({ type: "reset", password: "x" })).rejects.toThrow("wrong password");
    expect(clear).not.toHaveBeenCalled();
  });

  it("ignores other requests", async () => {
    const clear = vi.fn(async () => {});
    await clearSitesOnReset(async () => null, clear)({ type: "lock" });
    expect(clear).not.toHaveBeenCalled();
  });
});

describe("mobilePlatform", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tells the app about a lock apart from the changes dApps hear about", () => {
    vi.stubGlobal("window", { addEventListener() {} });
    const changed = vi.fn();
    const locked = vi.fn();
    const platform = mobilePlatform(changed, locked, () => {});
    platform.walletLocked?.();
    expect(locked).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    void platform.broadcastKeystoreChange();
    expect(changed).toHaveBeenCalledOnce();
    expect(locked).toHaveBeenCalledOnce();
  });
});
