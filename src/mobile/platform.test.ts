import { describe, expect, it, vi } from "vitest";
import { clearSitesOnReset } from "./platform";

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
