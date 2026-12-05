// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NexusMark } from "@/components/nexus/brand";
import { KINLUME_SYMBOL_PATHS } from "@/components/nexus/brand-symbol";

afterEach(cleanup);

it("keeps an accessible home link and the visible Kinlume name", () => {
  const { container } = render(<NexusMark />);
  expect(screen.getByRole("link", { name: "Kinlume home" }).getAttribute("href")).toBe("/home");
  expect(screen.getByText("Kinlume")).toBeTruthy();
  expect(container.querySelector(".nexus-mark")?.getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector("svg")?.getAttribute("focusable")).toBe("false");
  expect(container.querySelector("rect")).toBeNull();
});

it("preserves compact and custom-link contracts", () => {
  const { container } = render(<NexusMark compact href="/" />);
  expect(screen.getByRole("link", { name: "Kinlume home" }).getAttribute("href")).toBe("/");
  expect(container.querySelector(".nexus-brand-compact")).not.toBeNull();
  expect(container.querySelector(".nexus-wordmark")).toBeNull();
  expect(container.querySelectorAll("svg path")).toHaveLength(Object.values(KINLUME_SYMBOL_PATHS).length);
});

it("uses two connected ribbons instead of the retired spark symbol", () => {
  expect(Object.keys(KINLUME_SYMBOL_PATHS)).toEqual(["far", "near"]);
  const { container } = render(<NexusMark />);
  expect([...container.querySelectorAll("svg path")].map((path) => path.getAttribute("d")))
    .toEqual(Object.values(KINLUME_SYMBOL_PATHS));
});

it("renders deterministic CSP-compatible markup without client theme branching", () => {
  const markup = renderToString(<NexusMark />);
  expect(renderToString(<NexusMark />)).toBe(markup);
  expect(markup).not.toContain("style=");
  expect(markup).toContain('viewBox="0 0 32 32"');
});

it.each(["icon.svg", "icon-maskable.svg", "logo.svg", "kinlume-social.svg"])("shares the exact symbol geometry with %s", (asset) => {
  const svg = readFileSync(resolve("public", asset), "utf8");
  for (const path of Object.values(KINLUME_SYMBOL_PATHS)) expect(svg).toContain(`d="${path}"`);
  expect(svg).toMatch(/aria-label="Kinlume(?:"| — )/);
  expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
});

it("separates the open favicon from the safe-zone maskable app icon", () => {
  const manifest = JSON.parse(readFileSync(resolve("public/manifest.webmanifest"), "utf8")) as {
    icons: Array<{ src: string; purpose: string }>;
  };
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ src: "/icon.svg?v=kinlume-2", purpose: "any" }),
    expect.objectContaining({ src: "/icon-maskable.svg?v=kinlume-2", purpose: "maskable" }),
  ]));
  const maskable = readFileSync(resolve("public/icon-maskable.svg"), "utf8");
  expect(maskable).toContain('viewBox="0 0 64 64"');
  expect(maskable).toContain('transform="translate(16 16)"');
});

it("provides dark and forced-colour treatments without changing layout", () => {
  const css = readFileSync(resolve("src/components/nexus/brand.module.css"), "utf8");
  expect(css).toContain(':root[data-theme="dark"]');
  expect(css).toContain("@media (forced-colors: active)");
  expect(css).toContain("background: transparent");
  expect(css).not.toContain("animation:");
});
