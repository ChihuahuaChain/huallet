export const APPROVE_ARM_DELAY_MS = 700;
/** Long enough that a tap meant for the answered request, or one reacting late to the change, can't reach the next. */
export const NEXT_REQUEST_ARM_DELAY_MS = 1_500;
const NEXT_REQUEST_WINDOW_MS = 5_000;

/** The arming delay of a request shown at `now`, given when this page last answered one. */
export function armDelay(lastAnswerAt: number | undefined, now: number): number {
  return lastAnswerAt !== undefined && now - lastAnswerAt < NEXT_REQUEST_WINDOW_MS ? NEXT_REQUEST_ARM_DELAY_MS : APPROVE_ARM_DELAY_MS;
}

/**
 * A page chooses when an approval appears, so a click already on its way must not land on Approve.
 * Reports whether Approve may act: only after `delayMs` in view without a further pointer press, and
 * again only after the same delay whenever the window has been away. Returns the cleanup.
 */
export function watchArming(
  setArmed: (armed: boolean) => void,
  delayMs: number,
  win: EventTarget = window,
  doc: EventTarget & { visibilityState: string } = document,
): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let done = false;
  const start = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      done = true;
      setArmed(true);
    }, delayMs);
  };
  // Presses still landing here mean the user hasn't read it yet. If a focus event never comes back,
  // as can happen in a WebView, the next press starts the delay, so the screen can't get stuck.
  const restart = () => {
    if (!done) start();
  };
  const disarm = () => {
    clearTimeout(timer);
    done = false;
    setArmed(false);
  };
  const refocused = () => {
    disarm();
    start();
  };
  const visibility = () => (doc.visibilityState === "visible" ? refocused() : disarm());
  start();
  win.addEventListener("pointerdown", restart, true);
  win.addEventListener("focus", refocused);
  win.addEventListener("blur", disarm);
  doc.addEventListener("visibilitychange", visibility);
  return () => {
    clearTimeout(timer);
    win.removeEventListener("pointerdown", restart, true);
    win.removeEventListener("focus", refocused);
    win.removeEventListener("blur", disarm);
    doc.removeEventListener("visibilitychange", visibility);
  };
}
