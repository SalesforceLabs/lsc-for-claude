/**
 * A quit handler (`before-quit` / `will-quit`) that holds the quit while `stop` finishes, then quits.
 * `stop` returns null when there is nothing to stop, and the quit goes ahead at once. Quitting again
 * while it runs is held too, and waits for the same stop rather than starting another; once it has
 * finished, the quit goes through. A stop that fails still ends in a quit.
 */
export function holdQuitFor(
  stop: () => Promise<unknown> | null,
  quit: () => void,
): (event: { preventDefault(): void }) => void {
  let stopping: Promise<void> | null = null;
  let stopped = false;
  return (event) => {
    if (stopped) return;
    if (!stopping) {
      const work = stop();
      if (!work) return;
      stopping = work
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          stopped = true;
          quit();
        });
    }
    event.preventDefault();
  };
}
