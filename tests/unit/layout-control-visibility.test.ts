// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findOverlappingControls } from "../e2e/support/accessibility";

describe("layout checks respect native disclosure visibility", () => {
  beforeEach(() => {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ x: 10, y: 10, left: 10, top: 10, right: 90, bottom: 40, width: 80, height: 30, toJSON: () => ({}) });
  });
  afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });
  function fixture(open: boolean, inSummary = false) {
    const details = document.createElement("details"); details.open = open;
    const summary = document.createElement("summary"); summary.textContent = "Question"; details.append(summary);
    const hidden = document.createElement("button"); hidden.textContent = "Answer control"; (inSummary ? summary : details).append(hidden);
    const visible = document.createElement("button"); visible.textContent = "Visible control"; document.body.append(details, visible);
    return [hidden, visible];
  }
  it("ignores closed answer links even if the engine retains their rectangles", () => {
    expect(findOverlappingControls(fixture(false))).toEqual([]);
  });
  it("still detects overlapping controls inside open answers", () => {
    expect(findOverlappingControls(fixture(true))).toHaveLength(1);
  });
  it("does not exclude an interactive control in the visible summary", () => {
    expect(findOverlappingControls(fixture(false, true))).toHaveLength(1);
  });
});
