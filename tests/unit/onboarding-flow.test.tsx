// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onboardingSchema } from "@/lib/validation/profile";

const mocks = vi.hoisted(() => ({ request: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }) }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request,
}));
import { OnboardingFlow } from "@/components/nexus/onboarding-flow";
import { NexusApiError } from "@/components/nexus/api-client";

const identity = { firstName: "Asha", lastName: "Rao", location: "Bengaluru, India", timezone: "Asia/Kolkata", languages: "English, Hindi" };

function change(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function next() { fireEvent.click(screen.getByRole("button", { name: "Continue" })); }
function completeToReview() {
  next();
  change(/focused on right now/, "Build a useful education product");
  change(/building or exploring/, "Learning platform");
  next();
  change(/Technical or craft skills/, "TypeScript, UX research");
  next();
  change(/gladly offer/, "Architecture reviews");
  change(/move you forward/, "A design collaborator");
  next();
  change(/Interests and curiosity/, "Education, Accessibility");
  next();
}

beforeEach(() => { vi.clearAllMocks(); mocks.request.mockReset(); });
afterEach(cleanup);

describe("compact profile setup", () => {
  it("prefills existing registration identity without claiming autosave or storing private drafts", () => {
    const localWrite = vi.spyOn(Storage.prototype, "setItem");
    render(<OnboardingFlow initial={identity} />);
    expect(screen.getByLabelText(/First name/)).toHaveValue("Asha");
    expect(screen.getByLabelText(/Last name/)).toHaveValue("Rao");
    expect(screen.getByLabelText("Timezone")).toHaveValue("Asia/Kolkata");
    expect(screen.getByText("Saved when you finish")).toBeVisible();
    change(/City or region/, "Pune, India");
    expect(localWrite).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    localWrite.mockRestore();
  });

  it("validates identity and prevents skipping ahead to an unvisited step", () => {
    render(<OnboardingFlow />);
    expect(screen.getByRole("button", { name: "6. Ready" })).toBeDisabled();
    next();
    expect(screen.getByRole("alert")).toHaveTextContent("Add your name and approximate location");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Let's discover");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("provides accessible selection, completed-step editing and keeps entered values", () => {
    render(<OnboardingFlow initial={identity} />);
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Edit goals" }));
    expect(screen.getByLabelText(/focused on right now/)).toHaveValue("Build a useful education product");
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: /5. Preferences/ }));
    expect(screen.getByRole("button", { name: "Collaboration" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Mentorship" }));
    expect(screen.getByRole("button", { name: "Mentorship" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /6. Ready/ }));
    expect(screen.getByText("Build a useful education product", { exact: true })).toBeVisible();
  });

  it("validates the real payload schema and applies selected privacy to every entered field", async () => {
    mocks.request.mockResolvedValue({});
    render(<OnboardingFlow initial={identity} />);
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Edit privacy" }));
    change(/Default field visibility/, "PRIVATE");
    next();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/home?welcome=true"));
    const [path, options] = mocks.request.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/onboarding");
    const parsed = onboardingSchema.parse(JSON.parse(String(options.body)));
    expect(parsed.profile).toMatchObject({ firstName: "Asha", lastName: "Rao", city: "Bengaluru, India", currentBuilding: "Learning platform" });
    expect(parsed.fieldPrivacy).toEqual({ name: "PRIVATE", headline: "PRIVATE", avatarUrl: "PRIVATE", ageRange: "PRIVATE", location: "PRIVATE", languages: "PRIVATE", currentFocus: "PRIVATE", currentBuilding: "PRIVATE", currentLearning: "PRIVATE", currentExploring: "PRIVATE", bio: "PRIVATE" });
    expect(parsed.goals[0]?.visibility).toBe("PRIVATE");
    expect(parsed.skills[0]?.visibility).toBe("PRIVATE");
    expect(parsed.preferences?.defaultProfileVisibility).toBe("PRIVATE");
    expect(parsed.preferences?.anonymousIntroductions).toBe(false);
  });

  it("enables anonymous introductions only after explicit selection", async () => {
    mocks.request.mockResolvedValue({});
    render(<OnboardingFlow initial={identity} />);
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Edit privacy" }));
    const anonymous = screen.getByRole("checkbox", { name: /Allow anonymous introductions/ });
    expect(anonymous).not.toBeChecked();
    fireEvent.click(anonymous);
    next();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    const payload = onboardingSchema.parse(JSON.parse(String((mocks.request.mock.calls[0]?.[1] as RequestInit).body)));
    expect(payload.preferences?.anonymousIntroductions).toBe(true);
  });

  it("keeps long goal context in the graph description instead of silently discarding it", async () => {
    mocks.request.mockResolvedValue({});
    const longGoal = "Build an accessible education product with collaborative learning tools and a curriculum that helps new developers practice real-world software design";
    render(<OnboardingFlow initial={{ ...identity, currentGoals: longGoal, skills: "TypeScript" }} />);
    for (let step = 0; step < 5; step += 1) next();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    const payload = onboardingSchema.parse(JSON.parse(String((mocks.request.mock.calls[0]?.[1] as RequestInit).body)));
    expect(payload.goals[0]).toMatchObject({ name: longGoal.slice(0, 120), description: longGoal });
  });

  it("rejects an invalid photo before submission and allows removing a selected file", () => {
    render(<OnboardingFlow initial={identity} />);
    fireEvent.change(screen.getByLabelText("Profile photo"), { target: { files: [new File(["not an image"], "picture.svg", { type: "image/svg+xml" })] } });
    expect(screen.getByRole("alert")).toHaveTextContent("JPEG, PNG, or WebP");
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Profile photo"), { target: { files: [new File(["image"], "profile.png", { type: "image/png" })] } });
    expect(screen.getByText("profile.png")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remove selected photo" }));
    expect(screen.queryByText("profile.png")).not.toBeInTheDocument();
  });

  it("locks duplicate submissions, edits and navigation while saving", async () => {
    let resolveRequest: (value: object) => void = () => undefined;
    mocks.request.mockReturnValue(new Promise((resolve) => { resolveRequest = resolve; }));
    render(<OnboardingFlow initial={identity} />);
    completeToReview();
    const submit = screen.getByRole("button", { name: "Show me who I should meet" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit identity" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /1. You/ })).toBeDisabled();
    await act(async () => resolveRequest({}));
    expect(mocks.replace).toHaveBeenCalledWith("/home?welcome=true");
  });

  it("retains answers on save failure and does not reupload an already saved photo on retry", async () => {
    let attempts = 0;
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/uploads") return {};
      attempts += 1;
      if (attempts === 1) throw new NexusApiError("Please retry your profile", 503);
      return {};
    });
    render(<OnboardingFlow initial={identity} />);
    fireEvent.change(screen.getByLabelText("Profile photo"), { target: { files: [new File(["image"], "profile.png", { type: "image/png" })] } });
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please retry your profile");
    expect(screen.getByText("Build a useful education product", { exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/uploads")).toHaveLength(1);
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/onboarding")).toHaveLength(2);
  });

  it("routes field validation errors to the relevant step and keeps submitted answers", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Validation failed", 422, "VALIDATION_ERROR", { fieldErrors: { goals: ["A clearer goal is required"] } }));
    render(<OnboardingFlow initial={identity} />);
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Goals: A clearer goal is required");
    expect(screen.getByLabelText(/focused on right now/)).toHaveValue("Build a useful education product");
  });

  it("removes an already uploaded photo before saving when the user changes their mind after a failed finish", async () => {
    let attempts = 0;
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/uploads") return {};
      attempts += 1;
      if (attempts === 1) throw new NexusApiError("Retry profile save", 503);
      return {};
    });
    render(<OnboardingFlow initial={identity} />);
    fireEvent.change(screen.getByLabelText("Profile photo"), { target: { files: [new File(["image"], "profile.png", { type: "image/png" })] } });
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Edit identity" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove selected photo" }));
    fireEvent.click(screen.getByRole("button", { name: /6. Ready/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    expect(mocks.request.mock.calls.map(([path, options]) => [path, (options as RequestInit)?.method])).toEqual([
      ["/api/uploads", "POST"], ["/api/onboarding", "POST"], ["/api/uploads", "DELETE"], ["/api/onboarding", "POST"],
    ]);
  });

  it("does not finish while deleting a previously uploaded photo fails and retries deletion safely", async () => {
    let deleteAttempts = 0;
    let onboardingAttempts = 0;
    mocks.request.mockImplementation(async (path: string, options: RequestInit) => {
      if (path === "/api/uploads" && options.method === "DELETE") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) throw new NexusApiError("Could not remove photo", 503);
      }
      if (path === "/api/onboarding") {
        onboardingAttempts += 1;
        if (onboardingAttempts === 1) throw new NexusApiError("Retry profile save", 503);
      }
      return {};
    });
    render(<OnboardingFlow initial={identity} />);
    fireEvent.change(screen.getByLabelText("Profile photo"), { target: { files: [new File(["image"], "profile.png", { type: "image/png" })] } });
    completeToReview();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Edit identity" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove selected photo" }));
    fireEvent.click(screen.getByRole("button", { name: /6. Ready/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not remove photo");
    expect(onboardingAttempts).toBe(1);
    expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show me who I should meet" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    expect(deleteAttempts).toBe(2);
    expect(onboardingAttempts).toBe(2);
  });
});
