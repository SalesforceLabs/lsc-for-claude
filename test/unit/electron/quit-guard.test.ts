import { describe, expect, it, vi } from "vitest";
import { holdQuitFor } from "../../../src-electron/quit-guard.js";

function quitEvent() {
  return { preventDefault: vi.fn() };
}

/** A stop the test finishes by hand. */
function pendingStop() {
  let finish: (ok: boolean) => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    finish = (ok) => (ok ? resolve() : reject(new Error("couldn't stop")));
  });
  return { promise, finish };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("holdQuitFor", () => {
  it("lets the quit go ahead when there is nothing to stop", () => {
    const stop = vi.fn(() => null);
    const quit = vi.fn();
    const onQuit = holdQuitFor(stop, quit);
    const event = quitEvent();
    onQuit(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("holds the quit until the stop finishes, then quits, and lets that quit through", async () => {
    const { promise, finish } = pendingStop();
    const stop = vi.fn(() => promise);
    const quit = vi.fn();
    const onQuit = holdQuitFor(stop, quit);

    const first = quitEvent();
    onQuit(first);
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    await settle();
    expect(quit).not.toHaveBeenCalled();

    finish(true);
    await settle();
    expect(quit).toHaveBeenCalledTimes(1);

    // The quit it asks for comes back through the same handler and must not be held again.
    const again = quitEvent();
    onQuit(again);
    expect(again.preventDefault).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("holds a second quit while the stop runs, without starting another stop", async () => {
    const { promise, finish } = pendingStop();
    const stop = vi.fn(() => promise);
    const quit = vi.fn();
    const onQuit = holdQuitFor(stop, quit);

    onQuit(quitEvent());
    const second = quitEvent();
    onQuit(second);
    expect(second.preventDefault).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);

    finish(true);
    await settle();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("still quits when the stop fails", async () => {
    const { promise, finish } = pendingStop();
    const quit = vi.fn();
    const onQuit = holdQuitFor(() => promise, quit);
    onQuit(quitEvent());
    finish(false);
    await settle();
    expect(quit).toHaveBeenCalledTimes(1);
  });
});
