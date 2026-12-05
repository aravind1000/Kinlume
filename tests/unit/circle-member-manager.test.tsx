// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { CircleMemberManager } from "@/components/nexus/circle-membership";
import { NexusApiError } from "@/components/nexus/api-client";

const endpoint = "/api/circles/circle%2Fone/members";
const members = [
  { id: "owner", userId: "owner", role: "OWNER", status: "ACTIVE", user: { id: "owner", name: "Maya Shah" } },
  { id: "member/one", userId: "private-user", role: "MEMBER", status: "ACTIVE", user: { id: "private-user", name: "Kinlume member" } },
  { id: "request/one", userId: "request-user", role: "MEMBER", status: "PENDING", invitedAt: null, user: { id: "request-user", name: "Dev Singh" } },
  { id: "invitation/one", userId: "invite-user", role: "MEMBER", status: "PENDING", invitedAt: "2026-09-30T12:00:00.000Z", user: { id: "invite-user", name: "Asha Rao" } },
];

async function renderManager(onChange = vi.fn()) {
  const result = render(<CircleMemberManager circleId="circle/one" onChange={onChange} />);
  await screen.findByRole("article", { name: "Maya Shah" });
  return result;
}

describe("compact owner Circle member manager", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.request.mockResolvedValue({ members });
  });
  afterEach(() => cleanup());

  it("shows only server-projected names and distinguishes members, requests and invitations", async () => {
    await renderManager();
    expect(screen.getByRole("heading", { name: "Manage members", level: 2 })).toBeDefined();
    expect(screen.getAllByRole("article")).toHaveLength(4);
    expect(screen.getByText("Owner")).toBeDefined();
    expect(screen.getByText("Member")).toBeDefined();
    expect(screen.getByText("Access requested")).toBeDefined();
    expect(screen.getByText("Invitation pending")).toBeDefined();
    expect(screen.getByRole("link", { name: "Kinlume member" }).getAttribute("href")).toBe("/profile/private-user");
    expect(within(screen.getByRole("article", { name: "Maya Shah" })).queryByRole("button")).toBeNull();
    expect(within(screen.getByRole("article", { name: "Asha Rao" })).queryByRole("button", { name: "Approve request" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Approve request" })).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith(endpoint, { signal: expect.any(AbortSignal) });
  });

  it("filters actual memberships without additional requests", async () => {
    await renderManager();
    const filters = screen.getByRole("group", { name: "Filter circle members" });
    fireEvent.click(within(filters).getByRole("button", { name: /^Pending/ }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByRole("article", { name: "Maya Shah" })).toBeNull();
    expect(within(filters).getByRole("button", { name: /^Pending/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(filters).getByRole("button", { name: /^Members/ }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByRole("article", { name: "Dev Singh" })).toBeNull();
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("shows a useful empty pending view", async () => {
    mocks.request.mockResolvedValue({ members: members.slice(0, 2) });
    await renderManager();
    fireEvent.click(screen.getByRole("button", { name: /^Pending/ }));
    expect(screen.getByText("No pending requests or invitations.")).toBeDefined();
  });

  it("invites with a trimmed identifier and clears the draft only after confirmed success", async () => {
    let resolveRequest: (value: unknown) => void = () => undefined;
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => options?.method === "POST" ? new Promise((resolve) => { resolveRequest = resolve; }) : Promise.resolve({ members }));
    const changed = vi.fn();
    await renderManager(changed);
    const input = screen.getByLabelText("Member email or user ID") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  new@sample.test  " } });
    fireEvent.click(screen.getByRole("button", { name: "Invite member" }));
    fireEvent.submit(input.closest("form")!);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenLastCalledWith(endpoint, { method: "POST", body: JSON.stringify({ identifier: "new@sample.test" }), signal: expect.any(AbortSignal) });
    expect(input.value).toBe("  new@sample.test  ");
    expect(screen.getByRole("button", { name: "Approve request" }).hasAttribute("disabled")).toBe(true);
    await act(async () => resolveRequest({ member: { id: "new", status: "PENDING" } }));
    expect(input.value).toBe("");
    expect(screen.getByText("Invitation recorded. New invitees must accept before joining.")).toBeDefined();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("does not claim an invitation was created when the server returns an existing active member", async () => {
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => Promise.resolve(options?.method === "POST" ? { member: { id: "member/one", status: "ACTIVE" } } : { members }));
    await renderManager();
    fireEvent.change(screen.getByLabelText("Member email or user ID"), { target: { value: "existing@sample.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Invite member" }));
    expect(await screen.findByText("This person is already a member of this Circle.")).toBeDefined();
    expect(screen.queryByText(/Invitation recorded/)).toBeNull();
  });

  it("approves only a join request and preserves an unrelated invitation draft", async () => {
    let current = members;
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => {
      if (options?.method === "PATCH") {
        current = members.map((member) => member.id === "request/one" ? { ...member, status: "ACTIVE" } : member);
        return Promise.resolve({ member: { id: "request/one", status: "ACTIVE" } });
      }
      return Promise.resolve({ members: current });
    });
    const changed = vi.fn();
    await renderManager(changed);
    const input = screen.getByLabelText("Member email or user ID") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "keep-this@sample.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    await screen.findByText("Join request approved.");
    expect(mocks.request).toHaveBeenCalledWith(`${endpoint}/request%2Fone`, { method: "PATCH", body: JSON.stringify({ approve: true }), signal: expect.any(AbortSignal) });
    expect(input.value).toBe("keep-this@sample.test");
    expect(within(screen.getByRole("article", { name: "Asha Rao" })).getByText("Invitation pending")).toBeDefined();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("requires a cancelable, focused confirmation before removing a member", async () => {
    await renderManager();
    const trigger = screen.getByRole("button", { name: "Remove member" });
    trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Remove member?" });
    expect(within(dialog).getByText("Kinlume member")).toBeDefined();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(mocks.request).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("article", { name: "Kinlume member" })).toBeDefined();
  });

  it("confirms the correct membership endpoint once, prevents busy dismissal, and recovers focus after removing its trigger", async () => {
    let resolveRequest: (value: unknown) => void = () => undefined;
    let current = members;
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => options?.method === "PATCH" ? new Promise((resolve) => { resolveRequest = resolve; }) : Promise.resolve({ members: current }));
    const changed = vi.fn();
    await renderManager(changed);
    const input = screen.getByLabelText("Member email or user ID") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "keep@sample.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm removal" }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement!);
    expect(within(dialog).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenLastCalledWith(`${endpoint}/member%2Fone`, { method: "PATCH", body: JSON.stringify({ approve: false }), signal: expect.any(AbortSignal) });
    current = members.filter((member) => member.id !== "member/one");
    await act(async () => resolveRequest({ member: { id: "member/one", status: "REMOVED" } }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("article", { name: "Kinlume member" })).toBeNull();
    expect(screen.getByText("Member removed from this Circle.")).toBeDefined();
    expect(input.value).toBe("keep@sample.test");
    expect(changed).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it.each([["Dev Singh", "Remove join request?"], ["Asha Rao", "Remove invitation?"]])("distinguishes pending removal for %s", async (name, title) => {
    await renderManager();
    fireEvent.click(within(screen.getByRole("article", { name })).getByRole("button", { name: "Remove request or invitation" }));
    expect(screen.getByRole("dialog", { name: title })).toBeDefined();
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("keeps the confirmation and member intact on a failed removal without retrying the mutation", async () => {
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => options?.method === "PATCH" ? Promise.reject(new NexusApiError("You no longer have permission.", 403, "FORBIDDEN")) : Promise.resolve({ members }));
    const changed = vi.fn();
    await renderManager(changed);
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm removal" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("You no longer have permission.");
    expect(within(dialog).queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(screen.getByRole("article", { name: "Kinlume member" })).toBeDefined();
    expect(changed).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("offers a read-only retry for list failure without enabling stale mutations", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Members are temporarily unavailable.", 503, "UNAVAILABLE")).mockResolvedValue({ members });
    render(<CircleMemberManager circleId="circle/one" onChange={vi.fn()} />);
    await screen.findByText("Members are temporarily unavailable.");
    expect(within(screen.getByRole("group", { name: "Filter circle members" })).getAllByRole("button").map((button) => button.textContent)).toEqual(["All", "Members", "Pending"]);
    fireEvent.change(screen.getByLabelText("Member email or user ID"), { target: { value: "new@sample.test" } });
    expect(screen.getByRole("button", { name: "Invite member" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry members" }));
    await screen.findByRole("article", { name: "Maya Shah" });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request.mock.calls.every(([, options]) => !(options as RequestInit).method)).toBe(true);
  });

  it("preserves failed invite input and never shows success for an unexpected server response", async () => {
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => Promise.resolve(options?.method === "POST" ? { member: { id: "new", status: "REMOVED" } } : { members }));
    const changed = vi.fn();
    await renderManager(changed);
    const input = screen.getByLabelText("Member email or user ID") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "new@sample.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Invite member" }));
    await screen.findByRole("alert");
    expect(input.value).toBe("new@sample.test");
    expect(screen.queryByText(/Invitation recorded/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it("aborts a loading request on unmount", () => {
    mocks.request.mockImplementation(() => new Promise(() => undefined));
    const view = render(<CircleMemberManager circleId="circle/one" onChange={vi.fn()} />);
    expect(within(screen.getByRole("group", { name: "Filter circle members" })).getAllByRole("button").map((button) => button.textContent)).toEqual(["All", "Members", "Pending"]);
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal!;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("aborts a pending mutation on unmount and ignores its later result", async () => {
    let resolveRequest: (value: unknown) => void = () => undefined;
    mocks.request.mockImplementation((_path: string, options?: RequestInit) => options?.method === "POST" ? new Promise((resolve) => { resolveRequest = resolve; }) : Promise.resolve({ members }));
    const changed = vi.fn();
    const view = await renderManager(changed);
    fireEvent.change(screen.getByLabelText("Member email or user ID"), { target: { value: "new@sample.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Invite member" }));
    const signal = (mocks.request.mock.calls[1]![1] as RequestInit).signal!;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => resolveRequest({ member: { id: "new", status: "PENDING" } }));
    expect(changed).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("does not carry one Circle's names or invitation draft into a different Circle", async () => {
    mocks.request.mockImplementation((path: string) => path === endpoint ? Promise.resolve({ members }) : new Promise(() => undefined));
    const view = await renderManager();
    fireEvent.change(screen.getByLabelText("Member email or user ID"), { target: { value: "private-draft@sample.test" } });
    view.rerender(<CircleMemberManager circleId="another-circle" onChange={vi.fn()} />);
    expect(screen.queryByRole("article", { name: "Maya Shah" })).toBeNull();
    expect((screen.getByLabelText("Member email or user ID") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Loading members…")).toBeDefined();
    expect(mocks.request).toHaveBeenLastCalledWith("/api/circles/another-circle/members", { signal: expect.any(AbortSignal) });
  });
});
