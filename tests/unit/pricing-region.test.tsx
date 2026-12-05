// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePricingRegion, PRICING_STORAGE_KEY } from "@/lib/ui/pricing-region";
import { PricingRegionSelector } from "@/components/nexus/pricing-region-selector";

function Harness() {
  const { currency, setCurrency } = usePricingRegion();
  return <><output>{currency ?? "loading"}</output><PricingRegionSelector currency={currency} onChange={setCurrency} /></>;
}

beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: PRICING_STORAGE_KEY, storageArea: localStorage }));
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: PRICING_STORAGE_KEY, storageArea: localStorage })); });
  cleanup();
});

it("uses a saved region and persists manual changes across mounts", () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "INR");
  const first = render(<Harness />);
  expect(screen.getByRole("combobox", { name: "Pricing region" })).toHaveValue("INR");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "CAD" } });
  expect(localStorage.getItem(PRICING_STORAGE_KEY)).toBe("CAD");
  first.unmount();
  render(<Harness />);
  expect(screen.getByRole("combobox")).toHaveValue("CAD");
});

it("synchronizes mounted controls without reloading", () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "USD");
  render(<><Harness /><Harness /></>);
  fireEvent.change(screen.getAllByRole("combobox")[0]!, { target: { value: "EUR" } });
  expect(screen.getAllByRole("combobox")).toHaveLength(2);
  screen.getAllByRole("combobox").forEach((select) => expect(select).toHaveValue("EUR"));
});

it("synchronizes a real local-storage change from another tab", () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "USD");
  render(<Harness />);
  act(() => {
    localStorage.setItem(PRICING_STORAGE_KEY, "JPY");
    window.dispatchEvent(new StorageEvent("storage", { key: PRICING_STORAGE_KEY, newValue: "JPY", storageArea: localStorage }));
  });
  expect(screen.getByRole("combobox")).toHaveValue("JPY");
});

it("ignores invalid stored values", () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "not-a-currency");
  render(<Harness />);
  expect(screen.getByRole("combobox")).not.toHaveValue("not-a-currency");
  expect(screen.getByRole("combobox")).not.toHaveValue("");
});

it("keeps the selected currency for this tab when storage is denied", () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "USD");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
  render(<Harness />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "AED" } });
  expect(screen.getByRole("combobox")).toHaveValue("AED");
});

it("keeps server HTML deterministic and hydrates a saved currency without mismatch", async () => {
  localStorage.setItem(PRICING_STORAGE_KEY, "INR");
  const container = document.createElement("div");
  container.innerHTML = renderToString(<Harness />);
  expect(container.textContent).toContain("loading");
  document.body.appendChild(container);
  const recoverable = vi.fn();
  let root: Root | undefined;
  try {
    await act(async () => { root = hydrateRoot(container, <Harness />, { onRecoverableError: recoverable }); });
    expect(container.querySelector("select")).toHaveValue("INR");
    expect(recoverable).not.toHaveBeenCalled();
  } finally {
    await act(async () => { root?.unmount(); });
    container.remove();
  }
});
