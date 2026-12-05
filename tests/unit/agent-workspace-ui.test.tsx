// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { AgentExperience, HumanCompiler } from "@/components/nexus/agent-experience";
import { NexusApiError } from "@/components/nexus/api-client";

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; }); return { promise, resolve, reject }; }
const source = { type: "user", id: "person-one", label: "Asha Rao — React engineer" };
const answer = (text = "Asha can help with the React prototype.") => ({ response: { answer: text, action: "SHOW_PEOPLE", entityIds: [source.id], sources: [source], followUps: ["Find React communities"] }, usage: { used: 1, limit: 10, remaining: 9 }, scope: "people" });
const candidate = { role: "Engineering", rationale: "Build the accessible prototype.", requiredSkills: ["React", "TypeScript"], candidate: { id: "person-one", name: "Asha Rao", headline: "React engineer", skills: ["React"] }, roleFit: 50, compatibility: 72, matchedSkills: ["React"], missingSkills: ["TypeScript"], selectionReason: "Public skill evidence: React." };
const proposal = () => ({ objective: "Build a useful React learning product", proposalId: "aa333941-c952-4fb9-8a0c-f47e23d34cbe", expiresAt: "2099-09-01T10:00:00.000Z", candidates: [candidate], gaps: ["Confirm TypeScript experience"], usage: { used: 1, limit: 2, remaining: 1 } });

