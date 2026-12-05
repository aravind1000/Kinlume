import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
const block = css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/)?.[1] ?? "";
const tokens = Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[a-f0-9]{6})\s*;/g)].map((match) => [match[1], match[2]]));
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(foreground: string, background: string) { const a = luminance(foreground); const b = luminance(background); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }
describe("dark theme readability", () => {
  it.each(["--ink", "--ink-soft", "--muted", "--muted-2", "--brand", "--danger", "--success"])("keeps %s readable on all content surfaces", (text) => {
    for (const surface of ["--bg", "--surface", "--surface-raised", "--surface-muted"]) expect(contrast(tokens[text]!, tokens[surface]!)).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps primary actions and focus indicators legible", () => {
    expect(contrast("#10283a", tokens["--accent"]!)).toBeGreaterThanOrEqual(4.5);
    for (const surface of ["--surface", "--surface-muted", "--surface-raised"]) {
      expect(contrast(tokens["--line-strong"]!, tokens[surface]!)).toBeGreaterThanOrEqual(3);
    }
    expect(css).toContain(':root[data-theme="dark"] :focus-visible { outline-color: var(--brand); }');
  });
  it("keeps notification counts and sign-up step numbers legible", () => {
    expect(contrast("#ffffff", "#b24040")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["--surface"]!, tokens["--brand"]!)).toBeGreaterThanOrEqual(4.5);
    const authCss = readFileSync(new URL("../../src/components/nexus/auth-forms.module.css", import.meta.url), "utf8");
    expect(authCss).toMatch(/\[aria-current="step"\] > span\s*\{[^}]*color: var\(--surface\)/);
  });
});
