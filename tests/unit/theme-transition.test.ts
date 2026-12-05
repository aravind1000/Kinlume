// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Theme = "light" | "dark";
type TransitionModule = typeof import("@/lib/ui/theme-transition");

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  // Native ready can reject when skipped even if nobody awaited it. Keep the
  // mock itself handled while still exposing its rejected promise to runtime.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function browserTransition() {
  const ready = deferred();
  const updated = deferred();
  const finished = deferred();
  const native = {
    ready: ready.promise,
    updateCallbackDone: updated.promise,
    finished: finished.promise,
    skipTransition: vi.fn(),
  };
  let callback: (() => void | Promise<void>) | undefined;
  const start = vi.fn((update: () => void | Promise<void>) => {
    callback = update;
    return native;
  });
  return {
    native, start, ready, updated, finished,
    async update() {
      if (!callback) throw new Error("The native transition has not started");
      await callback();
      updated.resolve();
      await flushPromises();
    },
  };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

let runtime: TransitionModule;
let native: ReturnType<typeof browserTransition>;
let originalTransition: PropertyDescriptor | undefined;

function installNative(value: unknown) {
  Object.defineProperty(document, "startViewTransition", { configurable: true, value });
}

function apply(theme: Theme) {
  return vi.fn(() => { document.documentElement.dataset.theme = theme; });
}

function expectClean() {
  expect(document.documentElement.hasAttribute("data-theme-transition")).toBe(false);
  expect(document.documentElement.hasAttribute("data-theme-settling")).toBe(false);
  expect(runtime.pendingTheme()).toBeNull();
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  originalTransition = Object.getOwnPropertyDescriptor(document, "startViewTransition");
  native = browserTransition();
  installNative(native.start);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("CSS", { supports: vi.fn(() => true) });
  vi.stubGlobal("matchMedia", vi.fn((query: string) => Object.assign(new EventTarget(), {
    media: query,
    matches: false,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  })));
  document.documentElement.dataset.theme = "light";
  document.documentElement.removeAttribute("data-theme-transition");
  document.documentElement.removeAttribute("data-theme-settling");
  document.body.replaceChildren();
  window.localStorage.clear();
  runtime = await import("@/lib/ui/theme-transition");
});

afterEach(() => {
  runtime?.cancelThemeTransition();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalTransition) Object.defineProperty(document, "startViewTransition", originalTransition);
  else Reflect.deleteProperty(document, "startViewTransition");
  document.documentElement.removeAttribute("data-theme-transition");
  document.documentElement.removeAttribute("data-theme-settling");
});

