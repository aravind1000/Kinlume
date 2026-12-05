// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findOverlappingControls } from "../e2e/support/accessibility";

function box(element: HTMLElement, left: number, top: number, width: number, height: number, border = 0) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: left, y: top, left, top, right: left + width, bottom: top + height, width, height,
    toJSON: () => ({}),
  });
  Object.defineProperties(element, {
    offsetWidth: { configurable: true, value: width },
    offsetHeight: { configurable: true, value: height },
    clientWidth: { configurable: true, value: width - border * 2 },
    clientHeight: { configurable: true, value: height - border * 2 },
    clientLeft: { configurable: true, value: border },
    clientTop: { configurable: true, value: border },
  });
}

function button(parent: HTMLElement, name: string, left: number, top: number, width = 80, height = 30) {
  const element = document.createElement("button");
  element.textContent = name;
  parent.append(element);
  box(element, left, top, width, height);
  return element;
}

function container(parent: HTMLElement, left: number, top: number, width: number, height: number) {
  const element = document.createElement("div");
  parent.append(element);
  box(element, left, top, width, height);
  return element;
}

describe("visible control overlap geometry", () => {
  beforeEach(() => {
    Object.defineProperties(document.documentElement, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    });
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("does not report a scrolled message action hidden behind a header", () => {
    const headerAction = button(document.body, "Hide context", 100, 110);
    const stream = container(document.body, 80, 150, 400, 200);
    stream.style.overflowY = "auto";
    const scrolledAction = button(stream, "Delete message", 100, 110);

    expect(findOverlappingControls([headerAction, scrolledAction])).toEqual([]);
  });

  it("still reports the visible intersection of a partially clipped control", () => {
    const stream = container(document.body, 80, 150, 400, 200);
    stream.style.overflowY = "auto";
    const partial = button(stream, "Partially visible", 100, 130, 80, 40);
    const overlapping = button(document.body, "Overlapping", 110, 145, 80, 20);

    const result = findOverlappingControls([partial, overlapping]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ width: 70, height: 15 });
  });

  it.each(["auto", "scroll", "hidden", "clip"])("clips controls behind %s overflow", (overflow) => {
    const stream = container(document.body, 80, 150, 400, 200);
    stream.style.overflowY = overflow;
    const clipped = button(stream, "Clipped", 100, 110);
    const outside = button(document.body, "Outside", 100, 110);

    expect(findOverlappingControls([clipped, outside])).toEqual([]);
  });

  it("preserves overflow on an axis that is not clipped", () => {
    const region = container(document.body, 80, 150, 400, 200);
    region.style.overflowX = "clip";
    region.style.overflowY = "visible";
    const overflowing = button(region, "Visible overflow", 100, 110);
    const outside = button(document.body, "Outside", 100, 110);

    expect(findOverlappingControls([overflowing, outside])).toHaveLength(1);
  });

  it("intersects every clipping ancestor and excludes their borders", () => {
    const outer = container(document.body, 80, 150, 400, 200);
    outer.style.overflowY = "auto";
    const inner = container(outer, 100, 140, 200, 100);
    box(inner, 100, 140, 200, 100, 4);
    inner.style.overflowX = "hidden";
    inner.style.overflowY = "hidden";
    const partial = button(inner, "Partially visible", 90, 130, 30, 40);
    const outside = button(document.body, "Outside", 100, 145, 30, 20);

    const result = findOverlappingControls([partial, outside]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ width: 16, height: 15 });
  });

  it("does not consider controls wholly outside the viewport visible", () => {
    const first = button(document.body, "Outside one", 100, -40);
    const second = button(document.body, "Outside two", 100, -40);
    expect(findOverlappingControls([first, second])).toEqual([]);
  });

  it("continues to detect genuine control overlap without a clipping ancestor", () => {
    const first = button(document.body, "First", 100, 100);
    const second = button(document.body, "Second", 120, 110);
    expect(findOverlappingControls([first, second])).toMatchObject([{ width: 60, height: 20 }]);
  });
});
