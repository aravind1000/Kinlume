import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { appUrl, loginViaApi } from "./support/nexus";

type Theme = "light" | "dark";
type TransitionSample = {
  theme: string | undefined;
  direction: string | undefined;
  settling: boolean;
  animationName: string;
  duration: number;
  frames: ComputedKeyframe[];
  maskImage: string;
  maskSize: string;
  rootTransform: string;
  bodyTransform: string;
  rootOpacity: string;
  bodyOpacity: string;
};
type TransitionProbe = {
  started: number;
  pause: boolean;
  samples: TransitionSample[];
  held: Animation[];
};
type ProbeWindow = Window & { __kinlumeThemeProbe?: TransitionProbe };

/** Observe the real API; only pause the theme snapshot for a deterministic screenshot. */
async function installTransitionProbe(page: Page, options: { pause?: boolean; unavailable?: boolean } = {}) {
  await page.addInitScript(({ pause, unavailable }) => {
    if (!localStorage.getItem("nexus-theme")) localStorage.setItem("nexus-theme", "light");
    const probe: TransitionProbe = { started: 0, pause: Boolean(pause), samples: [], held: [] };
    (window as ProbeWindow).__kinlumeThemeProbe = probe;
    if (unavailable) {
      Object.defineProperty(document, "startViewTransition", { value: undefined, configurable: true });
      return;
    }
    const nativeStart = document.startViewTransition?.bind(document);
    if (!nativeStart) return;
    document.startViewTransition = (...args) => {
      probe.started += 1;
      const transition = nativeStart(...args);
      void transition.ready.then(() => {
        for (const animation of document.getAnimations()) {
          if (!(animation instanceof CSSAnimation) || !animation.animationName.startsWith("kinlume-theme-to-")) continue;
          const duration = Number(animation.effect?.getComputedTiming().duration);
          if (probe.pause) {
            animation.pause();
            // The ease-out curve is roughly halfway through its visual sweep
            // at 20% of elapsed time, exposing the feathered diagonal clearly.
            animation.currentTime = duration * 0.20;
            probe.held.push(animation);
          }
          probe.samples.push({
            theme: document.documentElement.dataset.theme,
            direction: document.documentElement.dataset.themeTransition,
            settling: document.documentElement.hasAttribute("data-theme-settling"),
            animationName: animation.animationName,
            duration,
            frames: animation.effect instanceof KeyframeEffect ? animation.effect.getKeyframes() : [],
            maskImage: getComputedStyle(document.documentElement, "::view-transition-new(root)").maskImage,
            maskSize: getComputedStyle(document.documentElement, "::view-transition-new(root)").maskSize,
            rootTransform: getComputedStyle(document.documentElement).transform,
            bodyTransform: getComputedStyle(document.body).transform,
            rootOpacity: getComputedStyle(document.documentElement).opacity,
            bodyOpacity: getComputedStyle(document.body).opacity,
          });
        }
      }).catch(() => { /* Superseded native snapshots reject ready by design. */ });
      return transition;
    };
  }, options);
}

async function expectSettled(page: Page, theme: Theme) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-transition");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-settling");
  expect(await page.evaluate(() => localStorage.getItem("nexus-theme"))).toBe(theme);
  expect(await page.evaluate(() => document.getAnimations().filter((animation) =>
    animation instanceof CSSAnimation && animation.animationName.startsWith("kinlume-theme-to-") && animation.playState !== "finished",
  ).length)).toBe(0);
}

