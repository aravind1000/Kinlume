// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ children, onClick, ...props }: React.ComponentProps<"a">) => (
    <a {...props} onClick={(event) => { event.preventDefault(); onClick?.(event); }}>{children}</a>
  ),
}));

import { ConnectionFeedbackDialog } from "@/components/nexus/connection-feedback-dialog";
import { ConnectionsExperience } from "@/components/nexus/account-surfaces";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderDialog(options: {
  feedback?: { rating: "EXTREMELY_USEFUL" | "USEFUL" | "NEUTRAL" | "NOT_USEFUL" | "BAD_MATCH"; reason: string | null } | null;
  onClose?: ReturnType<typeof vi.fn>;
  onSaved?: ReturnType<typeof vi.fn>;
} = {}) {
  const onClose = options.onClose ?? vi.fn();
  const onSaved = options.onSaved ?? vi.fn();
  render(<ConnectionFeedbackDialog
    connectionId="connection/1"
    personName="Sarah Chen"
    feedback={options.feedback ?? null}
    onClose={onClose}
    onSaved={onSaved}
  />);
  return { onClose, onSaved };
}

describe("private connection feedback dialog", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("offers the five exact private ratings and requires a choice", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog", { name: "Private feedback for Sarah Chen" });
    for (const label of ["Extremely useful", "Useful", "Neutral", "Not useful", "Bad match"]) {
      expect(within(dialog).getByRole("radio", { name: label })).toBeDefined();
    }
    expect(within(dialog).getAllByRole("radio")).toHaveLength(5);
    expect(within(dialog).getByRole("button", { name: "Save private feedback" }).hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByText(/improves your matching/i).textContent).toMatch(/not a public endorsement or reputation label/i);
  });

  it("posts the exact create payload once and updates the parent only after strict success", async () => {
    const pending = deferred<unknown>();
    mocks.request.mockReturnValue(pending.promise);
    const { onClose, onSaved } = renderDialog();
    fireEvent.click(screen.getByRole("radio", { name: "Useful" }));
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "The introduction produced a concrete next step." } });
    const form = screen.getByRole("dialog").querySelector("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/connections/connection%2F1/feedback", {
      method: "POST",
      body: JSON.stringify({ rating: "USEFUL", reason: "The introduction produced a concrete next step." }),
    });
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { pending.resolve({ feedback: { rating: "USEFUL", reason: "The introduction produced a concrete next step." } }); });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({ rating: "USEFUL", reason: "The introduction produced a concrete next step." });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("prefills, edits, and explicitly clears only the viewer's saved reason", async () => {
    mocks.request.mockResolvedValue({ feedback: { rating: "BAD_MATCH", reason: null } });
    const { onSaved } = renderDialog({ feedback: { rating: "USEFUL", reason: "Old private note" } });
    expect((screen.getByRole("radio", { name: "Useful" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe("Old private note");
    fireEvent.click(screen.getByRole("radio", { name: "Bad match" }));
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save private feedback" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith({ rating: "BAD_MATCH", reason: null }));
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body)).toEqual({ rating: "BAD_MATCH", reason: "" });
  });

  it("accepts 1,000 reason characters and rejects 1,001 without sending", async () => {
    mocks.request.mockResolvedValue({ feedback: { rating: "NEUTRAL", reason: "x".repeat(1_000) } });
    renderDialog();
    fireEvent.click(screen.getByRole("radio", { name: "Neutral" }));
    const reason = screen.getByLabelText("Reason (optional)");
    fireEvent.change(reason, { target: { value: "x".repeat(1_001) } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("1,000 characters or fewer");
    fireEvent.change(reason, { target: { value: "x".repeat(1_000) } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());
  });

  it("keeps the choice and reason for retry after network or malformed responses", async () => {
    mocks.request
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ feedback: { rating: "UNKNOWN", reason: "Keep this note" } })
      .mockResolvedValueOnce({ feedback: { rating: "NOT_USEFUL", reason: "Keep this note" } });
    const { onSaved } = renderDialog();
    fireEvent.click(screen.getByRole("radio", { name: "Not useful" }));
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "Keep this note" } });

    for (const expected of ["could not be saved", "unexpected feedback response"]) {
      fireEvent.click(screen.getByRole("button", { name: "Save private feedback" }));
      expect((await screen.findByRole("alert")).textContent?.toLowerCase()).toContain(expected);
      expect((screen.getByRole("radio", { name: "Not useful" }) as HTMLInputElement).checked).toBe(true);
      expect((screen.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe("Keep this note");
      expect(onSaved).not.toHaveBeenCalled();
    }

    fireEvent.click(screen.getByRole("button", { name: "Save private feedback" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith({ rating: "NOT_USEFUL", reason: "Keep this note" }));
  });

  it("cancels with the button or Escape without sending or changing the parent", () => {
    const first = renderDialog({ feedback: { rating: "USEFUL", reason: "Saved" } });
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "Unsaved" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(first.onClose).toHaveBeenCalledOnce();
    expect(first.onSaved).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    cleanup();

    const second = renderDialog();
    fireEvent.click(screen.getByRole("radio", { name: "Useful" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(second.onClose).toHaveBeenCalledOnce();
    expect(second.onSaved).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens from a connected row and changes the row only after a strict save", async () => {
    mocks.request
      .mockResolvedValueOnce({
        connections: [{
          id: "connection-1",
          relationshipType: "COLLABORATION",
          introduction: "Compare a useful next step.",
          connectedAt: "2026-09-29T10:00:00.000Z",
          person: { id: "peer-1", profile: { firstName: "Sarah", lastName: "Chen", headline: "Product designer", avatarUrl: null, city: null, country: null } },
          conversation: { id: "conversation-1", lastMessageAt: null },
          viewerFeedback: null,
        }],
        incoming: [],
        outgoing: [],
      })
      .mockResolvedValueOnce({ feedback: { rating: "USEFUL", reason: "A useful working session." } });
    render(<ConnectionsExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Share private feedback for Sarah Chen" }));
    fireEvent.click(screen.getByRole("radio", { name: "Useful" }));
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "A useful working session." } });
    const pendingUpdateLabel = screen.getByRole("button", { name: "Save private feedback" });
    fireEvent.click(pendingUpdateLabel);
    expect(await screen.findByRole("button", { name: "Edit private feedback for Sarah Chen" })).toBeDefined();
    expect(screen.getByText("Your private feedback: Useful")).toBeDefined();
  });

  it("shows the recoverable connection-load state for malformed saved feedback", async () => {
    mocks.request.mockResolvedValue({
      connections: [{
        id: "connection-1",
        relationshipType: "COLLABORATION",
        introduction: null,
        connectedAt: "2026-09-29T10:00:00.000Z",
        person: { id: "peer-1", profile: { firstName: "Sarah", lastName: "Chen", headline: null, avatarUrl: null, city: null, country: null } },
        conversation: null,
        viewerFeedback: { rating: "PEER_SECRET", reason: "Must not be hidden as null" },
      }],
      incoming: [],
      outgoing: [],
    });
    render(<ConnectionsExperience />);
    expect(await screen.findByText("Connections are temporarily unavailable.")).toBeDefined();
    expect(screen.getByText("The server returned an unexpected connection response.")).toBeDefined();
    expect(screen.queryByText("Sarah Chen")).toBeNull();
  });
});
