// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";

vi.mock("@/components/nexus/marketing-pricing", () => ({
  MarketingPricing: () => <section id="pricing" aria-labelledby="pricing-title"><h2 id="pricing-title">Choose the room you need to grow.</h2></section>,
}));
vi.mock("@/components/nexus/network-orbit", () => ({
  NetworkOrbit: ({ compact }: { compact?: boolean }) => <div data-network-orbit="" data-compact={compact} aria-hidden="true" />,
}));

import { MarketingPage } from "@/components/nexus/marketing-page";

beforeEach(() => {
  document.documentElement.dataset.theme = "light";
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
  localStorage.clear();
});

function themeButton() {
  // Both labels are deliberately server-rendered. Theme CSS exposes only the
  // appropriate label in browsers; jsdom does not load the application CSS.
  return screen.getByRole("button", { name: /Switch to dark theme.*Switch to light theme/u });
}

describe("compact public landing experience", () => {
  it("has one clear page title, visible brand landmarks and real authentication entry points", () => {
    const { container } = render(<MarketingPage />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Meet the people you didn't know you needed.");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
    expect(screen.getByRole("navigation", { name: "Marketing navigation" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Footer navigation" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Kinlume home" })).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Find your people" })).toHaveAttribute("href", "/signup");
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("link", { name: "Join now" })).toHaveAttribute("href", "/signup");
    expect(header.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
    expect(container.querySelector("[data-network-orbit]")).toHaveAttribute("data-compact", "true");
    expect(screen.queryByRole("button", { name: /pause|resume/i })).not.toBeInTheDocument();
  });

  it.each([
    ["Find collaborators", "Backend systems", "Product strategy", "Turn a shared product idea into a working prototype."],
    ["Grow my career", "Growing engineer", "Engineering mentor", "Get a fresh perspective on your next career step."],
    ["Build a team", "Startup founder", "Design partner", "Bring the right capabilities together around one goal."],
  ])("selects the %s example without presenting a fabricated member", (label, offer, match, outcome) => {
    const { container } = render(<MarketingPage />);
    const choice = screen.getByRole("button", { name: label });
    fireEvent.click(choice);
    expect(choice).toHaveAttribute("aria-pressed", "true");
    expect(choice).toHaveAttribute("aria-controls", "connection-example");
    expect(container.querySelectorAll(".hero-goal-picker button[aria-pressed='true']")).toHaveLength(1);
    const example = screen.getByRole("region", { name: "A connection example" });
    expect(example).toHaveAttribute("aria-live", "polite");
    expect(example).toHaveAttribute("aria-atomic", "true");
    expect(within(example).getByText("Example", { exact: true })).toBeInTheDocument();
    expect(example).toHaveTextContent(offer);
    expect(example).toHaveTextContent(match);
    expect(example).toHaveTextContent(outcome);
    expect(within(example).getAllByRole("listitem")).toHaveLength(3);
    expect(example.querySelector("img")).toBeNull();
    expect(example.textContent).not.toMatch(/\d+%|compatibility score|members? online/i);
  });

  it("provides native keyboard-operable disclosure semantics and truthful joining answers", () => {
    const { container } = render(<MarketingPage />);
    const questions = container.querySelector("#questions");
    expect(questions).not.toBeNull();
    const details = questions!.querySelectorAll("details");
    expect(details).toHaveLength(4);
    const labels = ["Is Kinlume free to join?", "How do introductions work?", "What can other people see?", "Who is Kinlume for?"];
    details.forEach((disclosure, index) => {
      const summary = disclosure.firstElementChild;
      expect(summary?.tagName).toBe("SUMMARY");
      expect(summary).toHaveTextContent(labels[index]!);
      expect(summary).not.toHaveAttribute("tabindex", "-1");
      expect(summary).not.toHaveAttribute("aria-hidden", "true");
      expect(disclosure.open).toBe(false);
      // Actual Enter/Space activation is covered by landing-refresh.spec.ts;
      // jsdom's click activation verifies these are native, not simulated, disclosures.
      fireEvent.click(summary!);
      expect(disclosure.open).toBe(true);
      fireEvent.click(summary!);
      expect(disclosure.open).toBe(false);
    });
    expect(details[0]).toHaveTextContent("Registration may require a launch invitation");
    expect(details[1]).toHaveTextContent("When the other person accepts");
    expect(details[2]).toHaveTextContent("without appearing on your public profile");
    expect(details[3]).toHaveTextContent("at least 18 to join");
  });

  it("resolves every in-page anchor and links useful features to actual protected routes", () => {
    const { container } = render(<MarketingPage />);
    const ids = [...container.querySelectorAll("[id]")].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    const anchors = container.querySelectorAll<HTMLAnchorElement>("a[href^='#']");
    expect(anchors.length).toBeGreaterThanOrEqual(5);
    for (const anchor of anchors) {
      const id = anchor.getAttribute("href")!.slice(1);
      expect(id).not.toBe("");
      expect(document.getElementById(id)).toBeInTheDocument();
    }
    const shortcuts = [...container.querySelectorAll<HTMLAnchorElement>("#possibilities a")];
    expect(shortcuts.map((anchor) => anchor.getAttribute("href"))).toEqual([
      "/discover", "/opportunities", "/circles", "/events", "/compiler", "/journeys",
    ]);
    expect(container.querySelector("#possibilities")).toHaveTextContent("Log in to explore member spaces.");
    expect(screen.getByRole("link", { name: "Read our privacy policy" })).toHaveAttribute("href", "/privacy");
    expect(within(screen.getByRole("navigation", { name: "Footer navigation" })).getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(container.querySelectorAll("a[href='#'], a[href^='javascript:']")).toHaveLength(0);
  });

  it("persists both theme choices without changing server-rendered button content", () => {
    render(<MarketingPage />);
    const button = themeButton();
    const originalContent = button.innerHTML;
    fireEvent.click(button);
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(localStorage.getItem("nexus-theme")).toBe("dark");
    expect(button.innerHTML).toBe(originalContent);
    fireEvent.click(button);
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(localStorage.getItem("nexus-theme")).toBe("light");
    expect(button.innerHTML).toBe(originalContent);
  });

  it("keeps theme switching available when browser storage is blocked", () => {
    render(<MarketingPage />);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Storage blocked", "SecurityError"); });
    expect(() => fireEvent.click(themeButton())).not.toThrow();
    expect(setItem).toHaveBeenCalledWith("nexus-theme", "dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(() => fireEvent.click(themeButton())).not.toThrow();
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
  });

  it("hydrates unchanged markup when the saved client theme differs from the server default", async () => {
    const serverMarkup = renderToString(<MarketingPage />);
    document.documentElement.dataset.theme = "dark";
    localStorage.setItem("nexus-theme", "dark");
    expect(renderToString(<MarketingPage />)).toBe(serverMarkup);
    const host = document.createElement("div");
    host.innerHTML = serverMarkup;
    const parsedMarkup = host.innerHTML;
    document.body.append(host);
    const recoverable: unknown[] = [];
    let root: Root | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(host, <MarketingPage />, { onRecoverableError: (error) => recoverable.push(error) });
      });
      expect(recoverable).toEqual([]);
      expect(host.innerHTML).toBe(parsedMarkup);
      expect(document.documentElement).toHaveAttribute("data-theme", "dark");
      expect(within(host).getByRole("button", { name: "Find collaborators" })).toHaveAttribute("aria-pressed", "true");
    } finally {
      if (root) await act(async () => root!.unmount());
      host.remove();
    }
  });
});