describe("corner-to-corner theme transition", () => {
  it("applies automatic changes immediately without a snapshot", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, false);
    expect(update).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(native.start).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expectClean();
  });

  it.each(["missing API", "reduced motion", "hidden document", "missing CSS", "unsupported mask-image"])(
    "falls back immediately for %s",
    async (reason) => {
      if (reason === "missing API") installNative(undefined);
      if (reason === "reduced motion") vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
      if (reason === "hidden document") vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      if (reason === "missing CSS") vi.stubGlobal("CSS", undefined);
      if (reason === "unsupported mask-image") vi.stubGlobal("CSS", { supports: vi.fn(() => false) });
      const update = apply("dark");
      runtime.transitionTheme("dark", update, true);
      expect(update).toHaveBeenCalledOnce();
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(native.start).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expectClean();
    },
  );

  it.each(["dark", "light"] as const)("coordinates one native snapshot for %s and cleans up after completion", async (target) => {
    document.documentElement.dataset.theme = target === "dark" ? "light" : "dark";
    const update = apply(target);
    runtime.transitionTheme(target, update, true);
    expect(native.start).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
    expect(runtime.pendingTheme()).toBe(target);
    expect(document.documentElement.dataset.themeTransition).toBe(target);
    await native.update();
    native.ready.resolve();
    await flushPromises();
    expect(update).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe(target);
    expect(runtime.pendingTheme()).toBe(target);
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expectClean();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not clone content, add inline styles, replace focused fields, or move the page", async () => {
    const input = document.createElement("input");
    input.value = "Unsent message stays intact";
    document.body.append(input);
    input.focus();
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    await native.update();
    expect(document.body.children).toHaveLength(1);
    expect(document.body.firstElementChild).toBe(input);
    expect(input.value).toBe("Unsent message stays intact");
    expect(document.activeElement).toBe(input);
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
    expect(scroll).not.toHaveBeenCalled();
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expectClean();
  });

  it("applies the theme when starting a native snapshot throws", async () => {
    native.start.mockImplementation(() => { throw new DOMException("Unavailable", "InvalidStateError"); });
    const update = apply("dark");
    expect(() => runtime.transitionTheme("dark", update, true)).not.toThrow();
    expect(update).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("dark");
    await vi.runAllTimersAsync();
    expectClean();
  });

  it("keeps the selected theme when snapshot readiness rejects", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    await native.update();
    native.ready.reject(new DOMException("Snapshot skipped", "AbortError"));
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expectClean();
  });

  it("cleans up after rejected completion without applying a theme twice", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    await native.update();
    native.ready.resolve();
    native.finished.reject(new Error("Browser transition failed"));
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expectClean();
  });

  it("cancels an older request and immediately applies the newest rapid selection", async () => {
    const oldUpdate = apply("dark");
    const latestUpdate = apply("light");
    runtime.transitionTheme("dark", oldUpdate, true);
    runtime.transitionTheme("light", latestUpdate, true);
    expect(native.start).toHaveBeenCalledOnce();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    expect(latestUpdate).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("light");
    // The browser can still execute a queued update after skipTransition.
    await native.update();
    native.ready.reject(new DOMException("Superseded", "AbortError"));
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(oldUpdate).not.toHaveBeenCalled();
    expect(latestUpdate).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("light");
    expectClean();
  });

  it("does not let stale transition settlement clear a newer transition", async () => {
    runtime.transitionTheme("dark", apply("dark"), true);
    runtime.transitionTheme("light", apply("light"), true);
    await vi.runAllTimersAsync();
    const newer = browserTransition();
    installNative(newer.start);
    runtime.transitionTheme("dark", apply("dark"), true);
    expect(runtime.pendingTheme()).toBe("dark");
    await native.update();
    native.ready.reject(new DOMException("Previous request skipped", "AbortError"));
    native.finished.resolve();
    await flushPromises();
    expect(document.documentElement.dataset.themeTransition).toBe("dark");
    expect(runtime.pendingTheme()).toBe("dark");
    await newer.update();
    newer.ready.resolve();
    newer.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expectClean();
  });

  it("cancels on cleanup and makes a late queued callback harmless", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    runtime.cancelThemeTransition();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    await native.update();
    native.ready.reject(new DOMException("Cancelled", "AbortError"));
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(update).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.theme).toBe("light");
    expectClean();
  });

  it("recovers after 1500ms if native callbacks and promises never settle", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(update).toHaveBeenCalledOnce();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.theme).toBe("dark");
    await vi.runAllTimersAsync();
    expectClean();
    await native.update();
    native.ready.reject(new DOMException("Timed out", "AbortError"));
    native.finished.resolve();
    await flushPromises();
    expect(update).toHaveBeenCalledOnce();
    expectClean();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not repeat an applied update when the completion watchdog expires", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    await native.update();
    native.ready.resolve();
    await vi.advanceTimersByTimeAsync(1500);
    expect(update).toHaveBeenCalledOnce();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expectClean();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still applies the latest selection if skipTransition itself throws", async () => {
    runtime.transitionTheme("dark", apply("dark"), true);
    native.native.skipTransition.mockImplementation(() => { throw new Error("Already skipped"); });
    const update = apply("light");
    expect(() => runtime.transitionTheme("light", update, true)).not.toThrow();
    expect(update).toHaveBeenCalledOnce();
    await native.update();
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(document.documentElement.dataset.theme).toBe("light");
    expectClean();
  });

  it("detects feathered mask support without depending on clip-path", async () => {
    const supports = vi.fn((property: string) => property === "mask-image");
    vi.stubGlobal("CSS", { supports });
    runtime.transitionTheme("dark", apply("dark"), true);
    expect(supports).toHaveBeenCalledWith("mask-image", "linear-gradient(135deg, #000 45%, transparent 55%)");
    expect(native.start).toHaveBeenCalledOnce();
    await native.update();
    native.finished.resolve();
    await flushPromises();
    expectClean();
  });

  it.each(["resize", "pagehide", "hidden tab", "reduced motion"])("settles immediately when %s interrupts a pending snapshot", async (reason) => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", vi.fn(() => media));
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    if (reason === "hidden tab") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "reduced motion") {
      media.matches = true;
      media.dispatchEvent(new Event("change"));
    } else window.dispatchEvent(new Event(reason));
    expect(update).toHaveBeenCalledOnce();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    expect(runtime.pendingTheme()).toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.hasAttribute("data-theme-transition")).toBe(false);
    // Suppression remains briefly so the fallback itself cannot trigger fades.
    expect(document.documentElement.hasAttribute("data-theme-settling")).toBe(true);
    await vi.runAllTimersAsync();
    expectClean();
    await native.update();
    native.finished.resolve();
    await flushPromises();
    expect(update).toHaveBeenCalledOnce();
    expectClean();
  });

  it("does not abort for a still-visible document or a false reduced-motion update", async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", vi.fn(() => media));
    runtime.transitionTheme("dark", apply("dark"), true);
    document.dispatchEvent(new Event("visibilitychange"));
    media.dispatchEvent(new Event("change"));
    expect(native.native.skipTransition).not.toHaveBeenCalled();
    expect(runtime.pendingTheme()).toBe("dark");
    await native.update();
    native.finished.resolve();
    await flushPromises();
    expectClean();
  });

  it("removes interruption listeners after normal completion and cancellation", async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", vi.fn(() => media));
    const removeMotion = vi.spyOn(media, "removeEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    const removeDocument = vi.spyOn(document, "removeEventListener");
    runtime.transitionTheme("dark", apply("dark"), true);
    await native.update();
    native.finished.resolve();
    await flushPromises();
    expect(removeMotion).toHaveBeenCalledWith("change", expect.any(Function));
    expect(removeWindow).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(removeWindow).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(removeDocument).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    window.dispatchEvent(new Event("resize"));
    expect(native.native.skipTransition).not.toHaveBeenCalled();
    const newer = browserTransition();
    installNative(newer.start);
    const update = apply("light");
    runtime.transitionTheme("light", update, true);
    runtime.cancelThemeTransition();
    window.dispatchEvent(new Event("pagehide"));
    media.matches = true;
    media.dispatchEvent(new Event("change"));
    expect(update).not.toHaveBeenCalled();
    expect(newer.native.skipTransition).toHaveBeenCalledOnce();
    expect(removeMotion).toHaveBeenCalledTimes(2);
    expectClean();
  });

  it("handles a native readiness rejection immediately even if finished never settles", async () => {
    const update = apply("dark");
    runtime.transitionTheme("dark", update, true);
    native.ready.reject(new DOMException("Snapshot aborted", "AbortError"));
    await flushPromises();
    expect(update).toHaveBeenCalledOnce();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    expect(runtime.pendingTheme()).toBeNull();
    await vi.runAllTimersAsync();
    expectClean();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("consumes callback rejection and never retries an update that threw", async () => {
    const update = vi.fn(() => { throw new Error("DOM update unavailable"); });
    runtime.transitionTheme("dark", update, true);
    await expect(native.update()).rejects.toThrow("DOM update unavailable");
    native.updated.reject(new Error("Callback rejected"));
    native.ready.reject(new Error("Snapshot rejected"));
    native.finished.reject(new Error("Transition rejected"));
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenCalledOnce();
    expectClean();
  });

  it("cleans suppression if an instant DOM update throws", () => {
    expect(() => runtime.transitionTheme("dark", () => { throw new Error("DOM update unavailable"); }, false)).toThrow("DOM update unavailable");
    expectClean();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans a rejected snapshot even when its fallback DOM update throws", async () => {
    const update = vi.fn(() => { throw new Error("DOM update unavailable"); });
    runtime.transitionTheme("dark", update, true);
    native.ready.reject(new DOMException("Snapshot aborted", "AbortError"));
    await flushPromises();
    native.finished.reject(new Error("Transition failed"));
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenCalledOnce();
    expectClean();
  });

  it("falls back when the media query API throws instead of leaving theme flags", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => { throw new Error("Unavailable"); }));
    const update = apply("dark");
    expect(() => runtime.transitionTheme("dark", update, true)).not.toThrow();
    expect(native.start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expectClean();
  });

  it("uses the already-checked media query rather than querying browser support twice", async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    const matchMedia = vi.fn().mockReturnValueOnce(media).mockImplementation(() => { throw new Error("Second query unavailable"); });
    vi.stubGlobal("matchMedia", matchMedia);
    const update = apply("dark");
    expect(() => runtime.transitionTheme("dark", update, true)).not.toThrow();
    expect(matchMedia).toHaveBeenCalledOnce();
    await native.update();
    native.finished.resolve();
    await flushPromises();
    expect(update).toHaveBeenCalledOnce();
    expectClean();
  });

  it("skips a synchronously-created native view if its update already triggered resize", async () => {
    native.start.mockImplementation((callback) => {
      void callback();
      return native.native;
    });
    const update = vi.fn(() => {
      document.documentElement.dataset.theme = "dark";
      window.dispatchEvent(new Event("resize"));
    });
    runtime.transitionTheme("dark", update, true);
    expect(update).toHaveBeenCalledOnce();
    expect(native.native.skipTransition).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expectClean();
  });
});

