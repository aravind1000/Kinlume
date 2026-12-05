import type { Theme } from "./theme";

type ActiveTransition = {
  theme: Theme;
  revision: number;
  view: ViewTransition | null;
  timeout: number;
  cleanup: () => void;
};

let revision = 0;
let active: ActiveTransition | null = null;
let settleFrame: number | null = null;
let settleTimeout: number | null = null;

function clearSettling() {
  if (settleFrame !== null) window.cancelAnimationFrame(settleFrame);
  if (settleTimeout !== null) window.clearTimeout(settleTimeout);
  settleFrame = null;
  settleTimeout = null;
  delete document.documentElement.dataset.themeSettling;
}

/** An instant fallback still avoids dozens of independent component fades. */
function updateWithoutMotion(update: () => void) {
  document.documentElement.dataset.themeSettling = "";
  try { update(); } catch (error) { clearSettling(); throw error; }
  if (typeof window.requestAnimationFrame === "function") {
    settleFrame = window.requestAnimationFrame(() => {
      settleFrame = window.requestAnimationFrame(clearSettling);
    });
  }
  // Hidden tabs can suspend frame callbacks. Never leave suppression behind.
  settleTimeout = window.setTimeout(clearSettling, 150);
}

function canReveal(): { motion: MediaQueryList } | null {
  if (typeof document.startViewTransition !== "function" || document.visibilityState !== "visible") return null;
  try {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    return !motion.matches
      && typeof CSS !== "undefined"
      && CSS.supports("mask-image", "linear-gradient(135deg, #000 45%, transparent 55%)") ? { motion } : null;
  } catch { return null; }
}

/** Latest requested selection, including the pre-snapshot callback window. */
export function pendingTheme(): Theme | null {
  return active?.theme ?? null;
}

export function cancelThemeTransition(): void {
  revision += 1;
  const previous = active;
  active = null;
  if (previous) {
    window.clearTimeout(previous.timeout);
    previous.cleanup();
    try { previous.view?.skipTransition(); } catch { /* Already completed. */ }
  }
  delete document.documentElement.dataset.themeTransition;
  clearSettling();
}

/** Only user selections opt into a snapshot reveal; never remount page content. */
export function transitionTheme(theme: Theme, update: () => void, animate: boolean): void {
  const interrupted = active !== null;
  cancelThemeTransition();
  const currentRevision = revision;
  const capability = animate && !interrupted ? canReveal() : null;
  if (!capability) {
    updateWithoutMotion(update);
    return;
  }

  const root = document.documentElement;
  root.dataset.themeTransition = theme;
  root.dataset.themeSettling = "";

  const state: ActiveTransition = { theme, revision: currentRevision, view: null, timeout: 0, cleanup: () => {} };
  active = state;
  let applied = false;
  const isCurrent = () => active === state && revision === state.revision;
  const apply = () => {
    if (!isCurrent() || applied) return;
    // A throwing update must not be retried by each rejected native promise.
    applied = true;
    update();
  };
  const finish = () => {
    if (!isCurrent()) return;
    window.clearTimeout(state.timeout);
    state.cleanup();
    active = null;
    delete root.dataset.themeTransition;
    clearSettling();
  };
  const finishWithoutMotion = () => {
    if (!isCurrent()) return;
    try { apply(); } catch {
      // A failed native callback must not create additional unhandled promise
      // rejections or retain its overlay. It has already been attempted once.
    } finally {
      try { state.view?.skipTransition(); } catch { /* Fall back to the real DOM. */ }
      finish();
      // Keep independent element transitions suppressed until the new DOM has
      // painted, including when a hidden tab stops animation frame callbacks.
      if (revision === currentRevision) updateWithoutMotion(() => {});
    }
  };

  const { motion } = capability;
  const reducedMotion = () => { if (motion.matches) finishWithoutMotion(); };
  const visibility = () => { if (document.visibilityState !== "visible") finishWithoutMotion(); };
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("resize", finishWithoutMotion);
  window.addEventListener("pagehide", finishWithoutMotion);
  window.visualViewport?.addEventListener("resize", finishWithoutMotion);
  if (typeof motion.addEventListener === "function") motion.addEventListener("change", reducedMotion);
  else motion.addListener?.(reducedMotion);
  state.cleanup = () => {
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("resize", finishWithoutMotion);
    window.removeEventListener("pagehide", finishWithoutMotion);
    window.visualViewport?.removeEventListener("resize", finishWithoutMotion);
    if (typeof motion.removeEventListener === "function") motion.removeEventListener("change", reducedMotion);
    else motion.removeListener?.(reducedMotion);
  };
  // Animation is enhancement only: a stalled/skipped snapshot must not prevent
  // the selected theme from applying or leave an input-blocking overlay alive.
  state.timeout = window.setTimeout(finishWithoutMotion, 1500);

  try {
    state.view = document.startViewTransition(apply);
    // Some implementations invoke the update synchronously; an event inside
    // that callback may already have cancelled the transition before return.
    if (!isCurrent()) {
      try { state.view.skipTransition(); } catch { /* Already finished. */ }
    }
    // ready rejects when the browser skips a snapshot (resize, hidden tab,
    // rapid interaction). finished still tracks cleanup; consume both paths.
    void state.view.ready.catch(finishWithoutMotion);
    void state.view.updateCallbackDone.catch(finishWithoutMotion);
    void state.view.finished.then(finish, finishWithoutMotion);
  } catch {
    finishWithoutMotion();
  }
}
