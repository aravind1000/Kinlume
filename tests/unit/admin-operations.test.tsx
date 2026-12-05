// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { OPERATIONS_QUEUE_KINDS, OPERATIONS_WORKER_KINDS, type OperationsHealth } from "@/lib/operations/contract";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", () => ({ apiRequest: mocks.request }));
import { AdminOperations } from "@/components/nexus/admin-operations";

function snapshot(): OperationsHealth {
  return {
    version: 1, readiness: { database: "UP", migrations: "CURRENT", schema: "NOT_CHECKED" },
    queues: OPERATIONS_QUEUE_KINDS.map((kind) => ({ kind, pending: 7, due: 2, deadLetters: 1, oldestDueAge: "5M_TO_15M" })),
    events: { retained: 27, expired: 3, oldestExpiredAge: "15M_TO_1H", deliveryLag: "NOT_MEASURED" },
    workers: OPERATIONS_WORKER_KINDS.map((kind) => ({ kind, state: "SUCCEEDED", lease: "NONE", lastHealthyAge: "UNDER_5M" })),
  };
}

beforeEach(() => { vi.clearAllMocks(); mocks.request.mockResolvedValue(snapshot()); });
afterEach(cleanup);

it("loads real aggregate groups without rendering member or provider detail", async () => {
  render(<AdminOperations />);
  expect(screen.getByText("Loading operational health...")).toBeTruthy();
  const email = await screen.findByRole("region", { name: "Email jobs" });
  expect(within(email).getByText("5–15 minutes")).toBeTruthy();
  expect(within(email).getByText("7")).toBeTruthy();
  expect(screen.getByText("Delivery lag is not measured.")).toBeTruthy();
  expect(screen.getByText("This snapshot does not check full schema admission.")).toBeTruthy();
  expect(mocks.request).toHaveBeenCalledWith("/api/admin/operations", expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }));
});

it("shows a bounded error and retries without exposing provider error text", async () => {
  mocks.request.mockRejectedValueOnce(new Error("sentinel-private-provider-response"));
  render(<AdminOperations />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(document.body.textContent).not.toContain("sentinel");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "Email jobs" })).toBeTruthy();
  expect(mocks.request).toHaveBeenCalledTimes(2);
});

it("rejects a malformed or overbroad response rather than showing invented zero metrics", async () => {
  mocks.request.mockResolvedValueOnce({ ...snapshot(), providerError: "sentinel-private-response" });
  render(<AdminOperations />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Email jobs" })).toBeNull();
  expect(document.body.textContent).not.toContain("sentinel");
});

it("refreshes the snapshot on demand and cancels an unmounted request", async () => {
  const { unmount } = render(<AdminOperations />);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh health" }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
  const init = mocks.request.mock.calls[1]![1] as RequestInit;
  unmount();
  expect(init.signal?.aborted).toBe(true);
});
