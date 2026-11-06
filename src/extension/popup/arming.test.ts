import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVE_ARM_DELAY_MS, armDelay, NEXT_REQUEST_ARM_DELAY_MS, watchArming } from "./arming";

describe("armDelay", () => {
  it("needs the longer period for a request shown right after an answer", () => {
    expect(armDelay(undefined, 10_000)).toBe(APPROVE_ARM_DELAY_MS);
    expect(armDelay(10_000, 10_050)).toBe(NEXT_REQUEST_ARM_DELAY_MS);
    expect(armDelay(10_000, 60_000)).toBe(APPROVE_ARM_DELAY_MS);
  });
});

describe("watchArming", () => {
  let win: EventTarget;
  let doc: EventTarget & { visibilityState: string };
  let armed: boolean[];
  const last = () => armed[armed.length - 1];
  const fire = (t: EventTarget, type: string) => t.dispatchEvent(new Event(type));

  beforeEach(() => {
    vi.useFakeTimers();
    win = new EventTarget();
    doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    armed = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const watch = (delay = 700) => watchArming((a) => armed.push(a), delay, win, doc);

  it("arms after the delay, and presses before that restart it", () => {
    watch();
    vi.advanceTimersByTime(600);
    fire(win, "pointerdown");
    vi.advanceTimersByTime(600);
    expect(armed).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(last()).toBe(true);
  });

  it("does not stay armed once the window loses focus, and re-arms only after the delay on return", () => {
    watch();
    vi.advanceTimersByTime(700);
    fire(win, "blur");
    expect(last()).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(last()).toBe(false);
    fire(win, "focus");
    vi.advanceTimersByTime(699);
    expect(last()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(last()).toBe(true);
  });

  it("disarms a window armed unfocused when it gains focus", () => {
    watch();
    vi.advanceTimersByTime(700);
    fire(win, "focus");
    expect(last()).toBe(false);
  });

  it("disarms while hidden and needs the delay again when visible", () => {
    watch();
    vi.advanceTimersByTime(700);
    doc.visibilityState = "hidden";
    fire(doc, "visibilitychange");
    expect(last()).toBe(false);
    doc.visibilityState = "visible";
    fire(doc, "visibilitychange");
    vi.advanceTimersByTime(700);
    expect(last()).toBe(true);
  });

  it("is not stuck when no focus event follows a blur: a press starts the delay", () => {
    watch();
    vi.advanceTimersByTime(700);
    fire(win, "blur");
    fire(win, "pointerdown");
    vi.advanceTimersByTime(700);
    expect(last()).toBe(true);
  });

  it("stops after cleanup", () => {
    const stop = watch();
    stop();
    vi.advanceTimersByTime(700);
    fire(win, "blur");
    expect(armed).toEqual([]);
  });
});
