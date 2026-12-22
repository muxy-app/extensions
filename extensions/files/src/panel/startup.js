// Takes over the host calls that the inline script in panel/index.html makes
// before this code has loaded. They all start at once, so the tree waits for
// one round trip instead of a chain of them. The listing and git status are the
// project's own; the panel drops them when the terminal is on an SSH host.

/**
 * The calls under way, as promises by name (a call that couldn't start is
 * missing), or null when there are none or something they tell about changed
 * since. Only the first caller gets them. Subscribe to the events that outdate
 * them first, so none is missed in between.
 */
export function take_early() {
  const early = window.__early;
  if (!early) return null;
  window.__early = null;
  const { outdated, stops, ...calls } = early;
  for (const stop of stops) stop();
  if (outdated) return null;
  calls.panes = calls.panes?.catch(() => null);
  return calls;
}
