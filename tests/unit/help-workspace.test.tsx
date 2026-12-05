// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
import { HelpExperience, helpAnswers } from "@/components/nexus/help-experience";
import HelpPage, { metadata } from "@/app/(product)/help/page";
import { LegalDocumentPage } from "@/lib/legal/legal-document-page";
import { CURRENT_PRIVACY, CURRENT_TERMS } from "@/lib/legal";

beforeEach(() => { window.history.replaceState({}, "", "/help"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/help"); });

describe("compact help workspace", () => {
  it("renders the real route with collapsed, grouped answers and clear guidance", () => {
    render(<HelpPage />);
    expect(metadata.title).toBe("Help & privacy");
    expect(screen.getByRole("heading", { level: 1, name: "Help & privacy." })).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("15 answers to common questions");
    expect(document.querySelectorAll("details")).toHaveLength(15);
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "All topics" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/ticket|24\/7|response within/i)).toBeNull();
  });

  it("links the compact controls to existing account, privacy, email, and billing pages", () => {
    render(<HelpExperience />);
    const controls = screen.getByRole("region", { name: "Your controls" });
    const links = within(controls).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/settings?tab=privacy", "/settings?tab=account", "/settings?tab=notifications", "/billing"]);
  });

  it.each([
    ["Account & privacy", 6], ["Connections & messages", 4], ["Plans & referrals", 3], ["Discovery & AI", 2],
  ])("filters %s without making a network request", (label, count) => {
    const fetch = vi.spyOn(globalThis, "fetch");
    render(<HelpExperience />);
    fireEvent.click(screen.getByRole("button", { name: String(label) }));
    expect(document.querySelectorAll("details")).toHaveLength(Number(count));
    expect(screen.getByRole("status").textContent).toBe(`${count} answers in ${label}`);
    expect(screen.getByRole("button", { name: String(label) }).getAttribute("aria-pressed")).toBe("true");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("searches answer text and synonyms case-insensitively using all words", () => {
    render(<HelpExperience />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search help" }), { target: { value: "  EXPORT   json  " } });
    expect(document.querySelectorAll("details")).toHaveLength(1);
    expect(document.querySelector("details")?.id).toBe("account-data");
    expect(document.querySelector("details")?.open).toBe(true);
    expect(screen.getByRole("link", { name: "Open account controls" }).getAttribute("href")).toBe("/settings?tab=account");
    expect(screen.getByRole("status").textContent).toMatch(/^1 answer for/);
  });

  it("keeps search scoped to its selected topic", () => {
    render(<HelpExperience />);
    fireEvent.click(screen.getByRole("button", { name: "Connections & messages" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search help" }), { target: { value: "archive" } });
    expect(document.querySelectorAll("details")).toHaveLength(1);
    expect(document.querySelector("details")?.id).toBe("manage-messages");
  });

  it("provides a resettable empty state and restores search focus", () => {
    render(<HelpExperience />);
    fireEvent.click(screen.getByRole("button", { name: "Plans & referrals" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search help" }), { target: { value: "nonexistent feature" } });
    expect(screen.getByRole("heading", { name: "No matching answers" })).toBeDefined();
    expect(screen.getByRole("status").textContent).toContain("0 answers");
    fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
    expect(document.querySelectorAll("details")).toHaveLength(15);
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    expect(screen.getByRole("button", { name: "All topics" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("clears only the query while preserving the chosen topic", () => {
    render(<HelpExperience />);
    fireEvent.click(screen.getByRole("button", { name: "Plans & referrals" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "renewal" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear help search" }));
    expect(document.querySelectorAll("details")).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });

  it("opens a valid deep-linked answer on direct load", async () => {
    window.history.replaceState({}, "", "/help#profile-privacy");
    render(<HelpExperience />);
    await waitFor(() => expect((document.getElementById("profile-privacy") as HTMLDetailsElement).open).toBe(true));
    expect(document.querySelectorAll("details[open]")).toHaveLength(1);
  });

  it("restores an anchored answer after filtering it out", async () => {
    render(<HelpExperience />);
    fireEvent.click(screen.getByRole("button", { name: "Discovery & AI" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "compiler" } });
    fireEvent.click(screen.getByRole("link", { name: "How reporting and blocking work" }));
    await waitFor(() => expect((document.getElementById("report-and-block") as HTMLDetailsElement).open).toBe(true));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(document.querySelectorAll("details")).toHaveLength(15);
  });

  it("reopens the same hash after the reader closes the answer", async () => {
    window.history.replaceState({}, "", "/help#report-and-block");
    render(<HelpExperience />);
    await waitFor(() => expect((document.getElementById("report-and-block") as HTMLDetailsElement).open).toBe(true));
    act(() => { (document.getElementById("report-and-block") as HTMLDetailsElement).open = false; });
    fireEvent.click(screen.getByRole("link", { name: "How reporting and blocking work" }));
    await waitFor(() => expect((document.getElementById("report-and-block") as HTMLDetailsElement).open).toBe(true));
  });

  it("ignores unknown hashes and never treats search input as HTML", () => {
    window.history.replaceState({}, "", "/help#%E0%broken");
    render(<HelpExperience />);
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "<img src=x onerror=alert(1)>" } });
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("<img src=x onerror=alert(1)>");
    expect(screen.getByRole("searchbox").getAttribute("maxlength")).toBe("200");
  });

  it("links actual versioned policies, not an unimplemented guidelines page", () => {
    render(<HelpExperience />);
    const nav = screen.getByRole("navigation", { name: "Policy documents" });
    expect(within(nav).getByRole("link", { name: "Privacy policy" }).getAttribute("href")).toBe("/privacy");
    expect(within(nav).getByRole("link", { name: "Terms of use" }).getAttribute("href")).toBe("/terms");
    expect(within(nav).getByRole("link", { name: "Community rules" }).getAttribute("href")).toBe("/terms#legal-section-4");
    expect(helpAnswers.every((item) => item.href.startsWith("/") && !item.href.startsWith("//"))).toBe(true);
    expect(new Set(helpAnswers.map((item) => item.id)).size).toBe(helpAnswers.length);
  });
});

describe("compact public policy reader", () => {
  it.each([CURRENT_PRIVACY, CURRENT_TERMS])("keeps the complete $kind source and exposes section anchors", (document) => {
    render(<LegalDocumentPage document={document} />);
    const nav = screen.getByRole("navigation", { name: "Legal documents" });
    expect(within(nav).getByRole("link", { current: "page" }).getAttribute("href")).toBe(document.kind === "PRIVACY" ? "/privacy" : "/terms");
    expect(screen.getByText("Counsel approval pending")).toBeDefined();
    const contents = screen.getByText("On this page").closest("details") as HTMLDetailsElement;
    fireEvent.click(contents.querySelector("summary") as HTMLElement);
    for (const [index, section] of document.sections.entries()) {
      expect(within(contents).getByRole("link", { name: section.heading }).getAttribute("href")).toBe(`#legal-section-${index + 1}`);
      const target = window.document.getElementById(`legal-section-${index + 1}`);
      expect(target?.querySelector("h2")?.textContent).toBe(section.heading);
      for (const text of section.paragraphs) expect(within(target as HTMLElement).getByText(text)).toBeDefined();
      for (const text of "bullets" in section ? section.bullets : []) expect(within(target as HTMLElement).getByText(text)).toBeDefined();
    }
    expect(screen.getByRole("link", { name: "Back to top" }).getAttribute("href")).toBe("#legal-top");
  });
});
