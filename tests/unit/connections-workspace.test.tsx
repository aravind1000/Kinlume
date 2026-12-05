// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), replace: vi.fn(), query: "" }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
import { ConnectionsExperience } from "@/components/nexus/connections-experience";
import { NexusApiError } from "@/components/nexus/api-client";
import { adaptConnections } from "@/components/nexus/data-adapters";

const person = { id: "peer/1", profile: { firstName: "Sarah", lastName: "Chen", headline: "Product designer", avatarUrl: "/api/media/peer", city: "Bengaluru", country: "India" } };
const connection = { id: "connection/1", relationshipType: "COLLABORATION", introduction: "Explore an accessible education product together.", connectedAt: "2026-09-29T10:00:00.000Z", person, conversation: { id: "conversation/1", lastMessageAt: "2026-09-30T10:00:00.000Z" }, viewerFeedback: null };
const request = { id: "request/1", relationshipType: "COLLABORATION", reason: "Help build an accessible education product.", commonGround: "Open education", message: "Could we compare a first useful next step?", createdAt: "2026-09-29T11:00:00.000Z", sender: person, receiver: person };
const empty = () => ({ connections: [], incoming: [], outgoing: [] });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason?: unknown) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
async function network() { mocks.request.mockResolvedValueOnce({ ...empty(), connections: [connection] }); render(<ConnectionsExperience />); return await screen.findByRole("article", { name: "Sarah Chen, connection" }); }
async function received() { mocks.request.mockResolvedValueOnce({ ...empty(), incoming: [request] }); render(<ConnectionsExperience />); return await screen.findByRole("article", { name: "Sarah Chen, received request" }); }
async function sent() { mocks.query = "tab=sent"; mocks.request.mockResolvedValueOnce({ ...empty(), outgoing: [request] }); render(<ConnectionsExperience />); return await screen.findByRole("article", { name: "Sarah Chen, sent request" }); }

