import { readFileSync } from "node:fs";
import { compositeColor, contrastRatio, parseComputedColor, type Rgba } from "../e2e/support/color-contrast";

const stylesheet = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
const palettes = [
  ["light", /:root\s*\{([^}]+)\}/u],
  ["dark", /:root\[data-theme="dark"\]\s*\{([^}]+)\}/u],
] as const;

describe.each(palettes)("%s design-token contrast", (_name, pattern) => {
  const block = pattern.exec(stylesheet)?.[1];
  if (!block) throw new Error("Theme declaration was not found.");
  const tokens = new Map([...block.matchAll(/--([\w-]+):\s*#([\da-f]{6});/gu)].map((match) => [match[1]!, match[2]!]));
  function token(name: string): Rgba {
    const hex = tokens.get(name);
    if (!hex) throw new Error(`Theme color ${name} is missing.`);
    return [Number.parseInt(hex.slice(0, 2), 16), Number.parseInt(hex.slice(2, 4), 16), Number.parseInt(hex.slice(4, 6), 16), 1];
  }
  it.each([
    ["ink", "bg"], ["ink-soft", "surface"], ["muted", "surface"], ["muted", "bg"],
    ["brand", "brand-soft"], ["brand-strong", "brand-soft"],
    ["violet", "violet-soft"], ["coral", "coral-soft"], ["blue", "blue-soft"],
    ["gold", "gold-soft"], ["rose", "rose-soft"], ["danger", "danger-soft"],
  ])("keeps %s text readable on %s", (foreground, background) => {
    expect(contrastRatio(token(foreground), token(background))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("browser color contrast assertions", () => {
  it("parses opaque, comma-separated and modern alpha colors", () => {
    expect(parseComputedColor("rgb(18, 33, 59)")).toEqual([18, 33, 59, 1]);
    expect(parseComputedColor("rgba(18, 33, 59, 0.5)")).toEqual([18, 33, 59, 0.5]);
    expect(parseComputedColor("rgb(18 33 59 / 0.5)")).toEqual([18, 33, 59, 0.5]);
  });

  it.each(["#ffffff", "red", "rgb(256, 0, 0)", "rgba(0, 0, 0, 2)", "rgb(NaN, 0, 0)", "rgb(1, 2)"])(
    "fails closed for unsupported or invalid color %s", (color) => {
      expect(() => parseComputedColor(color)).toThrow();
    },
  );

  it("uses WCAG relative luminance rather than a brightness approximation", () => {
    expect(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1])).toBe(21);
    expect(contrastRatio([255, 255, 255, 1], [255, 255, 255, 1])).toBe(1);
    expect(contrastRatio([118, 118, 118, 1], [255, 255, 255, 1])).toBeGreaterThan(4.5);
    expect(contrastRatio([119, 119, 119, 1], [255, 255, 255, 1])).toBeLessThan(4.5);
  });

  it("composites transparent surfaces and text before measuring contrast", () => {
    expect(compositeColor([0, 0, 0, 0.5], [255, 255, 255, 1])).toEqual([127.5, 127.5, 127.5, 1]);
    expect(compositeColor([0, 0, 0, 0], [0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
    expect(contrastRatio([0, 0, 0, 0], [255, 255, 255, 1])).toBe(1);
  });
});
