// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NetworkOrbit } from "@/components/nexus/network-orbit";

const media = vi.fn(() => ({ matches: false }));

class TestPointerEvent extends MouseEvent {
  readonly pointerType: string;
  constructor(type: string, options: PointerEventInit = {}) {
    super(type, options);
    this.pointerType = options.pointerType ?? "mouse";
  }
}

beforeEach(() => {
  media.mockReturnValue({ matches: false });
  vi.stubGlobal("matchMedia", media);
  vi.stubGlobal("PointerEvent", TestPointerEvent);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function illustration() {
  const { container } = render(<NetworkOrbit />);
  const stage = container.querySelector<HTMLElement>("[data-orbit-stage]");
  if (!stage) throw new Error("Missing orbit stage");
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 360, width: 400, height: 360, toJSON: () => ({}) });
  return { container, stage };
}

it("has deterministic neutral SSR markup and no inline styles or fictitious people", () => {
  const markup = renderToString(<NetworkOrbit />);
  expect(markup).toContain('data-tilt-x="0"');
  expect(markup).toContain('data-tilt-y="0"');
  expect(markup).not.toContain("data-motion");
  expect(markup).not.toContain("style=");
  expect(markup).not.toMatch(/\d+%|compatibility/i);
});

it("keeps the illustration fixed while the pointer moves in any direction", () => {
  const { stage } = illustration();
  fireEvent.pointerMove(stage, { clientX: 390, clientY: 5, pointerType: "mouse" });
  expect(stage.dataset.tiltX).toBe("0");
  expect(stage.dataset.tiltY).toBe("0");
  fireEvent.pointerMove(stage, { clientX: -100, clientY: 900, pointerType: "mouse" });
  expect(stage.dataset.tiltX).toBe("0");
  expect(stage.dataset.tiltY).toBe("0");
  fireEvent.pointerLeave(stage);
  expect(stage.dataset.tiltX).toBe("0");
  expect(stage.dataset.tiltY).toBe("0");
});

it.each([false, true])("does not render pause or resume controls for compact=%s", (compact) => {
  const { container } = render(<NetworkOrbit compact={compact} />);
  expect(screen.queryByRole("button", { name: /pause|resume/i })).toBeNull();
  expect(container.querySelector("button")).toBeNull();
  expect(container.querySelector("[data-motion]")).toBeNull();
  expect(container.querySelector("[data-orbit-scene]")).not.toBeNull();
});

it("does not tilt for reduced motion or a coarse pointer", () => {
  media.mockReturnValue({ matches: true });
  const { stage } = illustration();
  fireEvent.pointerMove(stage, { clientX: 390, clientY: 5 });
  expect(stage.dataset.tiltX).toBe("0");
  expect(stage.dataset.tiltY).toBe("0");
  expect(media).not.toHaveBeenCalled();
});

it("does not intercept touch gestures, preserving normal scroll and pinch zoom", () => {
  const { stage } = illustration();
  fireEvent.pointerMove(stage, { clientX: 390, clientY: 5, pointerType: "touch" });
  expect(stage.dataset.tiltX).toBe("0");
  expect(stage.dataset.tiltY).toBe("0");
});

it("resets an interrupted pointer gesture", () => {
  const { stage } = illustration();
  fireEvent.pointerMove(stage, { clientX: 390, clientY: 5 });
  fireEvent.pointerCancel(stage);
  expect(stage.dataset.tiltX).toBe("0");
  expect(stage.dataset.tiltY).toBe("0");
});

it("keeps a compact variant without introducing inline styles", () => {
  const { container } = render(<NetworkOrbit compact />);
  expect(container.querySelector("[data-compact='true']")).not.toBeNull();
  expect(container.querySelector("[style]")).toBeNull();
});

it("includes a CSS-only motion opt-out before client hydration", () => {
  const css = readFileSync(resolve("src/components/nexus/network-orbit.module.css"), "utf8");
  expect(css).toContain("@media (prefers-reduced-motion: reduce), (pointer: coarse)");
  expect(css).toContain(".core { animation: none; }");
  expect(css).toContain(".stage .scene { transform: none !important; transition: none; }");
  expect(css).toContain("animation: float 7s ease-in-out infinite;");
  expect(css).not.toContain(".motionControl");
  expect(css).not.toContain("animation-play-state: paused;");
  expect(css).not.toContain(".stage[data-tilt");
  expect(css).not.toContain("touch-action: pan-y");
});