async function expectCornerReveal(page: Page, theme: Theme, sampleIndex: number) {
  await expect.poll(() => page.evaluate(() => (window as ProbeWindow).__kinlumeThemeProbe?.samples.length ?? 0)).toBe(sampleIndex + 1);
  const sample = await page.evaluate((index) => (window as ProbeWindow).__kinlumeThemeProbe?.samples[index], sampleIndex);
  expect(sample).toMatchObject({ theme, direction: theme, settling: true, animationName: `kinlume-theme-to-${theme}`, rootTransform: "none", bodyTransform: "none", rootOpacity: "1", bodyOpacity: "1" });
  expect(sample?.duration).toBe(420);
  expect(sample?.maskSize).toBe("300% 300%");
  expect(sample?.maskImage).toMatch(theme === "dark"
    ? /^linear-gradient\((?:to (?:bottom left|left bottom)|225deg),/u
    : /^linear-gradient\((?:to (?:top right|right top)|45deg),/u);
  expect(sample?.maskImage).toMatch(/48%.*52%/u);
  const frames = sample?.frames ?? [];
  expect(frames.length).toBeGreaterThanOrEqual(2);
  const initialPosition = theme === "dark" ? "20% 80%" : "80% 20%";
  const finalPosition = theme === "dark" ? "80% 20%" : "20% 80%";
  // Chromium exposes the unprefixed CSS shorthand as WebKit-prefixed
  // longhands in native KeyframeEffect snapshots. Check both axes, rather
  // than replacing endpoint verification with the current computed value.
  const maskPosition = (frame: ComputedKeyframe | undefined) => String(frame?.maskPosition
    ?? `${String(frame?.maskPositionX ?? frame?.webkitMaskPositionX)} ${String(frame?.maskPositionY ?? frame?.webkitMaskPositionY)}`);
  expect(maskPosition(frames[0])).toBe(initialPosition);
  expect(maskPosition(frames.at(-1))).toBe(finalPosition);
  for (const frame of frames) {
    expect(frame).not.toHaveProperty("clipPath");
    expect(frame).not.toHaveProperty("transform");
    expect(frame).not.toHaveProperty("opacity");
  }
}

async function resumeReveal(page: Page) {
  await page.evaluate(() => {
    const probe = (window as ProbeWindow).__kinlumeThemeProbe;
    if (!probe) return;
    for (const animation of probe.held.splice(0)) animation.play();
  });
}

test.describe("corner-to-corner theme reveal", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Native transition geometry is verified in Chromium at explicit desktop/mobile widths.");
    test.setTimeout(60_000);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  });

  for (const viewport of [
    { width: 320, height: 740 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
    { width: 844, height: 390 },
  ]) {
    test(`landing switches in opposite corners without page movement at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      const violations = await installCspRecorder(page);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await installTransitionProbe(page, { pause: true });
      await page.goto(appUrl("/"));
      await page.getByRole("button", { name: "Grow my career", exact: true }).click();
      const heading = page.getByRole("heading", { level: 1 });
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      const initialBounds = await heading.boundingBox();
      for (const [index, theme] of (["dark", "light"] as const).entries()) {
        await page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true }).click();
        await expectCornerReveal(page, theme, index);
        await page.screenshot({ path: testInfo.outputPath(`theme-reveal-${viewport.width}x${viewport.height}-${theme}.png`), animations: "allow" });
        await resumeReveal(page);
        await expectSettled(page, theme);
        await expect(page.getByRole("button", { name: `Switch to ${theme === "dark" ? "light" : "dark"} theme`, exact: true })).toBeFocused();
        expect(await heading.boundingBox()).toEqual(initialBounds);
        expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual({ x: 0, y: 0 });
        await expect(page.getByRole("button", { name: "Grow my career", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expectNoHorizontalOverflow(page);
      }
      await page.reload();
      await expectSettled(page, "light");
      expect(await page.evaluate(() => (window as ProbeWindow).__kinlumeThemeProbe?.started)).toBe(0);
      expect(errors).toEqual([]);
      expect(violations).toEqual([]);
    });
  }

  for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    test(`touch switches both directions without movement at ${viewport.width}x${viewport.height}`, async ({ browser }, testInfo) => {
      const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: "light", reducedMotion: "no-preference" });
      try {
        const page = await context.newPage();
        const violations = await installCspRecorder(page);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await installTransitionProbe(page, { pause: true });
        await page.goto(appUrl("/"));
        expect(await page.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
        await page.getByRole("button", { name: "Grow my career", exact: true }).tap();
        await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
        const heading = page.getByRole("heading", { level: 1 });
        const bounds = await heading.boundingBox();
        for (const [index, theme] of (["dark", "light"] as const).entries()) {
          await page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true }).tap();
          await expectCornerReveal(page, theme, index);
          await page.screenshot({ path: testInfo.outputPath(`theme-touch-${viewport.width}-${theme}.png`), animations: "allow" });
          await resumeReveal(page);
          await expectSettled(page, theme);
          await expect(page.getByRole("button", { name: "Grow my career", exact: true })).toHaveAttribute("aria-pressed", "true");
          await expect(page.getByRole("button", { name: `Switch to ${theme === "dark" ? "light" : "dark"} theme`, exact: true })).toBeFocused();
          expect(await heading.boundingBox()).toEqual(bounds);
          expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual({ x: 0, y: 0 });
          await expectNoHorizontalOverflow(page);
        }
        expect(await page.evaluate(() => (window as ProbeWindow).__kinlumeThemeProbe?.started)).toBe(2);
        expect(errors).toEqual([]);
        expect(violations).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test("mobile More menu stays open, aligned and keyboard-focused while switching", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const violations = await installCspRecorder(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installTransitionProbe(page, { pause: true });
    await loginViaApi(page, "creator", testInfo);
    await page.goto(appUrl("/home"));
    const trigger = page.getByRole("button", { name: "More navigation", exact: true });
    await trigger.click();
    const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
    await expect(menu).toHaveCSS("transform", "none");
    const bounds = await menu.boundingBox();
    await menu.getByRole("button", { name: "Switch to dark theme", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expectCornerReveal(page, "dark", 0);
    await page.screenshot({ path: testInfo.outputPath("theme-reveal-mobile-menu.png"), animations: "allow" });
    await resumeReveal(page);
    await expectSettled(page, "dark");
    await expect(menu).toBeVisible();
    expect(await menu.boundingBox()).toEqual(bounds);
    await expect(menu.getByRole("button", { name: "Switch to light theme", exact: true })).toBeFocused();
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("settings appearance uses the reveal without losing a form draft or scroll position", async ({ page }, testInfo) => {
    const violations = await installCspRecorder(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installTransitionProbe(page, { pause: true });
    await loginViaApi(page, "engineer", testInfo);
    await page.goto(appUrl("/settings?tab=account"));
    const select = page.getByRole("combobox", { name: "Color theme", exact: true });
    await expect(select).toBeVisible();
    const draft = page.getByLabel("Current password", { exact: true });
    await draft.fill("Unsaved appearance test draft");
    await select.scrollIntoViewIfNeeded();
    await select.focus();
    const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    await select.selectOption("dark");
    await expectCornerReveal(page, "dark", 0);
    await resumeReveal(page);
    await expectSettled(page, "dark");
    await expect(select).toBeFocused();
    await expect(select).toHaveValue("dark");
    await expect(draft).toHaveValue("Unsaved appearance test draft");
    expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual(scroll);
    await expect(page.getByRole("status").filter({ hasText: "Theme saved on this device." })).toBeVisible();
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  for (const fallback of ["reduced motion", "unavailable API"] as const) {
    test(`${fallback} applies instantly without starting an animation`, async ({ page }) => {
      const violations = await installCspRecorder(page);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      if (fallback === "reduced motion") await page.emulateMedia({ reducedMotion: "reduce" });
      await installTransitionProbe(page, { unavailable: fallback === "unavailable API" });
      await page.goto(appUrl("/"));
      for (const theme of ["dark", "light"] as const) {
        await page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true }).click();
        await expectSettled(page, theme);
      }
      expect(await page.evaluate(() => (window as ProbeWindow).__kinlumeThemeProbe?.started)).toBe(0);
      expect(errors).toEqual([]);
      expect(violations).toEqual([]);
    });
  }

  test("enabling reduced motion during either reveal cancels snapshots without moving or resetting the page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const violations = await installCspRecorder(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installTransitionProbe(page, { pause: true });
    await page.goto(appUrl("/"));
    await page.getByRole("button", { name: "Grow my career", exact: true }).click();
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    const heading = page.getByRole("heading", { level: 1 });
    const bounds = await heading.boundingBox();

    for (const [index, theme] of (["dark", "light"] as const).entries()) {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true }).click();
      await expectCornerReveal(page, theme, index);
      // Do not resume the paused native animation: the preference-change
      // listener must finish it and release the real snapshot itself.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expectSettled(page, theme);
      await expect(page.getByRole("button", { name: `Switch to ${theme === "dark" ? "light" : "dark"} theme`, exact: true })).toBeFocused();
      await expect(page.getByRole("button", { name: "Grow my career", exact: true })).toHaveAttribute("aria-pressed", "true");
      expect(await heading.boundingBox()).toEqual(bounds);
      expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual({ x: 0, y: 0 });
      await expectNoHorizontalOverflow(page);
    }

    await page.getByRole("button", { name: "Switch to dark theme", exact: true }).click();
    await expectSettled(page, "dark");
    expect(await page.evaluate(() => (window as ProbeWindow).__kinlumeThemeProbe?.started)).toBe(2);
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("rapid repeated requests keep the last choice and clean up snapshot state", async ({ page }) => {
    const violations = await installCspRecorder(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installTransitionProbe(page);
    await page.goto(appUrl("/"));
    const toggle = page.getByRole("button", { name: "Switch to dark theme", exact: true });
    // Same hydrated element and real React click handler, deliberately in one frame.
    await toggle.evaluate((button) => {
      if (!(button instanceof HTMLButtonElement)) throw new Error("Expected the actual theme button");
      button.click();
      button.click();
      button.click();
    });
    await expectSettled(page, "dark");
    await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();
    await expectSettled(page, "light");
    await page.reload();
    await expectSettled(page, "light");
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("loading and another tab's saved preference do not animate the current page", async ({ page, context }) => {
    const violations = await installCspRecorder(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installTransitionProbe(page);
    await page.goto(appUrl("/"));
    await expectSettled(page, "light");
    const secondTab = await context.newPage();
    await secondTab.goto(appUrl("/login"));
    await secondTab.evaluate(() => localStorage.setItem("nexus-theme", "dark"));
    await expectSettled(page, "dark");
    expect(await page.evaluate(() => (window as ProbeWindow).__kinlumeThemeProbe?.started)).toBe(0);
    await secondTab.close();
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });
});
