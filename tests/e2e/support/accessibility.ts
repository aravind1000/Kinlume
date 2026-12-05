import { expect, type Locator, type Page } from "@playwright/test";
import { compositeColor, contrastRatio, parseComputedColor, type Rgba } from "./color-contrast";

type AccessibilityProblem = { selector: string; problem: string };

export async function expectControlsWithinViewport(scope: Locator): Promise<void> {
  const clipped = await scope.locator("a[href], button, input:not([type='hidden']), select, textarea").evaluateAll((elements) => {
    const viewportWidth = document.documentElement.clientWidth;
    return elements.flatMap((element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
          const summary = Array.from(parent.children).find((child) => child.tagName === "SUMMARY");
          if (!summary?.contains(element)) return [];
        }
      }
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      if (style.display === "none" || style.visibility !== "visible" || bounds.width === 0 || bounds.height === 0) return [];
      // Deliberately horizontally scrolling collections are checked separately by their own feature tests.
      const scrollContainer = element.closest("[data-horizontal-scroll]");
      if (scrollContainer) return [];
      return bounds.left < -1 || bounds.right > viewportWidth + 1
        ? [{ element: element.outerHTML.slice(0, 180), left: bounds.left, right: bounds.right, viewportWidth }]
        : [];
    });
  });
  expect(clipped, `Visible controls extend beyond the viewport: ${JSON.stringify(clipped, null, 2)}`).toEqual([]);
}

// Keep this callback self-contained: Playwright serializes it into the page.
export function findOverlappingControls(elements: Element[]) {
  const clips = new Set(["auto", "scroll", "hidden", "clip"]);
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const visible = elements.flatMap((element) => {
    // Native closed <details> may retain child layout rectangles even though
    // the browser does not paint or expose its answer controls for interaction.
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
        const summary = Array.from(parent.children).find((child) => child.tagName === "SUMMARY");
        if (!summary?.contains(element)) return [];
      }
    }
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    if (style.display === "none" || style.visibility !== "visible" || style.opacity === "0" || bounds.width <= 0 || bounds.height <= 0) return [];

    // getBoundingClientRect reports the full layout box, including portions
    // scrolled behind a header. Only painted portions can overlap another
    // control. Keep partial rectangles instead of dropping clipped controls.
    let left = Math.max(0, bounds.left);
    let top = Math.max(0, bounds.top);
    let right = Math.min(viewportWidth, bounds.right);
    let bottom = Math.min(viewportHeight, bounds.bottom);
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const ancestorStyle = getComputedStyle(ancestor);
      if (ancestorStyle.display === "none" || ancestorStyle.opacity === "0") return [];
      const clipsX = clips.has(ancestorStyle.overflowX);
      const clipsY = clips.has(ancestorStyle.overflowY);
      if (!clipsX && !clipsY) continue;
      const ancestorBounds = ancestor.getBoundingClientRect();
      // Client dimensions exclude borders and scrollbars. Scale them to the
      // rendered rectangle so transformed containers retain their clip box.
      const scaleX = ancestor.offsetWidth ? ancestorBounds.width / ancestor.offsetWidth : 1;
      const scaleY = ancestor.offsetHeight ? ancestorBounds.height / ancestor.offsetHeight : 1;
      const clipLeft = ancestorBounds.left + ancestor.clientLeft * scaleX;
      const clipTop = ancestorBounds.top + ancestor.clientTop * scaleY;
      if (clipsX) {
        left = Math.max(left, clipLeft);
        right = Math.min(right, clipLeft + ancestor.clientWidth * scaleX);
      }
      if (clipsY) {
        top = Math.max(top, clipTop);
        bottom = Math.min(bottom, clipTop + ancestor.clientHeight * scaleY);
      }
      if (right <= left || bottom <= top) return [];
    }
    return right > left && bottom > top ? [{ element, left, top, right, bottom }] : [];
  });
  return visible.flatMap((first, index) => visible.slice(index + 1).flatMap((second) => {
    if (first.element.contains(second.element) || second.element.contains(first.element)) return [];
    const width = Math.min(first.right, second.right) - Math.max(first.left, second.left);
    const height = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
    return width > 1 && height > 1
      ? [{ first: first.element.outerHTML.slice(0, 150), second: second.element.outerHTML.slice(0, 150), width, height }]
      : [];
  }));
}

