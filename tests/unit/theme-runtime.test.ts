// @vitest-environment jsdom
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let theme: typeof import("@/lib/ui/theme");
let media: MediaQueryList;
let stop: (() => void) | undefined;

beforeEach(async () => {
  vi.resetModules();
  theme = await import("@/lib/ui/theme");
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.head.replaceChildren();
  media = Object.assign(new EventTarget(), { matches: false, media: "(prefers-color-scheme: dark)" }) as MediaQueryList;
  vi.stubGlobal("matchMedia", vi.fn(() => media));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function systemPreference(dark: boolean) {
  Object.defineProperty(media, "matches", { value: dark, configurable: true });
  media.dispatchEvent(new Event("change"));
}

function expectTheme(value: "light" | "dark") {
  expect(document.documentElement.dataset.theme).toBe(value);
  expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe(theme.THEME_COLORS[value]);
}

function storageChange(value: string | null, key: string | null = theme.THEME_STORAGE_KEY, area = window.localStorage) {
  if (key === null) area.clear();
  else if (value === null) area.removeItem(key);
  else area.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value, storageArea: area }));
}

describe("theme before first paint", () => {
  it.each([
    { saved: null, dark: false, expected: "light" },
    { saved: null, dark: true, expected: "dark" },
    { saved: "light", dark: true, expected: "light" },
    { saved: "dark", dark: false, expected: "dark" },
    { saved: "invalid", dark: true, expected: "dark" },
    { saved: "", dark: false, expected: "light" },
  ] as const)("uses $expected for stored $saved with OS dark=$dark", ({ saved, dark, expected }) => {
    if (saved !== null) window.localStorage.setItem(theme.THEME_STORAGE_KEY, saved);
    systemPreference(dark);
    runInNewContext(theme.THEME_BOOTSTRAP_SCRIPT, { window, document, localStorage: window.localStorage });
    expectTheme(expected);
  });

  it("still uses the OS preference when access to storage throws", () => {
    systemPreference(true);
    runInNewContext(theme.THEME_BOOTSTRAP_SCRIPT, {
      window,
      document,
      get localStorage() { throw new Error("Storage denied"); },
    });
    expectTheme("dark");
  });

  it("has a usable light default when media queries are unavailable", () => {
    runInNewContext(theme.THEME_BOOTSTRAP_SCRIPT, { window: {}, document, localStorage: window.localStorage });
    expectTheme("light");
  });

  it("reuses its own browser-color meta across bootstrap, runtime mounts, and selections", () => {
    systemPreference(true);
    const context = { window, document, localStorage: window.localStorage };
    runInNewContext(theme.THEME_BOOTSTRAP_SCRIPT, context);
    const meta = document.querySelector('meta[name="theme-color"]');
    runInNewContext(theme.THEME_BOOTSTRAP_SCRIPT, context);
    stop = theme.synchronizeTheme();
    expectTheme("dark");
    theme.setTheme("light");
    expectTheme("light");
    stop();
    stop = theme.synchronizeTheme();
    expectTheme("light");
    expect(document.querySelector('meta[name="theme-color"]')).toBe(meta);
  });
});

describe("theme runtime", () => {
  it("follows OS changes without creating an explicit preference", () => {
    stop = theme.synchronizeTheme();
    expectTheme("light");
    systemPreference(true);
    expectTheme("dark");
    systemPreference(false);
    expectTheme("light");
    expect(window.localStorage.getItem(theme.THEME_STORAGE_KEY)).toBeNull();
  });

  it("ignores invalid stored values when following the OS", () => {
    window.localStorage.setItem(theme.THEME_STORAGE_KEY, "invalid");
    systemPreference(true);
    stop = theme.synchronizeTheme();
    expectTheme("dark");
    systemPreference(false);
    expectTheme("light");
  });

  it("restores a valid preference after a development remount and ignores OS changes", () => {
    window.localStorage.setItem(theme.THEME_STORAGE_KEY, "dark");
    stop = theme.synchronizeTheme();
    expectTheme("dark");
    document.documentElement.removeAttribute("data-theme");
    stop();
    stop = theme.synchronizeTheme();
    expectTheme("dark");
    systemPreference(false);
    expectTheme("dark");
  });

  it("applies and persists the same selection for all theme controls", () => {
    stop = theme.synchronizeTheme();
    expect(theme.setTheme("dark")).toBe(true);
    expectTheme("dark");
    expect(window.localStorage.getItem(theme.THEME_STORAGE_KEY)).toBe("dark");
    theme.toggleTheme();
    expectTheme("light");
    expect(window.localStorage.getItem(theme.THEME_STORAGE_KEY)).toBe("light");
    systemPreference(true);
    expectTheme("light");
  });

  it("keeps this tab's selection through OS changes and remounts when writes fail", () => {
    window.localStorage.setItem(theme.THEME_STORAGE_KEY, "light");
    stop = theme.synchronizeTheme();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage full"); });
    expect(theme.setTheme("dark")).toBe(false);
    expectTheme("dark");
    systemPreference(false);
    expectTheme("dark");
    stop();
    stop = theme.synchronizeTheme();
    expectTheme("dark");
  });

  it("uses the OS and allows a tab selection when storage reads and writes fail", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Storage denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage denied"); });
    systemPreference(true);
    stop = theme.synchronizeTheme();
    expectTheme("dark");
    expect(theme.setTheme("light")).toBe(false);
    systemPreference(true);
    expectTheme("light");
  });

  it("synchronizes another tab's saved preference, removal, and invalid values", () => {
    systemPreference(true);
    stop = theme.synchronizeTheme();
    theme.setTheme("dark");
    storageChange("light");
    expectTheme("light");
    systemPreference(true);
    expectTheme("light");
    storageChange(null);
    expectTheme("dark");
    storageChange("light");
    storageChange("invalid");
    expectTheme("dark");
    systemPreference(false);
    expectTheme("light");
  });

  it("returns to the OS default if another tab clears localStorage", () => {
    systemPreference(true);
    stop = theme.synchronizeTheme();
    theme.setTheme("light");
    storageChange(null, null);
    expectTheme("dark");
  });

  it("ignores unrelated storage keys and sessionStorage preferences", () => {
    stop = theme.synchronizeTheme();
    storageChange("dark", "unrelated");
    storageChange("dark", theme.THEME_STORAGE_KEY, window.sessionStorage);
    expectTheme("light");
  });

  it("removes listeners when unmounted", () => {
    stop = theme.synchronizeTheme();
    stop();
    systemPreference(true);
    storageChange("dark");
    expectTheme("light");
  });
});
