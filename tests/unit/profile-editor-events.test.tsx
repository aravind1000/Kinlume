// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  router: { push: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { ProfileEditor } from "@/components/nexus/profile-editor";
import { NEXION_PROFILE_CHANGED_EVENT } from "@/components/nexus/profile-events";

const savedProfile = {
  user: {
    id: "viewer-profile-events",
    profile: { firstName: "Navigator", lastName: "Member", avatarUrl: "/api/media/saved-photo", languages: ["English"] },
    preference: { defaultProfileVisibility: "MATCHING_ONLY" },
    profilePrivacy: [], goals: [], skills: [], interests: [], needs: [], offers: [],
  },
};

const mutations = [
  { name: "upload", path: "/api/uploads", method: "POST", result: { object: { url: "/api/media/new-photo" } } },
  { name: "delete", path: "/api/uploads", method: "DELETE", result: { removed: true } },
  { name: "save", path: "/api/me", method: "PATCH", result: savedProfile },
] as const;

function startMutation(name: typeof mutations[number]["name"]) {
  if (name === "upload") {
    fireEvent.change(screen.getByLabelText("Profile photo", { exact: true, selector: 'input[type="file"]' }), {
      target: { files: [new File(["test-image"], "photo.png", { type: "image/png" })] },
    });
  } else if (name === "delete") {
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
  } else {
    fireEvent.change(screen.getByLabelText("Headline", { exact: true }), { target: { value: "A refreshed public headline" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save profile" })[0]!);
  }
}

describe("profile identity invalidation", () => {
  const profileChanged = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.request.mockReset();
    mocks.request.mockResolvedValue(savedProfile);
    window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, profileChanged);
  });
  afterEach(() => {
    cleanup();
    window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, profileChanged);
  });

  it.each(mutations)("refreshes identity only after a successful $name", async ({ name, path, method, result }) => {
    render(<ProfileEditor />);
    await screen.findByRole("heading", { name: "Edit your profile." });

    let complete!: (value: unknown) => void;
    mocks.request.mockImplementationOnce(() => new Promise<unknown>((resolve) => { complete = resolve; }));
    startMutation(name);

    expect(mocks.request).toHaveBeenLastCalledWith(path, expect.objectContaining({ method }));
    expect(profileChanged).not.toHaveBeenCalled();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
    await act(async () => { complete(result); });

    await waitFor(() => expect(profileChanged).toHaveBeenCalledOnce());
    // The event is only an invalidation signal; names, photo URLs, and private
    // profile fields stay in the authenticated API response, not its payload.
    expect(profileChanged.mock.calls[0]?.[0].detail).toBeUndefined();
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
    const avatar = screen.getByRole("img", { name: "Navigator Member's avatar" });
    if (name === "upload") expect(avatar.querySelector("img")?.getAttribute("src")).toBe("/api/media/new-photo");
    if (name === "delete") expect(avatar.querySelector("img")).toBeNull();
    if (name === "save") expect(mocks.router.push).toHaveBeenCalledWith("/profile");
  });

  it.each(mutations)("keeps existing identity and does not announce a failed $name", async ({ name }) => {
    render(<ProfileEditor />);
    await screen.findByRole("heading", { name: "Edit your profile." });
    mocks.request.mockRejectedValueOnce(new Error("Unable to save this change."));
    startMutation(name);

    expect((await screen.findByRole("alert")).textContent).toBe("Unable to save this change.");
    expect(profileChanged).not.toHaveBeenCalled();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
    const avatar = screen.getByRole("img", { name: "Navigator Member's avatar" });
    expect(avatar.querySelector("img")?.getAttribute("src")).toBe("/api/media/saved-photo");
  });
});