describe("theme controls during a native reveal", () => {
  it("persists the requested preference before the browser runs its update callback", async () => {
    const theme = await import("@/lib/ui/theme");
    expect(theme.setTheme("dark", { animate: true })).toBe(true);
    expect(window.localStorage.getItem(theme.THEME_STORAGE_KEY)).toBe("dark");
    expect(runtime.pendingTheme()).toBe("dark");
    expect(theme.currentTheme()).toBe("light");
    await native.update();
    expect(theme.currentTheme()).toBe("dark");
  });

  it("bases a rapid second toggle on the pending choice, not the stale root attribute", async () => {
    const theme = await import("@/lib/ui/theme");
    theme.toggleTheme();
    expect(runtime.pendingTheme()).toBe("dark");
    theme.toggleTheme();
    expect(window.localStorage.getItem(theme.THEME_STORAGE_KEY)).toBe("light");
    expect(theme.currentTheme()).toBe("light");
    expect(native.start).toHaveBeenCalledOnce();
    await native.update();
    native.finished.resolve();
    await flushPromises();
    await vi.runAllTimersAsync();
    expect(theme.currentTheme()).toBe("light");
    expectClean();
  });

  it("keeps the tab-local choice usable when preference storage is blocked", async () => {
    const theme = await import("@/lib/ui/theme");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage denied"); });
    expect(theme.setTheme("dark", { animate: true })).toBe(false);
    expect(runtime.pendingTheme()).toBe("dark");
    await native.update();
    expect(theme.currentTheme()).toBe("dark");
    native.finished.resolve();
    await flushPromises();
    const stop = theme.synchronizeTheme();
    expect(theme.currentTheme()).toBe("dark");
    stop();
    expectClean();
  });

  it("lets a newer cross-tab preference cancel a queued reveal without animating again", async () => {
    const theme = await import("@/lib/ui/theme");
    const stop = theme.synchronizeTheme();
    try {
      theme.toggleTheme();
      window.dispatchEvent(new StorageEvent("storage", {
        key: theme.THEME_STORAGE_KEY,
        newValue: "light",
        storageArea: window.localStorage,
      }));
      expect(theme.currentTheme()).toBe("light");
      expect(native.start).toHaveBeenCalledOnce();
      await native.update();
      native.finished.resolve();
      await flushPromises();
      await vi.runAllTimersAsync();
      expect(theme.currentTheme()).toBe("light");
      expectClean();
    } finally { stop(); }
  });
});