describe("compact Agent workspace", () => {
  beforeEach(() => vi.resetAllMocks()); afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("keeps scopes explicit and submits only the chosen scope with trimmed input", async () => {
    mocks.request.mockResolvedValue(answer()); render(<AgentExperience initialPrompt="  Find React expertise  " />);
    const input = screen.getByRole("textbox", { name: "Ask Kinlume" }); expect(input.getAttribute("maxlength")).toBe("2000");
    fireEvent.click(screen.getByRole("button", { name: "People" })); expect(mocks.request).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "People" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByText(answer().response.answer);
    expect(screen.getByRole("status").textContent).toBe("Search complete. 1 source available.");
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body)).toEqual({ query: "Find React expertise", scope: "people" });
  });

  it("guards synchronous duplicate submissions while preserving the next draft typed in flight", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
    render(<AgentExperience initialPrompt="Find someone with React skills" />);
    const input = screen.getByRole("textbox", { name: "Ask Kinlume" }); const form = input.closest("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); }); expect(mocks.request).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { value: "Find a design collaborator next" } });
    await act(async () => pending.resolve(answer()));
    expect((input as HTMLTextAreaElement).value).toBe("Find a design collaborator next");
    expect(screen.getAllByText(answer().response.answer)).toHaveLength(1);
  });

  it("reveals a new answer inside its result pane without scrolling the document", async () => {
    mocks.request.mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer("Here is another grounded result."));
    const scrollIntoView = vi.fn();
    const previous = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      render(<AgentExperience initialPrompt="Find a React collaborator" />);
      const pane = screen.getByRole("region", { name: "Agent search results" });
      expect(pane.getAttribute("tabindex")).toBe("0");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await screen.findByText(answer().response.answer);
      Object.defineProperties(pane, { scrollHeight: { configurable: true, value: 1800 }, clientHeight: { configurable: true, value: 400 } });
      pane.scrollTop = 120;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
        const top = this === pane ? 100 : this.tagName === "ARTICLE" ? 480 : 0;
        return { x: 0, y: top, width: 800, height: 400, top, left: 0, right: 800, bottom: top + 400, toJSON() { return {}; } };
      });
      fireEvent.change(screen.getByRole("textbox", { name: "Ask Kinlume" }), { target: { value: "Find another collaborator" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await screen.findByText("Here is another grounded result.");
      // The answer is committed before the passive scroll effect can run.
      await waitFor(() => expect(pane.scrollTop).toBe(500));
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = previous;
    }
  });

  it("does not scroll a result pane when its answer already fits", async () => {
    mocks.request.mockResolvedValue(answer());
    render(<AgentExperience initialPrompt="Find a React collaborator" />);
    const pane = screen.getByRole("region", { name: "Agent search results" });
    Object.defineProperties(pane, { scrollHeight: { configurable: true, value: 300 }, clientHeight: { configurable: true, value: 400 } });
    const geometry = vi.spyOn(pane, "getBoundingClientRect");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(answer().response.answer);
    expect(pane.scrollTop).toBe(0);
    expect(geometry).not.toHaveBeenCalled();
  });

  it.each([
    { ...source, type: "secret-user" },
    { ...source, id: "" },
    { ...source, label: "" },
  ])("rejects a malformed grounded source instead of presenting a partial successful answer: %j", async (invalid) => {
    mocks.request.mockResolvedValue({ ...answer(), response: { ...answer().response, sources: [source, invalid] } });
    render(<AgentExperience initialPrompt="Find a React collaborator" />); fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert"); expect(screen.queryByText(answer().response.answer)).toBeNull();
    expect((screen.getByRole("textbox", { name: "Ask Kinlume" }) as HTMLTextAreaElement).value).toBe("Find a React collaborator");
  });

  it("deduplicates confirmed source links and safely encodes their database identities", async () => {
    const unusual = { ...source, id: "member/with?#chars" };
    mocks.request.mockResolvedValue({ ...answer(), response: { ...answer().response, sources: [unusual, unusual], entityIds: [unusual.id] } });
    render(<AgentExperience initialPrompt="Find a React collaborator" />); fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const link = await screen.findByRole("link", { name: new RegExp(source.label) });
    expect(link.getAttribute("href")).toBe(`/profile/${encodeURIComponent(unusual.id)}`);
    expect(screen.getAllByRole("link", { name: new RegExp(source.label) })).toHaveLength(1);
  });

  it("copies the actual answer and reuses the original question without another query", async () => {
    const copy = vi.fn().mockResolvedValue(undefined); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    mocks.request.mockResolvedValue(answer()); render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByText(answer().response.answer);
    fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); await waitFor(() => expect(copy).toHaveBeenCalledWith(`${answer().response.answer}\n\n${source.label}: ${window.location.origin}/profile/${source.id}`));
    fireEvent.click(screen.getByRole("button", { name: "Reuse question" }));
    expect((screen.getByRole("textbox", { name: "Ask Kinlume" }) as HTMLTextAreaElement).value).toBe("Find a React collaborator");
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("prefills a suggested follow-up without silently spending another query", async () => {
    mocks.request.mockResolvedValue(answer()); render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); fireEvent.click(await screen.findByRole("button", { name: "Find React communities" }));
    expect((screen.getByRole("textbox", { name: "Ask Kinlume" }) as HTMLTextAreaElement).value).toBe("Find React communities"); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("requires confirmation before clearing the local search session", async () => {
    mocks.request.mockResolvedValue(answer()); render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByText(answer().response.answer);
    fireEvent.click(screen.getByRole("button", { name: "New search" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Start a new search?" })).getByRole("button", { name: "Keep searching" }));
    expect(screen.getByText(answer().response.answer)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "New search" })); fireEvent.click(screen.getByRole("button", { name: "Clear this session" }));
    expect(screen.queryByText(answer().response.answer)).toBeNull(); expect(mocks.request).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask Kinlume" })));
    expect(screen.getByRole("status").textContent).toBe("This page's search session was cleared.");
  });

  it.each([401, 403])("clears old results and allowance after an explicit %i access denial while retaining the draft", async (status) => {
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    mocks.request.mockResolvedValueOnce(answer()).mockRejectedValueOnce(new NexusApiError("Search access is no longer available.", status, status === 401 ? "UNAUTHORIZED" : "FORBIDDEN"));
    const { container } = render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByText(answer().response.answer);
    fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); await screen.findByRole("button", { name: "Copied" });
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Kinlume" }), { target: { value: "Find a design collaborator next" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Search access is no longer available.");
    expect(container.querySelectorAll(".agent-turns article")).toHaveLength(0);
    expect(screen.queryByRole("link", { name: new RegExp(source.label) })).toBeNull();
    expect(screen.queryByText("9 AI queries left this month")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    expect((screen.getByRole("textbox", { name: "Ask Kinlume" }) as HTMLTextAreaElement).value).toBe("Find a design collaborator next");
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("retains previous grounded results and allowance when a 403 is a plan limit instead of access loss", async () => {
    mocks.request.mockResolvedValueOnce(answer()).mockRejectedValueOnce(new NexusApiError("Your AI query allowance has been reached.", 403, "PLAN_LIMIT_REACHED"));
    render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByText(answer().response.answer);
    fireEvent.change(screen.getByRole("textbox", { name: "Ask Kinlume" }), { target: { value: "Find a design collaborator next" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("link", { name: "Compare plans" });
    expect(screen.getByText(answer().response.answer)).toBeDefined();
    expect(screen.getByRole("link", { name: new RegExp(source.label) })).toBeDefined();
    expect(screen.getByText("9 AI queries left this month")).toBeDefined();
    expect((screen.getByRole("textbox", { name: "Ask Kinlume" }) as HTMLTextAreaElement).value).toBe("Find a design collaborator next");
  });

  it("ignores a delayed clipboard result after the session was cleared", async () => {
    const pending = deferred<void>(); const copy = vi.fn().mockReturnValue(pending.promise);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    mocks.request.mockResolvedValue(answer()); render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByText(answer().response.answer);
    fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); expect(copy).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "New search" })); fireEvent.click(screen.getByRole("button", { name: "Clear this session" }));
    await act(async () => pending.resolve(undefined));
    expect(screen.getByRole("status").textContent).toBe("This page's search session was cleared.");
    expect(screen.queryByText("Answer and source links copied.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask Kinlume" }));
  });

  it("aborts a pending query when its workspace unmounts", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
    const view = render(<AgentExperience initialPrompt="Find a React collaborator" />); fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    view.unmount(); expect(signal?.aborted).toBe(true); await act(async () => pending.resolve(answer()));
  });

  it("does not send while the user is composing an IME character or inserting a newline", () => {
    render(<AgentExperience initialPrompt="Find useful collaborators" />);
    const input = screen.getByRole("textbox", { name: "Ask Kinlume" });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(mocks.request).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe("Find useful collaborators");
  });

  it("shows actual response usage and does not reset the allowance with the local session", async () => {
    mocks.request.mockResolvedValue(answer()); render(<AgentExperience initialPrompt="Find React collaborators" />);
    expect(screen.queryByText(/AI queries left this month/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("9 AI queries left this month");
    fireEvent.click(screen.getByRole("button", { name: "New search" })); fireEvent.click(screen.getByRole("button", { name: "Clear this session" }));
    expect(screen.getByText("9 AI queries left this month")).toBeDefined();
    expect(screen.queryByText(answer().response.answer)).toBeNull(); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it.each(["", "   ", "a".repeat(8001)])("does not add an empty or out-of-contract answer to the session", async (invalid) => {
    mocks.request.mockResolvedValue({ ...answer(), response: { ...answer().response, answer: invalid } });
    const { container } = render(<AgentExperience initialPrompt="Find React collaborators" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" })); await screen.findByRole("alert");
    expect(container.querySelectorAll(".agent-turns article")).toHaveLength(0);
    expect((screen.getByRole("textbox", { name: "Ask Kinlume" }) as HTMLTextAreaElement).value).toBe("Find React collaborators");
  });

  it("starts with four compact sources and lets the user expand or collapse the grounded list", async () => {
    const sources = Array.from({ length: 6 }, (_, index) => ({ ...source, id: `person-${index}`, label: `Grounded person ${index}` }));
    mocks.request.mockResolvedValue({ ...answer(), response: { ...answer().response, sources, entityIds: sources.map(({ id }) => id) } });
    render(<AgentExperience initialPrompt="Find React collaborators" />); fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const list = await screen.findByRole("region", { name: "Sources" }); expect(within(list).getAllByRole("link")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Show all 6 sources" })); expect(within(list).getAllByRole("link")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer sources" })); expect(within(list).getAllByRole("link")).toHaveLength(4);
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("renders full longer answers as safe paragraphs and lists without interpreting HTML or links", async () => {
    const text = `## A practical starting point\n\n${"Useful grounded context. ".repeat(85)}\n\n- **Ask about availability** before inviting anyone.\n- Start with a small \`React\` prototype.\n\n1. Agree the objective.\n2. Review the result.\n\n<img src=x onerror=alert(1)> [unsafe](javascript:alert(1))\n\nFinal next step: choose one scoped experiment.`;
    mocks.request.mockResolvedValue(answer(text));
    const { container } = render(<AgentExperience initialPrompt="Give a detailed collaboration approach" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("heading", { name: "A practical starting point", level: 3 })).toBeDefined();
    expect(screen.getByText("Final next step: choose one scoped experiment.")).toBeDefined();
    expect(screen.getByText("Ask about availability").tagName).toBe("STRONG");
    expect(screen.getByText("React", { selector: "code" })).toBeDefined();
    expect(container.querySelectorAll(".agent-turns ol li")).toHaveLength(2);
    expect(screen.getByText(/<img src=x onerror=alert/)).toBeDefined();
    expect(container.querySelector(".agent-turns img")).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows returned local or fallback provenance without claiming a live AI response", async () => {
    mocks.request.mockResolvedValue({ ...answer(), provenance: { mode: "FALLBACK", provider: "local", notice: "The AI provider is unavailable; this answer uses accessible network records." } });
    render(<AgentExperience initialPrompt="Find useful collaborators" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Fallback guidance")).toBeDefined();
    expect(screen.getByText(/The AI provider is unavailable/)).toBeDefined();
    expect(screen.queryByText("AI-assisted")).toBeNull();
  });

  it("retries the failed question and its original scope without losing a newer draft", async () => {
    const first = deferred<unknown>();
    mocks.request.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer());
    render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep this new design question" } });
    await act(async () => first.reject(new NexusApiError("Request timed out", 504, "REQUEST_TIMEOUT")));
    expect(screen.getByRole("alert").textContent).toContain("The answer took too long to arrive");
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry last question" }));
    await screen.findByText(answer().response.answer);
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ query: "Find a React collaborator", scope: "people" });
    expect(mocks.request.mock.calls[1]![2]).toEqual({ timeoutMs: 45_000 });
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Keep this new design question");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops waiting without losing the draft and ignores a late result after a fresh request", async () => {
    const first = deferred<unknown>();
    mocks.request.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer("A fresh answer arrived."));
    render(<AgentExperience initialPrompt="Find a React collaborator" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Find a different collaborator" } });
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("may still count toward your AI allowance");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Find a different collaborator");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("A fresh answer arrived.");
    await act(async () => first.resolve(answer("A stale answer must not appear.")));
    expect(screen.queryByText("A stale answer must not appear.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
  });

  it("gives a slow request visible progress guidance without fake answers or usage changes", async () => {
    vi.useFakeTimers();
    try {
      const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
      render(<AgentExperience initialPrompt="Find a React collaborator" />);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      act(() => { vi.advanceTimersByTime(8_000); });
      expect(screen.getByText("Still preparing your answer")).toBeDefined();
      expect(screen.getByText(/You can keep editing your next question/)).toBeDefined();
      expect(screen.queryByText(/AI queries left this month/)).toBeNull();
      expect(screen.queryByText(answer().response.answer)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
      expect(screen.queryByText("Still preparing your answer")).toBeNull();
      await act(async () => pending.resolve(answer()));
      expect(screen.queryByText(answer().response.answer)).toBeNull();
    } finally { cleanup(); vi.useRealTimers(); }
  });
});

describe("trusted Human Compiler workspace", () => {
  beforeEach(() => vi.resetAllMocks()); afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("requires a valid trusted proposal identifier before enabling creation", async () => {
    mocks.request.mockResolvedValue({ ...proposal(), proposalId: "not-a-proposal" }); render(<HumanCompiler initialObjective={proposal().objective} />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" })); await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Create Constellation" })).toBeNull();
  });

  it("rejects invalid role scores rather than inventing or clamping qualifications", async () => {
    mocks.request.mockResolvedValue({ ...proposal(), candidates: [{ ...candidate, roleFit: 140 }] }); render(<HumanCompiler initialObjective={proposal().objective} />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" })); await screen.findByRole("alert");
    expect(screen.queryByText("100% skill coverage")).toBeNull(); expect(screen.queryByRole("button", { name: "Create Constellation" })).toBeNull();
  });

  it("keeps an expired proposal visible but prevents saving it", async () => {
    mocks.request.mockResolvedValue({ ...proposal(), expiresAt: "2020-09-01T10:00:00.000Z" }); render(<HumanCompiler initialObjective={proposal().objective} />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    const create = await screen.findByRole("button", { name: "Create Constellation" }); expect((create as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/expired/i)).toBeDefined(); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("disables saving when an open proposal reaches its server expiry time", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2030-09-01T10:00:00.000Z"));
    try {
      mocks.request.mockResolvedValue({ ...proposal(), expiresAt: "2030-09-01T10:01:00.000Z" });
      render(<HumanCompiler initialObjective={proposal().objective} />);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Compile the team" })); });
      expect((screen.getByRole("button", { name: "Create Constellation" }) as HTMLButtonElement).disabled).toBe(false);
      act(() => { vi.advanceTimersByTime(60_001); });
      expect((screen.getByRole("button", { name: "Create Constellation" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/This proposal has expired/)).toBeDefined(); expect(mocks.request).toHaveBeenCalledOnce();
    } finally { cleanup(); vi.useRealTimers(); }
  });

  it("requires recompiling when the objective no longer matches the trusted proposal", async () => {
    mocks.request.mockResolvedValue(proposal()); render(<HumanCompiler initialObjective={proposal().objective} />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" })); await screen.findByRole("button", { name: "Create Constellation" });
    fireEvent.change(screen.getByRole("textbox", { name: "Team objective" }), { target: { value: "Build a different product for learning communities" } });
    expect((screen.getByRole("button", { name: "Create Constellation" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("honors a server-expired proposal even when the browser clock says it is current", async () => {
    mocks.request.mockResolvedValueOnce(proposal()).mockRejectedValueOnce(new NexusApiError("The proposal has expired. Compile again.", 409, "CONFLICT"));
    render(<HumanCompiler initialObjective={proposal().objective} />); fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create Constellation" })); await screen.findByRole("alert");
    expect((screen.getByRole("button", { name: "Create Constellation" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("link", { name: "View constellation" })).toBeNull();
  });

  it("prevents duplicate compiler submissions and saves the exact returned proposal once", async () => {
    const pending = deferred<unknown>(); const saving = deferred<unknown>();
    mocks.request.mockReturnValueOnce(pending.promise).mockReturnValueOnce(saving.promise);
    render(<HumanCompiler initialObjective={proposal().objective} />);
    const input = screen.getByRole("textbox", { name: "Team objective" }); const form = input.closest("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); }); expect(mocks.request).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(proposal()));
    const create = screen.getByRole("button", { name: "Create Constellation" }); act(() => { fireEvent.click(create); fireEvent.click(create); });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toMatchObject({ proposalId: proposal().proposalId, objective: proposal().objective, candidateIds: [candidate.candidate.id] });
    await act(async () => saving.resolve({ constellation: { id: "confirmed-team" } }));
    expect(screen.getByRole("link", { name: "View constellation" }).getAttribute("href")).toBe("/constellations/confirmed-team");
  });

  it("does not invent a saved constellation when the server returns no identity", async () => {
    mocks.request.mockResolvedValueOnce(proposal()).mockResolvedValueOnce({ constellation: {} }); render(<HumanCompiler initialObjective={proposal().objective} />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" })); fireEvent.click(await screen.findByRole("button", { name: "Create Constellation" }));
    await screen.findByRole("alert"); expect(screen.queryByRole("link", { name: "View constellation" })).toBeNull();
    expect((screen.getByRole("button", { name: "Create Constellation" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("aborts an old compile when the incoming objective changes and ignores stale results", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
    const view = render(<HumanCompiler initialObjective={proposal().objective} />); fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    view.rerender(<HumanCompiler initialObjective="Build a different education platform" />); expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve(proposal()));
    expect(screen.queryByRole("button", { name: "Create Constellation" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Team objective" }) as HTMLTextAreaElement).value).toBe("Build a different education platform");
  });

  it("clears inaccessible candidates when proposal saving is denied", async () => {
    mocks.request.mockResolvedValueOnce(proposal()).mockRejectedValueOnce(new NexusApiError("Proposal is no longer available.", 403, "FORBIDDEN"));
    render(<HumanCompiler initialObjective={proposal().objective} />); fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create Constellation" }));
    await screen.findByRole("alert"); expect(screen.queryByRole("button", { name: "Create Constellation" })).toBeNull();
    expect(screen.queryByRole("link", { name: candidate.candidate.name })).toBeNull();
  });

  it("aborts an old save after the incoming objective changes without showing its stale link", async () => {
    const saving = deferred<unknown>(); mocks.request.mockResolvedValueOnce(proposal()).mockReturnValueOnce(saving.promise);
    const view = render(<HumanCompiler initialObjective={proposal().objective} />); fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create Constellation" }));
    const signal = (mocks.request.mock.calls.at(-1)![1] as RequestInit).signal;
    view.rerender(<HumanCompiler initialObjective="Build another useful education product" />); expect(signal?.aborted).toBe(true);
    await act(async () => saving.resolve({ constellation: { id: "stale-team" } }));
    expect(screen.queryByRole("link", { name: "View constellation" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Team objective" }) as HTMLTextAreaElement).value).toBe("Build another useful education product");
  });
});
