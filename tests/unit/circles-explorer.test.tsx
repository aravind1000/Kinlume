// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
import { CirclesExplorer } from "@/components/nexus/network-spaces";
import { NexusApiError } from "@/components/nexus/api-client";

function circle(id: string, name: string, joined = false) {
  return { id, name, description: `Practical discussions and helpful people in ${name}.`, category: "Engineering", visibility: "PUBLIC", memberCount: 12, tags: ["Engineering", "Mentoring"], members: joined ? [{ status: "ACTIVE", role: "MEMBER", invitedAt: null }] : [] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function stubCatalog(circles = [circle("builders", "Practical Builders"), circle("mentors", "Mentor Exchange", true)]) {
  mocks.request.mockImplementation(async (url: string) => {
    if (url === "/api/circles/invitations") return { invitations: [] };
    if (url.startsWith("/api/circles?")) return { circles };
    throw new Error(`Unexpected request: ${url}`);
  });
}

async function ready() {
  await screen.findByRole("heading", { level: 3, name: "Practical Builders" });
}

function openBrief() {
  const toggle = screen.getByText("Discussion brief", { exact: true });
  fireEvent.click(toggle);
}

describe("compact Circle explorer", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("renders real compact communities without a duplicate ranking tab or oversized hero", async () => {
    stubCatalog();
    const { container } = render(<CirclesExplorer />);
    await ready();
    expect(screen.getByRole("heading", { level: 1, name: "Circles" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 2, name: "Explore Circles" })).toBeDefined();
    expect(container.querySelectorAll('article.circle-card[data-presentation="compact"]')).toHaveLength(2);
    expect(screen.getByRole("button", { name: "For you" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Largest" })).toBeNull();
    expect(screen.queryByText("Your Circles, without the noise.")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Explore Circles" })).getByText("2 Circles", { exact: true })).toBeDefined();
  });

  it("submits trimmed server searches, clears them, and keeps the search input focused", async () => {
    stubCatalog();
    render(<CirclesExplorer />);
    await ready();
    const input = screen.getByPlaceholderText("Search Circles, topics, or expertise");
    fireEvent.change(input, { target: { value: "  Distributed systems  " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url === "/api/circles?limit=30&view=recommended&q=Distributed+systems")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Clear Circle search" }));
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
    expect(document.activeElement).toBe(input);
    await waitFor(() => expect(mocks.request.mock.calls.filter(([url]) => url === "/api/circles?limit=30&view=recommended")).toHaveLength(2));
  });

  it("retains the server search when switching to joined communities and exposes tab state", async () => {
    stubCatalog();
    render(<CirclesExplorer />);
    await ready();
    fireEvent.change(screen.getByPlaceholderText("Search Circles, topics, or expertise"), { target: { value: "Mentor" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url === "/api/circles?limit=30&view=recommended&q=Mentor")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Your Circles" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url === "/api/circles?limit=30&view=joined&q=Mentor")).toBe(true));
    expect(screen.getByRole("button", { name: "Your Circles" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("heading", { level: 2, name: "Your communities" })).toBeDefined();
  });

  it("ignores late catalog responses from an older tab", async () => {
    const older = deferred<unknown>();
    const joined = deferred<unknown>();
    mocks.request.mockImplementation((url: string) => {
      if (url === "/api/circles/invitations") return Promise.resolve({ invitations: [] });
      return url.includes("view=joined") ? joined.promise : older.promise;
    });
    render(<CirclesExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Your Circles" }));
    await act(async () => joined.resolve({ circles: [circle("mine", "My Community", true)] }));
    await screen.findByRole("heading", { level: 3, name: "My Community" });
    await act(async () => older.resolve({ circles: [circle("stale", "Stale Catalog")] }));
    expect(screen.queryByRole("heading", { name: "Stale Catalog" })).toBeNull();
    expect(screen.getByRole("heading", { name: "My Community" })).toBeDefined();
  });

  it("shows a retryable error without placeholder cards and reloads successfully", async () => {
    let attempts = 0;
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/invitations") return { invitations: [] };
      if (++attempts === 1) throw new NexusApiError("Service unavailable", 503, "SERVICE_UNAVAILABLE");
      return { circles: [circle("builders", "Practical Builders")] };
    });
    const { container } = render(<CirclesExplorer />);
    await screen.findByRole("button", { name: "Try again" });
    expect(container.querySelectorAll("article.circle-card")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready();
    expect(attempts).toBe(2);
  });

  it("does not authorize a discussion summary before joining a Circle", async () => {
    stubCatalog([circle("builders", "Practical Builders")]);
    render(<CirclesExplorer />);
    await ready();
    openBrief();
    expect(screen.queryByRole("button", { name: "Generate brief" })).toBeNull();
    expect(screen.getByText("Join a Circle to generate a brief, or open Your Circles to choose a community.", { exact: true })).toBeDefined();
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/summary"))).toBe(false);
  });

  it("grounds a brief in the explicitly selected joined Circle and retains its themes", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/invitations") return { invitations: [] };
      if (url.endsWith("/summary")) return { summary: { summary: "Members discussed review turnaround and accessible onboarding.", themes: ["Code review", "Accessibility"] } };
      return { circles: [circle("builders", "Practical Builders", true), circle("mentors", "Mentor Exchange", true)] };
    });
    render(<CirclesExplorer />);
    await ready();
    openBrief();
    fireEvent.change(screen.getByRole("combobox", { name: "Circle to summarize" }), { target: { value: "mentors" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    await screen.findByText("Members discussed review turnaround and accessible onboarding.", { exact: true });
    expect(mocks.request.mock.calls.some(([url, options]) => url === "/api/circles/mentors/summary" && options?.method === "POST")).toBe(true);
    expect(mocks.request.mock.calls.some(([url]) => url === "/api/circles/builders/summary")).toBe(false);
    expect(screen.getByText("Code review", { exact: true })).toBeDefined();
    expect(screen.getByText("Accessibility", { exact: true })).toBeDefined();
  });

  it("rejects late private discussion text after switching the Circle selection", async () => {
    const oldBrief = deferred<unknown>();
    mocks.request.mockImplementation((url: string) => {
      if (url === "/api/circles/invitations") return Promise.resolve({ invitations: [] });
      if (url.endsWith("/summary")) return oldBrief.promise;
      return Promise.resolve({ circles: [circle("builders", "Practical Builders", true), circle("mentors", "Mentor Exchange", true)] });
    });
    render(<CirclesExplorer />);
    await ready();
    openBrief();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Circle to summarize" }), { target: { value: "mentors" } });
    await act(async () => oldBrief.resolve({ summary: { summary: "Older Circle discussion content must not appear under another Circle.", themes: [] } }));
    expect(screen.queryByText("Older Circle discussion content must not appear under another Circle.", { exact: true })).toBeNull();
  });

  it("aborts a pending brief when a new collection is requested", async () => {
    const oldBrief = deferred<unknown>();
    let summarySignal: AbortSignal | undefined;
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url === "/api/circles/invitations") return Promise.resolve({ invitations: [] });
      if (url.endsWith("/summary")) { summarySignal = options?.signal ?? undefined; return oldBrief.promise; }
      return Promise.resolve({ circles: [circle("builders", "Practical Builders", true)] });
    });
    render(<CirclesExplorer />);
    await ready();
    openBrief();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    expect(summarySignal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Your Circles" }));
    expect(summarySignal?.aborted).toBe(true);
    await act(async () => oldBrief.resolve({ summary: { summary: "An outdated brief must not survive a collection change.", themes: [] } }));
    expect(screen.queryByText("An outdated brief must not survive a collection change.", { exact: true })).toBeNull();
  });

  it("does not replace a summary error with invented content and allows retry", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/invitations") return { invitations: [] };
      if (url.endsWith("/summary")) throw new NexusApiError("You can generate another brief tomorrow.", 429, "PLAN_LIMIT_REACHED");
      return { circles: [circle("builders", "Practical Builders", true)] };
    });
    render(<CirclesExplorer />);
    await ready();
    openBrief();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    expect((await screen.findByRole("alert")).textContent).toContain("You can generate another brief tomorrow.");
    expect(screen.getByRole("button", { name: "Generate brief" }).hasAttribute("disabled")).toBe(false);
  });

  it("rejects malformed AI summary data with a retryable error", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/invitations") return { invitations: [] };
      if (url.endsWith("/summary")) return { summary: { summary: "  ", themes: ["Not a usable response"] } };
      return { circles: [circle("builders", "Practical Builders", true)] };
    });
    render(<CirclesExplorer />);
    await ready();
    openBrief();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be generated");
    expect(screen.queryByText("Not a usable response", { exact: true })).toBeNull();
    expect(screen.getByRole("button", { name: "Generate brief" }).hasAttribute("disabled")).toBe(false);
  });

  it("validates trimmed creation fields and enforces description and rules limits", async () => {
    stubCatalog();
    render(<CirclesExplorer />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Create Circle" }));
    const dialog = screen.getByRole("dialog", { name: "Create a Circle" });
    fireEvent.change(within(dialog).getByLabelText("Name", { exact: true }), { target: { value: "    " } });
    fireEvent.change(within(dialog).getByLabelText("Category", { exact: true }), { target: { value: "Engineering" } });
    fireEvent.change(within(dialog).getByLabelText("Description", { exact: true }), { target: { value: "Share useful engineering experience and review practical projects." } });
    fireEvent.change(within(dialog).getByLabelText("Rules", { exact: true }), { target: { value: "Respect other members and protect private context." } });
    const form = dialog.querySelector("form");
    if (!form) throw new Error("The Circle creation dialog needs a real form.");
    fireEvent.submit(form);
    expect((await within(dialog).findByRole("alert")).textContent).toContain("name:");
    expect(mocks.request.mock.calls.some(([url, options]) => url === "/api/circles" && options?.method === "POST")).toBe(false);
    expect(within(dialog).getByLabelText("Description", { exact: true }).getAttribute("maxlength")).toBe("3000");
    expect(within(dialog).getByLabelText("Rules", { exact: true }).getAttribute("maxlength")).toBe("3000");
  });

  it("guards repeated creation submissions and keeps the dialog open while saving", async () => {
    const saving = deferred<unknown>();
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url === "/api/circles/invitations") return Promise.resolve({ invitations: [] });
      if (url === "/api/circles" && options?.method === "POST") return saving.promise;
      return Promise.resolve({ circles: [circle("builders", "Practical Builders")] });
    });
    render(<CirclesExplorer />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Create Circle" }));
    const dialog = screen.getByRole("dialog", { name: "Create a Circle" });
    fireEvent.change(within(dialog).getByLabelText("Name", { exact: true }), { target: { value: "  Engineering Exchange  " } });
    fireEvent.change(within(dialog).getByLabelText("Category", { exact: true }), { target: { value: "Engineering" } });
    fireEvent.change(within(dialog).getByLabelText("Description", { exact: true }), { target: { value: "Share useful engineering experience and review practical projects." } });
    fireEvent.change(within(dialog).getByLabelText("Rules", { exact: true }), { target: { value: "Respect other members and protect private context." } });
    const form = dialog.querySelector("form");
    if (!form) throw new Error("The Circle creation dialog needs a real form.");
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.keyDown(document, { key: "Escape" });
    const creations = mocks.request.mock.calls.filter(([url, options]) => url === "/api/circles" && options?.method === "POST");
    expect(creations).toHaveLength(1);
    expect(JSON.parse(creations[0]![1].body as string)).toMatchObject({ name: "Engineering Exchange", visibility: "PUBLIC" });
    expect(screen.getByRole("dialog", { name: "Create a Circle" }).getAttribute("aria-busy")).toBe("true");
    expect(within(dialog).getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
    await act(async () => saving.reject(new NexusApiError("Try again later.", 503, "SERVICE_UNAVAILABLE")));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Try again later.");
  });

  it("keeps creation fields after a server error instead of displaying an uncreated Circle", async () => {
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/circles/invitations") return { invitations: [] };
      if (url === "/api/circles" && options?.method === "POST") throw new NexusApiError("This Circle could not be created. Please retry.", 503, "SERVICE_UNAVAILABLE");
      return { circles: [] };
    });
    const { container } = render(<CirclesExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Create Circle" }));
    const dialog = screen.getByRole("dialog", { name: "Create a Circle" });
    fireEvent.change(within(dialog).getByLabelText("Name", { exact: true }), { target: { value: "Practical Engineers" } });
    fireEvent.change(within(dialog).getByLabelText("Category", { exact: true }), { target: { value: "Engineering" } });
    fireEvent.change(within(dialog).getByLabelText("Description", { exact: true }), { target: { value: "Share useful engineering experience and review practical projects." } });
    fireEvent.change(within(dialog).getByLabelText("Rules", { exact: true }), { target: { value: "Respect other members and protect private context." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create Circle" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("This Circle could not be created. Please retry.");
    expect((within(dialog).getByLabelText("Name", { exact: true }) as HTMLInputElement).value).toBe("Practical Engineers");
    expect(within(dialog).getByRole("button", { name: "Create Circle" }).hasAttribute("disabled")).toBe(false);
    expect(container.querySelectorAll("article.circle-card")).toHaveLength(0);
  });
});
