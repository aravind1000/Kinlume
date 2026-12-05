// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("@/components/nexus/opportunity-detail", () => ({
  OpportunityDetail: function Detail({ opportunityId, embedded, onUpdated, onApplied }: { opportunityId: string; embedded?: boolean; onUpdated?: () => void; onApplied?: (id: string) => void }) {
    const [draft, setDraft] = React.useState("");
    return <div data-testid="selected-opportunity" data-opportunity-id={opportunityId} data-embedded={embedded}>
      <h2>Details for {opportunityId}</h2>
      <input aria-label="Detail draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button type="button" onClick={onUpdated}>Refresh selected listing</button>
      <button type="button" onClick={() => onApplied?.(opportunityId)}>Confirm persisted application</button>
    </div>;
  },
}));
import { OpportunitiesExplorer } from "@/components/nexus/network-spaces";

function mockDesktop(matches: boolean) {
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({ matches, media, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() })));
}

function listing(id: string, extra: Record<string, unknown> = {}) {
  return { id, title: `Useful opportunity ${id}`, description: `A real objective for ${id} with clear responsibilities and meaningful collaboration.`, type: "COLLABORATION", remote: true, status: "OPEN", skills: [{ skill: { name: "TypeScript" } }], creator: { id: "creator", profile: { firstName: "Asha", lastName: "Rao" } }, ...extra };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

function catalogCalls() {
  return mocks.request.mock.calls.filter(([url]) => typeof url === "string" && url.startsWith("/api/opportunities?"));
}

function lastParams() {
  const path = catalogCalls().at(-1)?.[0] as string | undefined;
  if (!path) throw new Error("No opportunity catalog request was made.");
  return new URL(path, "https://nexion.test").searchParams;
}

function mockCatalog(handler: (params: URLSearchParams) => unknown | Promise<unknown>) {
  mocks.request.mockImplementation((path: string) => {
    if (path === "/api/me") return Promise.resolve({ user: { id: "me" } });
    if (path.startsWith("/api/opportunities?")) return Promise.resolve(handler(new URL(path, "https://nexion.test").searchParams));
    return Promise.resolve({});
  });
}

async function waitForListing(id = "first") {
  return screen.findByRole("heading", { level: 3, name: `Useful opportunity ${id}` });
}

describe("opportunities explorer interactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDesktop(true);
    mockCatalog(() => ({ opportunities: [listing("first")], nextCursor: null }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("loads a bounded real catalog and exposes clearly labelled search and collection controls", async () => {
    const view = render(<OpportunitiesExplorer initialQuery="  design systems  " />);
    await waitForListing();
    expect(view.container.querySelector(".opportunities-page")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Opportunities" })).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Search opportunities" })).toBeDefined();
    expect(screen.getByRole("combobox", { name: "Location mode" })).toBeDefined();
    expect(lastParams().get("limit")).toBe("24");
    expect(lastParams().get("view")).toBe("all");
    expect(lastParams().get("q")).toBe("design systems");
    expect(screen.getByRole("button", { name: "Explore" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Load more opportunities" })).toBeNull();
  });

  it("submits trimmed search and combines server-backed type and location filters", async () => {
    render(<OpportunitiesExplorer />);
    await waitForListing();
    fireEvent.change(screen.getByRole("textbox", { name: "Search opportunities" }), { target: { value: "  platform engineer  " } });
    expect(lastParams().has("q")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(lastParams().get("q")).toBe("platform engineer"));
    await waitForListing();
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitFor(() => expect(lastParams().get("type")).toBe("JOB"));
    await waitForListing();
    fireEvent.change(screen.getByRole("combobox", { name: "Location mode" }), { target: { value: "remote" } });
    await waitFor(() => expect(lastParams().get("remote")).toBe("true"));
    expect(lastParams().get("q")).toBe("platform engineer");
    expect(lastParams().get("type")).toBe("JOB");
  });

  it("returns keyboard focus to the search input when clearing a committed query", async () => {
    render(<OpportunitiesExplorer initialQuery="design" />);
    await waitForListing();
    const input = screen.getByRole("textbox", { name: "Search opportunities" }) as HTMLInputElement;
    expect(input.getAttribute("enterkeyhint")).toBe("search");
    const clear = screen.getByRole("button", { name: "Clear opportunity search" });
    clear.focus();
    fireEvent.click(clear);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    await waitFor(() => expect(lastParams().has("q")).toBe(false));
    expect(screen.queryByRole("button", { name: "Clear opportunity search" })).toBeNull();
  });

  it("selects the first desktop result and replaces inline details when another title is selected", async () => {
    mockCatalog(() => ({ opportunities: [listing("first"), listing("second")], nextCursor: null }));
    render(<OpportunitiesExplorer />);
    await waitForListing();
    const panel = screen.getByRole("region", { name: "Opportunity details" });
    expect(within(panel).getByTestId("selected-opportunity").getAttribute("data-opportunity-id")).toBe("first");
    expect(within(panel).getByTestId("selected-opportunity").getAttribute("data-embedded")).toBe("true");
    const first = screen.getByRole("link", { name: "Useful opportunity first" });
    const second = screen.getByRole("link", { name: "Useful opportunity second" });
    expect(first.getAttribute("aria-current")).toBe("true");
    fireEvent.change(within(panel).getByRole("textbox", { name: "Detail draft" }), { target: { value: "Draft for first only" } });
    second.focus();
    fireEvent.click(second);
    const nextPanel = screen.getByRole("region", { name: "Opportunity details" });
    expect(within(nextPanel).getByTestId("selected-opportunity").getAttribute("data-opportunity-id")).toBe("second");
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(first.getAttribute("aria-current")).not.toBe("true");
    expect(document.activeElement).toBe(second);
    expect((within(nextPanel).getByRole("textbox", { name: "Detail draft" }) as HTMLInputElement).value).toBe("");
  });

  it("keeps a mobile list of normal detail links without mounting a hidden desktop detail", async () => {
    mockDesktop(false);
    render(<OpportunitiesExplorer />);
    await waitForListing();
    expect(screen.queryByRole("region", { name: "Opportunity details" })).toBeNull();
    expect(screen.queryByTestId("selected-opportunity")).toBeNull();
    expect(screen.getByRole("link", { name: "Useful opportunity first" }).getAttribute("href")).toBe("/opportunities/first");
  });

  it("refreshes changed listing summaries without resetting the selected detail or losing its draft", async () => {
    let calls = 0;
    mockCatalog(() => ({ opportunities: [listing("first"), listing("second", { title: ++calls > 1 ? "Revised opportunity second" : "Useful opportunity second" })], nextCursor: null }));
    render(<OpportunitiesExplorer />);
    await waitForListing("second");
    fireEvent.click(screen.getByRole("link", { name: "Useful opportunity second" }));
    const panel = screen.getByRole("region", { name: "Opportunity details" });
    fireEvent.change(within(panel).getByRole("textbox", { name: "Detail draft" }), { target: { value: "Keep this local draft" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Refresh selected listing" }));
    await screen.findByRole("heading", { level: 3, name: "Revised opportunity second" });
    expect(within(screen.getByRole("region", { name: "Opportunity details" })).getByTestId("selected-opportunity").getAttribute("data-opportunity-id")).toBe("second");
    expect((within(panel).getByRole("textbox", { name: "Detail draft" }) as HTMLInputElement).value).toBe("Keep this local draft");
    expect(screen.getByRole("link", { name: "Revised opportunity second" }).getAttribute("aria-current")).toBe("true");
  });

  it("selects the next saved result when the active result is unsaved", async () => {
    mockCatalog((params) => ({ opportunities: [listing("first", { saved: params.get("view") === "saved" }), listing("second", { saved: params.get("view") === "saved" })], nextCursor: null }));
    render(<OpportunitiesExplorer />);
    await waitForListing();
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Unsave opportunity" })).toHaveLength(2));
    const panel = screen.getByRole("region", { name: "Opportunity details" });
    expect(within(panel).getByTestId("selected-opportunity").getAttribute("data-opportunity-id")).toBe("first");
    fireEvent.click(screen.getAllByRole("button", { name: "Unsave opportunity" })[0]!);
    await waitFor(() => expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity first" })).toBeNull());
    expect(within(screen.getByRole("region", { name: "Opportunity details" })).getByTestId("selected-opportunity").getAttribute("data-opportunity-id")).toBe("second");
  });

  it("loads each collection from the corresponding API view rather than filtering a local demo array", async () => {
    render(<OpportunitiesExplorer />);
    await waitForListing();
    for (const [name, value] of [["Your listings", "mine"], ["Your applications", "applied"], ["Saved", "saved"], ["Explore", "all"]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(lastParams().get("view")).toBe(value));
      await waitForListing();
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("clears active search, type, and remote filters from an empty result without leaving the collection", async () => {
    mockCatalog((params) => ({ opportunities: params.has("q") || params.has("type") || params.has("remote") ? [] : [listing("first")], nextCursor: null }));
    render(<OpportunitiesExplorer initialQuery="no match" />);
    await waitFor(() => expect(screen.queryByText(/Loading live opportunities/u)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Location mode" }), { target: { value: "remote" } });
    await waitFor(() => expect(lastParams().get("remote")).toBe("true"));
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    fireEvent.click(screen.getAllByRole("button", { name: "Clear filters" })[0]!);
    await waitForListing();
    expect(lastParams().get("view")).toBe("saved");
    expect(lastParams().has("q")).toBe(false);
    expect(lastParams().has("type")).toBe(false);
    expect(lastParams().has("remote")).toBe(false);
    expect((screen.getByRole("textbox", { name: "Search opportunities" }) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("combobox", { name: "Location mode" }) as HTMLSelectElement).value).toBe("all");
  });

  it("shows a recoverable catalog error and retries without inventing listings", async () => {
    let attempts = 0;
    mockCatalog(() => ++attempts === 1 ? Promise.reject(new Error("Offline")) : { opportunities: [listing("recovered")], nextCursor: null });
    render(<OpportunitiesExplorer />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    fireEvent.click(retry);
    await waitForListing("recovered");
    expect(attempts).toBe(2);
  });

  it("appends the next cursor page without duplicate cards and stops when the server has no cursor", async () => {
    mockCatalog((params) => params.has("cursor") ? { opportunities: [listing("first"), listing("second")], nextCursor: null } : { opportunities: [listing("first")], nextCursor: "first" });
    render(<OpportunitiesExplorer />);
    await waitForListing();
    fireEvent.click(screen.getByRole("button", { name: "Load more opportunities" }));
    await waitForListing("second");
    expect(lastParams().get("cursor")).toBe("first");
    expect(lastParams().get("limit")).toBe("24");
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.getAllByRole("heading", { level: 3, name: "Useful opportunity first" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more opportunities" })).toBeNull();
  });

  it("keeps loaded results on pagination failure and lets the user retry the same cursor", async () => {
    let pageAttempts = 0;
    mockCatalog((params) => !params.has("cursor") ? { opportunities: [listing("first")], nextCursor: "first" } : ++pageAttempts === 1 ? Promise.reject(new Error("Temporary failure")) : { opportunities: [listing("second")], nextCursor: null });
    render(<OpportunitiesExplorer />);
    await waitForListing();
    fireEvent.click(screen.getByRole("button", { name: "Load more opportunities" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("heading", { level: 3, name: "Useful opportunity first" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Load more opportunities" }));
    await waitForListing("second");
    expect(pageAttempts).toBe(2);
  });

  it("ignores a stale initial request after a newer type filter completes", async () => {
    const oldRequest = deferred<unknown>();
    mockCatalog((params) => params.has("type") ? { opportunities: [listing("job")], nextCursor: null } : oldRequest.promise);
    render(<OpportunitiesExplorer />);
    await waitFor(() => expect(catalogCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    await waitForListing("job");
    await act(async () => { oldRequest.resolve({ opportunities: [listing("stale")], nextCursor: "stale" }); });
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity stale" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more opportunities" })).toBeNull();
  });

  it("ignores an old load-more response after switching collections", async () => {
    const oldPage = deferred<unknown>();
    mockCatalog((params) => params.get("view") === "mine" ? { opportunities: [listing("mine", { owner: true })], nextCursor: null } : params.has("cursor") ? oldPage.promise : { opportunities: [listing("first")], nextCursor: "first" });
    render(<OpportunitiesExplorer />);
    await waitForListing();
    fireEvent.click(screen.getByRole("button", { name: "Load more opportunities" }));
    await waitFor(() => expect(lastParams().get("cursor")).toBe("first"));
    fireEvent.click(screen.getByRole("button", { name: "Your listings" }));
    await waitForListing("mine");
    await act(async () => { oldPage.resolve({ opportunities: [listing("stale")], nextCursor: "stale" }); });
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity stale" })).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Load more opportunities" })).toBeNull();
  });

  it("removes an unsaved listing immediately from Saved after the real save endpoint succeeds", async () => {
    mockCatalog((params) => ({ opportunities: [listing("first", { saved: params.get("view") === "saved" })], nextCursor: null }));
    render(<OpportunitiesExplorer />);
    await waitForListing();
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    fireEvent.click(await screen.findByRole("button", { name: "Unsave opportunity" }));
    await waitFor(() => expect(screen.queryAllByRole("article")).toHaveLength(0));
    expect(mocks.request.mock.calls.some(([url, init]) => url === "/api/opportunities/first/save" && init?.method === "DELETE")).toBe(true);
  });

  it("opens the real create form with keyboard focus and cancels without publishing", async () => {
    render(<OpportunitiesExplorer />);
    await waitForListing();
    const trigger = screen.getByRole("button", { name: "Create opportunity" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Create an opportunity" });
    expect(within(dialog).getByRole("textbox", { name: "Title" })).toBeDefined();
    expect(within(dialog).getByRole("button", { name: "Publish opportunity" })).toBeDefined();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(mocks.request.mock.calls.some(([url, init]) => url === "/api/opportunities" && init?.method === "POST")).toBe(false);
  });

  it("keeps previously applied listings out of Explore but visible in Your applications and Saved", async () => {
    mockCatalog((params) => ({ opportunities: params.get("view") === "all" ? [listing("new"), listing("applied", { applied: true })] : [listing("applied", { applied: true, saved: true })], nextCursor: null }));
    render(<OpportunitiesExplorer />);
    await waitForListing("new");
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity applied" })).toBeNull();
    expect(screen.getByLabelText("1 opportunities shown")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Your applications" }));
    await waitForListing("applied");
    expect(screen.getByText("Applied", { exact: true })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    await waitForListing("applied");
    expect(screen.getByRole("button", { name: "Unsave opportunity" })).toBeDefined();
  });

  it("moves a confirmed application out of Explore immediately and selects the next result", async () => {
    let applied = false;
    const refresh = deferred<unknown>();
    mockCatalog((params) => params.get("view") === "applied" ? { opportunities: [listing("first", { applied: true })], nextCursor: null } : applied ? refresh.promise : { opportunities: [listing("first"), listing("second")], nextCursor: null });
    render(<OpportunitiesExplorer />);
    await waitForListing("second");
    applied = true;
    fireEvent.click(screen.getByRole("button", { name: "Confirm persisted application" }));
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity first" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("track this opportunity in Your applications");
    expect(screen.getByTestId("selected-opportunity").getAttribute("data-opportunity-id")).toBe("second");
    expect(screen.getByLabelText("1 opportunities shown")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "View your applications" }));
    await waitForListing("first");
    expect(lastParams().get("view")).toBe("applied");
    await act(async () => refresh.resolve({ opportunities: [listing("second")], nextCursor: null }));
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity second" })).toBeNull();
  });

  it("shows an honest empty Explore state after applying to its only result", async () => {
    let applied = false;
    mockCatalog(() => ({ opportunities: applied ? [] : [listing("first")], nextCursor: null }));
    render(<OpportunitiesExplorer />);
    await waitForListing(); applied = true;
    fireEvent.click(screen.getByRole("button", { name: "Confirm persisted application" }));
    expect(await screen.findByText("No new opportunities right now.")).toBeDefined();
    expect(screen.getByText(/Listings you have already applied to stay in Your applications/)).toBeDefined();
    expect(screen.queryByRole("region", { name: "Opportunity details" })).toBeNull();
    expect(screen.getByLabelText("0 opportunities shown")).toBeDefined();
  });

  it("does not let an older pagination request put an applied opportunity back into Explore", async () => {
    const oldPage = deferred<unknown>(); let applied = false;
    mockCatalog((params) => params.has("cursor") ? oldPage.promise : { opportunities: applied ? [listing("second")] : [listing("first"), listing("second")], nextCursor: applied ? null : "second" });
    render(<OpportunitiesExplorer />);
    await waitForListing("second");
    fireEvent.click(screen.getByRole("button", { name: "Load more opportunities" }));
    await waitFor(() => expect(lastParams().get("cursor")).toBe("second"));
    applied = true; fireEvent.click(screen.getByRole("button", { name: "Confirm persisted application" }));
    await act(async () => oldPage.resolve({ opportunities: [listing("first"), listing("stale")], nextCursor: "stale" }));
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity first" })).toBeNull();
    expect(screen.queryByRole("heading", { level: 3, name: "Useful opportunity stale" })).toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "Useful opportunity second" })).toBeDefined();
  });
});