export async function expectNonOverlappingControls(scope: Locator): Promise<void> {
  const overlaps = await scope.locator("a[href], button, input:not([type='hidden']), select, textarea").evaluateAll(findOverlappingControls);
  expect(overlaps, `Interactive controls overlap: ${JSON.stringify(overlaps, null, 2)}`).toEqual([]);
}

export async function expectTextContrast(locator: Locator, minimum = 4.5): Promise<void> {
  await expect(locator).toBeVisible();
  const text = (await locator.textContent())?.trim();
  await expect.poll(async () => {
    const sample = await locator.evaluate((element) => {
      const backgrounds: string[] = [];
      let ancestor: Element | null = element;
      while (ancestor) {
        backgrounds.unshift(getComputedStyle(ancestor).backgroundColor);
        ancestor = ancestor.parentElement;
      }
      return { foreground: getComputedStyle(element).color, backgrounds };
    });
    const background = sample.backgrounds.reduce<Rgba>(
      (previous, current) => compositeColor(parseComputedColor(current), previous),
      [255, 255, 255, 1],
    );
    return contrastRatio(parseComputedColor(sample.foreground), background);
  }, { message: `Text '${text}' must have contrast of at least ${minimum}:1 after theme transitions` }).toBeGreaterThanOrEqual(minimum);
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(
    dimensions.document,
    `Page width ${dimensions.document}px exceeds its ${dimensions.viewport}px viewport`,
  ).toBeLessThanOrEqual(dimensions.viewport + 1);
}

export async function expectAccessibleSmoke(page: Page): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("lang", /\S+/);
  await expect(page).toHaveTitle(/Kinlume/i);
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.locator("main").first()).toBeVisible();

  const problems = await page.evaluate(() => {
    const results: AccessibilityProblem[] = [];
    const selectorFor = (element: Element): string => {
      if (element.id) return `#${CSS.escape(element.id)}`;
      const tag = element.tagName.toLowerCase();
      const classes = Array.from(element.classList).slice(0, 2).map((name) => `.${CSS.escape(name)}`).join("");
      return `${tag}${classes}`;
    };
    const visible = (element: Element): boolean => {
      const htmlElement = element as HTMLElement;
      const style = window.getComputedStyle(htmlElement);
      const bounds = htmlElement.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && bounds.width > 0 && bounds.height > 0;
    };
    const labelled = (element: Element): boolean => {
      const ariaLabel = element.getAttribute("aria-label")?.trim();
      if (ariaLabel) return true;
      const labelledBy = element.getAttribute("aria-labelledby")?.trim();
      if (labelledBy?.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())) return true;
      if (element.getAttribute("title")?.trim()) return true;
      if (element.textContent?.trim()) return true;
      if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
        if (Array.from(element.labels ?? []).some((label) => label.textContent?.trim())) return true;
        if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.placeholder.trim()) return true;
      }
      return false;
    };

    for (const element of document.querySelectorAll("a[href], button, input:not([type='hidden']), select, textarea, [role='button']")) {
      if (visible(element) && !labelled(element)) {
        results.push({ selector: selectorFor(element), problem: "Visible interactive control has no accessible name" });
      }
    }
    for (const image of document.querySelectorAll("img")) {
      if (!image.hasAttribute("alt")) {
        results.push({ selector: selectorFor(image), problem: "Image has no alt attribute" });
      }
    }
    const seenIds = new Set<string>();
    for (const element of document.querySelectorAll("[id]")) {
      if (seenIds.has(element.id)) {
        results.push({ selector: selectorFor(element), problem: `Duplicate id: ${element.id}` });
      }
      seenIds.add(element.id);
    }
    return results;
  });

  expect(problems, `Basic accessibility smoke failures: ${JSON.stringify(problems, null, 2)}`).toEqual([]);
}