describe("compact connection workspace", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.request.mockReset(); mocks.query = ""; });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("renders the minimized profile photo, purpose, date and real profile/message destinations", async () => {
    const row = await network();
    expect(screen.getByRole("heading", { level: 1, name: "Connections." })).toBeDefined();
    expect(within(row).getByRole("link", { name: "Sarah Chen" }).getAttribute("href")).toBe("/profile/peer%2F1");
    expect(within(row).getByRole("link", { name: "Message" }).getAttribute("href")).toBe("/messages/conversation%2F1");
    expect(within(row).getByRole("img", { name: "Sarah Chen's avatar" }).querySelector("img")?.getAttribute("src")).toBe("/api/media/peer");
    expect(within(row).getByText(/Collaboration · Bengaluru, India · Connected Sep 29, 2026/)).toBeDefined();
    expect(screen.getByRole("navigation", { name: "Connection sections" })).toBeDefined();
  });
  it("falls back to initials after a photo failure", async () => {
    const row = await network();
    fireEvent.error(within(row).getByRole("img", { name: "Sarah Chen's avatar" }).querySelector("img")!);
    expect(within(row).getByRole("img", { name: "Sarah Chen's avatar" }).querySelector("img")).toBeNull();
    expect(within(row).getByText("SC")).toBeDefined();
  });
  it("uses incoming-first defaults and keeps each category separate", async () => {
    mocks.request.mockResolvedValue({ connections: [connection], incoming: [request], outgoing: [{ ...request, id: "outgoing" }] });
    render(<ConnectionsExperience />);
    expect(await screen.findByRole("article", { name: "Sarah Chen, received request" })).toBeDefined();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /My network/ }));
    expect(screen.getByRole("article", { name: "Sarah Chen, connection" })).toBeDefined();
    expect(mocks.replace).toHaveBeenCalledWith("/connections?tab=network", { scroll: false });
    fireEvent.click(screen.getByRole("button", { name: /^Sent/ }));
    expect(screen.getByRole("article", { name: "Sarah Chen, sent request" })).toBeDefined();
  });
  it("supports explicit received, sent and unknown-link defaults", async () => {
    mocks.query = "tab=received"; mocks.request.mockResolvedValue(empty()); render(<ConnectionsExperience />);
    expect(await screen.findByText("You’re all caught up.")).toBeDefined(); cleanup();
    mocks.query = "tab=sent"; render(<ConnectionsExperience />); expect(await screen.findByText("No pending invitations.")).toBeDefined(); cleanup();
    mocks.query = "tab=secret"; render(<ConnectionsExperience />); expect(await screen.findByText("Your network starts here.")).toBeDefined();
  });
  it("keeps unavailable request links honest", async () => {
    mocks.query = "request=missing"; mocks.request.mockResolvedValue(empty()); render(<ConnectionsExperience />);
    expect(await screen.findByText("That invitation may have been handled or is no longer available.")).toBeDefined();
  });
  it.each(["Sarah", "PRODUCT DESIGNER", "bengaluru", "collaboration"])("searches only projected names, headlines, coarse locations and purpose: %s", async (query) => {
    await network(); fireEvent.change(screen.getByRole("searchbox", { name: "Search connections" }), { target: { value: query } }); expect(screen.getAllByRole("article")).toHaveLength(1);
  });
  it("offers a useful empty search state and restores the list on clearing", async () => {
    await network(); fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no person" } });
    expect(screen.getByText("No matching people.")).toBeDefined(); fireEvent.click(screen.getByRole("button", { name: "Clear search" })); expect(screen.getAllByRole("article")).toHaveLength(1);
  });
  it("renders twelve compact rows at a time and applies name/date sorting", async () => {
    const connections = Array.from({ length: 14 }, (_, i) => ({ ...connection, id: `connection-${i}`, connectedAt: new Date(Date.UTC(2026, 8, i + 1)).toISOString(), person: { ...person, id: `person-${i}`, profile: { ...person.profile, firstName: `Person ${String(i).padStart(2, "0")}` } } }));
    mocks.request.mockResolvedValue({ ...empty(), connections }); render(<ConnectionsExperience />);
    await screen.findByText("Showing 12 of 14"); expect(screen.getAllByRole("article")).toHaveLength(12);
    expect(screen.getAllByRole("article")[0]!.getAttribute("aria-label")).toBe("Person 13 Chen, connection");
    fireEvent.click(screen.getByRole("button", { name: "Show more" })); expect(screen.getAllByRole("article")).toHaveLength(14);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort connections" }), { target: { value: "name" } }); expect(screen.getAllByRole("article")[0]!.getAttribute("aria-label")).toBe("Person 00 Chen, connection");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "oldest" } }); expect(screen.getAllByRole("article")[0]!.getAttribute("aria-label")).toBe("Person 00 Chen, connection");
  });
  it("opens complete shared request context, not hidden profile data", async () => {
    await received(); fireEvent.click(screen.getByRole("button", { name: "View details for Sarah Chen" }));
    const dialog = screen.getByRole("dialog", { name: "Connection details for Sarah Chen" });
    expect(within(dialog).getByText(request.message)).toBeDefined(); expect(within(dialog).getByText(request.commonGround)).toBeDefined();
    expect(within(dialog).getByRole("link", { name: "Report privately" }).getAttribute("href")).toBe("/report?user=peer%2F1");
    expect(within(dialog).queryByRole("link", { name: "Open conversation" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("routes introduction handling to the existing authorized conversation", async () => {
    await network(); fireEvent.click(screen.getByRole("button", { name: "View details for Sarah Chen" }));
    expect(screen.getByText(connection.introduction)).toBeDefined(); expect(screen.getByRole("link", { name: "Open conversation" }).getAttribute("href")).toBe("/messages/conversation%2F1");
  });
  it("accepts once and replaces the invitation only after a matching minimized response", async () => {
    await received(); const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    const accept = screen.getByRole("button", { name: "Accept" }); fireEvent.click(accept); fireEvent.click(accept);
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(mocks.request).toHaveBeenLastCalledWith("/api/connections/requests/request%2F1/accept", expect.objectContaining({ method: "POST", body: "{}", signal: expect.any(AbortSignal) }));
    expect(screen.queryByRole("link", { name: "Message" })).toBeNull();
    await act(async () => { pending.resolve({ connection }); });
    expect(screen.getByRole("link", { name: "Message" })).toBeDefined(); expect(screen.getByRole("status").textContent).toContain("now connected");
  });
  it.each([null, {}, { connection: { ...connection, person: { ...person, id: "someone-else" } } }, { connection: { ...connection, relationshipType: "FRIENDSHIP" } }])("rejects malformed or mismatched acceptance without fabricating a connection", async (response) => {
    await received(); mocks.request.mockResolvedValue(response); fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be confirmed"); expect(screen.queryByRole("link", { name: "Message" })).toBeNull();
    expect(screen.getByRole("button", { name: "Accept" }).hasAttribute("disabled")).toBe(true);
  });
  it("confirms decline and validates its response before removing a request", async () => {
    await received(); mocks.request.mockResolvedValue({ declined: true }); fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(mocks.request).toHaveBeenCalledTimes(1); const dialog = screen.getByRole("dialog", { name: "Decline invitation?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep invitation" })); expect(mocks.request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Decline" })); fireEvent.click(screen.getByRole("button", { name: "Decline invitation" }));
    expect((await screen.findByRole("status")).textContent).toContain("Declined the request"); expect(screen.queryByRole("article")).toBeNull();
  });
  it("withdraws sent invitations only after confirmation and a strict response", async () => {
    await sent(); const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise); fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(screen.getByRole("dialog", { name: "Withdraw invitation?" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw invitation" })); fireEvent.click(screen.getByRole("button", { name: "Updating…" }));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/connections/requests/request%2F1/withdraw", expect.objectContaining({ method: "POST" }));
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await act(async () => { pending.resolve({ withdrawn: true }); }); expect(screen.getByText("No pending invitations.")).toBeDefined();
  });
  it.each([{}, { declined: false }, { withdrawn: true }])("never treats invalid decline responses as success", async (response) => {
    await received(); mocks.request.mockResolvedValue(response); fireEvent.click(screen.getByRole("button", { name: "Decline" })); fireEvent.click(screen.getByRole("button", { name: "Decline invitation" }));
    expect(await screen.findByRole("alert")).toBeDefined(); expect(screen.getByRole("article")).toBeDefined(); expect(screen.queryByRole("status")).toBeNull();
  });
  it("confirms blocking, verifies the target, and clears the blocked relationship", async () => {
    await network(); mocks.request.mockResolvedValue({ block: { id: "block-1", blockedId: person.id } });
    fireEvent.click(screen.getByRole("button", { name: "View details for Sarah Chen" })); fireEvent.click(screen.getByRole("button", { name: "Block this person" }));
    expect(screen.getByRole("dialog", { name: "Block Sarah Chen?" })).toBeDefined(); fireEvent.click(screen.getByRole("button", { name: "Block person" }));
    expect((await screen.findByRole("status")).textContent).toContain("Sarah Chen is blocked"); expect(screen.queryByRole("article")).toBeNull();
    expect(mocks.request).toHaveBeenLastCalledWith("/api/blocks", expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: person.id }) }));
  });
  it("does not remove a relationship on a mismatched block response", async () => {
    await network(); mocks.request.mockResolvedValue({ block: { id: "block-1", blockedId: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "View details for Sarah Chen" })); fireEvent.click(screen.getByRole("button", { name: "Block this person" })); fireEvent.click(screen.getByRole("button", { name: "Block person" }));
    expect(await screen.findByRole("alert")).toBeDefined(); expect(screen.getByRole("article")).toBeDefined();
  });
  it("requires an explicit removal confirmation and distinguishes removal from blocking and deleting messages", async () => {
    const row = await network();
    fireEvent.click(within(row).getByRole("button", { name: "Remove connection with Sarah Chen" }));
    const dialog = screen.getByRole("dialog", { name: "Remove connection?" });
    expect(dialog.textContent).toContain("Messages are retained, not deleted");
    expect(dialog.textContent).toContain("new request accepted by both sides");
    expect(dialog.textContent).toContain("This does not block them");
    expect(mocks.request).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep connection" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("article", { name: "Sarah Chen, connection" })).toBeDefined();
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
  it("removes only the confirmed connection lifecycle after a matching server response", async () => {
    const row = await network();
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
    fireEvent.click(within(row).getByRole("button", { name: "Remove connection with Sarah Chen" }));
    const confirm = within(screen.getByRole("dialog")).getByRole("button", { name: "Remove connection" });
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenLastCalledWith("/api/connections/connection%2F1/remove", expect.objectContaining({ method: "POST", body: JSON.stringify({ connectedAt: connection.connectedAt }) }));
    expect(screen.getByRole("article", { name: "Sarah Chen, connection" })).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.getByRole("dialog")).toBeDefined();
    await act(async () => { pending.resolve({ removed: true, connectionId: connection.id }); });
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("link", { name: "Message" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("They have not been blocked");
    expect(screen.getByText("Your network starts here.")).toBeDefined();
    expect(screen.getByRole("button", { name: /My network/ }).textContent).toContain("0");
    expect(mocks.request.mock.calls.some(([url]) => url === "/api/blocks")).toBe(false);
  });
  it("also exposes removal from connection details, not from a pending invitation", async () => {
    await network();
    fireEvent.click(screen.getByRole("button", { name: "View details for Sarah Chen" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove connection" }));
    expect(screen.getByRole("dialog", { name: "Remove connection?" })).toBeDefined();
    cleanup();
    const row = await received();
    expect(within(row).queryByRole("button", { name: /Remove connection/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View details for Sarah Chen" }));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Remove connection" })).toBeNull();
  });
  it.each([null, {}, { removed: false, connectionId: connection.id }, { removed: true, connectionId: "wrong" }])("does not report success or unlock another attempt for an invalid removal confirmation", async (response) => {
    await network(); mocks.request.mockResolvedValueOnce(response);
    fireEvent.click(screen.getByRole("button", { name: "Remove connection with Sarah Chen" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove connection" }));
    expect((await screen.findByRole("alert")).textContent).toContain("removal could not be confirmed");
    expect(screen.getByRole("article")).toBeDefined();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove connection with Sarah Chen" }).hasAttribute("disabled")).toBe(true);
  });
  it("requires refreshing a reconnected lifecycle after a stale removal conflict", async () => {
    await network(); mocks.request.mockRejectedValueOnce(new NexusApiError("Connection changed. Refresh before removing it.", 409, "CONFLICT"));
    fireEvent.click(screen.getByRole("button", { name: "Remove connection with Sarah Chen" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove connection" }));
    await screen.findByRole("alert");
    const changed = { ...connection, connectedAt: "2026-10-04T10:00:00.000Z" };
    mocks.request.mockResolvedValueOnce({ ...empty(), connections: [changed] });
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Refresh connections" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove connection with Sarah Chen" }).hasAttribute("disabled")).toBe(false));
    mocks.request.mockResolvedValueOnce({ removed: true, connectionId: changed.id });
    fireEvent.click(screen.getByRole("button", { name: "Remove connection with Sarah Chen" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove connection" }));
    await screen.findByRole("status");
    expect(mocks.request).toHaveBeenLastCalledWith("/api/connections/connection%2F1/remove", expect.objectContaining({ body: JSON.stringify({ connectedAt: changed.connectedAt }) }));
  });
  it.each([401, 403, 404])("clears private data and modals after access loss (%s)", async (status) => {
    await received(); mocks.request.mockRejectedValue(new NexusApiError("Access expired", status)); fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Access expired"); expect(screen.queryByRole("article")).toBeNull(); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("clears stale data on refresh failure and restores it only after a valid retry", async () => {
    await network(); mocks.request.mockRejectedValueOnce(new Error("provider password must not appear")); fireEvent.click(screen.getByRole("button", { name: "Refresh connections" }));
    expect(await screen.findByText("Connections are temporarily unavailable.")).toBeDefined(); expect(screen.queryByText("Sarah Chen")).toBeNull();
    expect(screen.getByRole("alert").textContent).not.toContain("password"); mocks.request.mockResolvedValue({ ...empty(), connections: [connection] }); fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("article")).toBeDefined();
  });
  it("locks mutations after ambiguous failure until refresh verifies current state", async () => {
    await received(); mocks.request.mockRejectedValueOnce(new Error("private server internals")); fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect((await screen.findByRole("alert")).textContent).not.toContain("internals"); expect(screen.getByRole("button", { name: "Accept" }).hasAttribute("disabled")).toBe(true);
    mocks.request.mockResolvedValue({ ...empty(), incoming: [request] }); fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Refresh connections" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept" }).hasAttribute("disabled")).toBe(false));
  });
  it("aborts pending reads on unmount and ignores late payloads", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise); const { unmount } = render(<ConnectionsExperience />);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce()); const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal; unmount(); expect(signal.aborted).toBe(true);
    await act(async () => { pending.resolve({ ...empty(), connections: [connection] }); }); expect(screen.queryByText("Sarah Chen")).toBeNull();
  });
  it("aborts pending mutations on unmount and ignores late acceptance", async () => {
    await received(); const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise); fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    const signal = mocks.request.mock.calls[1]![1].signal as AbortSignal; cleanup(); expect(signal.aborted).toBe(true);
    await act(async () => { pending.resolve({ connection }); }); expect(screen.queryByRole("status")).toBeNull();
  });
  it("does not guess missing conversation permissions or expose anonymous data", async () => {
    mocks.request.mockResolvedValue({ ...empty(), connections: [{ ...connection, conversation: null, person: { ...person, profile: { firstName: null, lastName: null, headline: null, avatarUrl: null, city: null, country: null }, secretName: "Forbidden name" } }], anonymous: [{ name: "Secret anonymous peer" }] }); render(<ConnectionsExperience />);
    expect(await screen.findByText("Conversation unavailable")).toBeDefined(); expect(screen.queryByRole("link", { name: "Message" })).toBeNull(); expect(screen.queryByText(/Forbidden name|Secret anonymous peer|Bengaluru/)).toBeNull();
  });
});

describe("connection projection safety", () => {
  it("discards hidden and unsafe avatars without fishing in nested profiles", () => {
    for (const avatarUrl of [null, "javascript:alert(1)", "data:image/svg+xml,secret", "//tracker.invalid/private", "/\\evil"]) {
      const result = adaptConnections({ ...empty(), connections: [{ ...connection, person: { ...person, profile: { ...person.profile, avatarUrl, profile: { avatarUrl: "/private/secret" } } } }] });
      expect(result?.[0]?.avatarUrl).toBeUndefined();
    }
  });
  it("rejects duplicate response rows and malformed metadata", () => {
    expect(adaptConnections({ ...empty(), connections: [connection, connection] })).toBeNull();
    expect(adaptConnections({ ...empty(), incoming: [request, request] })).toBeNull();
    expect(adaptConnections({ ...empty(), connections: [{ ...connection, person: { ...person, profile: { ...person.profile, city: 4 } } }] })).toBeNull();
  });
});
