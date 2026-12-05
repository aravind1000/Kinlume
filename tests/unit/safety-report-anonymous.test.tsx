// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mocks.params }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request,
}));

import { SafetyReport } from "@/components/nexus/safety-report";
import { NexusApiError } from "@/components/nexus/api-client";

const reportReceipt = { report: { id: "report-1", status: "OPEN", createdAt: "2026-10-01T00:00:00.000Z" } };
const blockReceipt = { block: { id: "block-1", blockerId: "viewer-1", blockedId: "person-1", createdAt: "2026-10-01T00:00:00.000Z" } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { promise, resolve }; }

describe("anonymous safety reporting", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.params = new URLSearchParams(); mocks.request.mockResolvedValue(reportReceipt); });
  afterEach(cleanup);

  it.each([
    ["anonymousIntroduction=intro-1", "ANONYMOUS_INTRODUCTION", "anonymous request"],
    ["conversation=conversation-1", "CONVERSATION", "anonymous conversation"],
    ["circlePost=post-1", "CIRCLE_POST", "Circle discussion"],
    ["circleComment=comment-1", "CIRCLE_COMMENT", "Circle comment"],
  ])("maps %s to a bounded report without peer identity or implicit blocking", async (query, targetType, label) => {
    mocks.params = new URLSearchParams(query);
    render(<SafetyReport />);
    expect(screen.getByRole("heading", { name: new RegExp(`Report this ${label}`, "i") })).toBeDefined();
    expect(screen.queryByText(/block this person/i)).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Only the review context needed." } });
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    const targetId = query.split("=")[1];
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/reports", {
      method: "POST",
      signal: expect.any(AbortSignal),
      body: JSON.stringify({ targetType, targetId, reason: "UNSAFE_BEHAVIOR", details: "Only the review context needed." }),
    }));
    expect(mocks.request.mock.calls.some(([url]) => url === "/api/blocks")).toBe(false);
    expect(await screen.findByText("Your report was received.")).toBeDefined();
    expect(document.body.textContent).not.toMatch(/peer id|user id/i);
  });

  it("keeps the anonymous conversation report form available after a recoverable failure", async () => {
    mocks.params = new URLSearchParams("conversation=conversation-1");
    mocks.request.mockRejectedValueOnce(new NexusApiError("Too many reports. Try again later.", 429));
    render(<SafetyReport />);
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Too many reports/i));
    expect(screen.getByRole("button", { name: "Submit private report" })).toBeDefined();
  });

  it("keeps a confirmed report receipt and retries only blocking after partial failure", async () => {
    mocks.params = new URLSearchParams("user=person-1");
    mocks.request.mockResolvedValueOnce(reportReceipt).mockRejectedValueOnce(new Error("block network failure")).mockResolvedValueOnce(blockReceipt);
    render(<SafetyReport />);
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    expect(await screen.findByRole("heading", { name: "Your report was received." })).toBeDefined();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("blocking could not be confirmed"));
    expect(screen.queryByText("The account is blocked from contacting you.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit private report" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry blocking only" }));
    expect(await screen.findByText("The account is blocked from contacting you.")).toBeDefined();
    expect(mocks.request.mock.calls.filter(([url]) => url === "/api/reports")).toHaveLength(1);
    expect(mocks.request.mock.calls.filter(([url]) => url === "/api/blocks")).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not block when the reporter opts out", async () => {
    mocks.params = new URLSearchParams("user=person-1"); render(<SafetyReport />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    await screen.findByRole("heading", { name: "Your report was received." });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry blocking only" })).toBeNull();
    expect(screen.queryByText("The account is blocked from contacting you.")).toBeNull();
  });

  it("does not use a user query parameter to block an anonymous report", async () => {
    mocks.params = new URLSearchParams("conversation=anonymous-1&user=person-1"); render(<SafetyReport />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    await screen.findByRole("heading", { name: "Your report was received." });
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body).targetType).toBe("CONVERSATION");
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("locks duplicate report submissions synchronously while the request is pending", async () => {
    mocks.params = new URLSearchParams("message=message-1");
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    render(<SafetyReport />);
    const form = screen.getByRole("button", { name: "Submit private report" }).closest("form")!;
    fireEvent.submit(form); fireEvent.submit(form);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
    await act(async () => pending.resolve(reportReceipt));
    expect(screen.getByRole("heading", { name: "Your report was received." })).toBeDefined();
  });

  it("locks duplicate block retries without resubmitting a report", async () => {
    mocks.params = new URLSearchParams("user=person-1");
    const pending = deferred<unknown>();
    mocks.request.mockResolvedValueOnce(reportReceipt).mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(pending.promise);
    render(<SafetyReport />); fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    const retry = await screen.findByRole("button", { name: "Retry blocking only" });
    fireEvent.click(retry); fireEvent.click(retry);
    expect(mocks.request.mock.calls.filter(([url]) => url === "/api/blocks")).toHaveLength(2);
    await act(async () => pending.resolve(blockReceipt));
    expect(screen.getByText("The account is blocked from contacting you.")).toBeDefined();
  });

  it.each([{}, { report: { id: "report-1" } }, { report: { id: "r", status: "MADE_UP", createdAt: "2026-10-01T00:00:00.000Z" } }])("does not claim success or permit duplicate reporting for malformed receipt %j", async (payload) => {
    mocks.params = new URLSearchParams("user=person-1"); mocks.request.mockResolvedValueOnce(payload);
    render(<SafetyReport />); fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    expect(await screen.findByRole("heading", { name: "Report delivery is unconfirmed." })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Your report was received." })).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit private report" })).toBeNull();
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it.each([new Error("internal credential"), new NexusApiError("Timed out", 504), new NexusApiError("Network failure", 0)])("does not automatically repeat an indeterminate report request", async (error) => {
    mocks.params = new URLSearchParams("message=message-1"); mocks.request.mockRejectedValueOnce(error);
    render(<SafetyReport />); fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    expect(await screen.findByRole("heading", { name: "Report delivery is unconfirmed." })).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain("To avoid a duplicate");
    expect(document.body.textContent).not.toContain("internal credential");
    expect(screen.queryByRole("button", { name: "Submit private report" })).toBeNull();
  });

  it.each([{}, { block: { ...blockReceipt.block, blockedId: "wrong-person" } }, { block: { ...blockReceipt.block, blockerId: "person-1" } }])("rejects an unverified or wrong-target block response %j", async (payload) => {
    mocks.params = new URLSearchParams("user=person-1"); mocks.request.mockResolvedValueOnce(reportReceipt).mockResolvedValueOnce(payload);
    render(<SafetyReport />); fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("heading", { name: "Your report was received." })).toBeDefined();
    expect(screen.queryByText("The account is blocked from contacting you.")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry blocking only" })).toBeDefined();
  });

  it("aborts the old request and resets all state when the report target changes", async () => {
    mocks.params = new URLSearchParams("user=person-1");
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
    const view = render(<SafetyReport />); fireEvent.change(screen.getByRole("textbox"), { target: { value: "Old private context" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal;
    mocks.params = new URLSearchParams("message=new-message"); view.rerender(<SafetyReport />);
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole("heading", { name: "Report this message." })).toBeDefined();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    await act(async () => pending.resolve(reportReceipt));
    expect(screen.queryByRole("heading", { name: "Your report was received." })).toBeNull();
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("aborts on unmount and never starts a following block request", async () => {
    mocks.params = new URLSearchParams("user=person-1");
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise);
    const view = render(<SafetyReport />); fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal;
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(reportReceipt));
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("validates and trims details before sending", async () => {
    mocks.params = new URLSearchParams("message=message-1"); render(<SafetyReport />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Needed context  " } });
    fireEvent.click(screen.getByRole("button", { name: "Submit private report" }));
    await screen.findByRole("heading", { name: "Your report was received." });
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body).details).toBe("Needed context");
  });

  it.each(["", "user=", "user=%20%20", "user=" + "x".repeat(192)])("has no submission action without a valid target %s", (query) => {
    mocks.params = new URLSearchParams(query); render(<SafetyReport />);
    expect(screen.getByRole("heading", { name: "Choose something to report." })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Submit private report" })).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
