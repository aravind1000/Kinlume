import { beforeEach, expect, it, vi } from "vitest";
import type { OnboardingData } from "@/components/nexus/onboarding-flow";
import type { SessionIdentity } from "@/lib/auth/session";

const mocks = vi.hoisted(() => ({ session: vi.fn(), profile: vi.fn(), redirect: vi.fn((path: string) => { throw new Error(`Redirect:${path}`); }) }));
vi.mock("@/lib/auth/session", () => ({ getServerSession: mocks.session }));
vi.mock("@/server/services/profile-service", () => ({ getOwnProfile: mocks.profile }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/components/nexus/brand", () => ({ NexusMark: () => null }));
vi.mock("@/components/nexus/onboarding-flow", () => ({ OnboardingFlow: () => null }));
import OnboardingPage from "@/app/(onboarding)/onboarding/page";

const session: SessionIdentity = { sessionId: "session-1", userId: "member-1", role: "USER", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: false };
function storedProfile(overrides: Record<string, unknown> = {}) {
  return { profile: { firstName: "Asha", lastName: "Rao", city: "Bengaluru", languages: ["English"] }, preference: { relationshipTypes: [], communicationModes: [], defaultProfileVisibility: "PUBLIC", anonymousIntroductions: true }, profilePrivacy: [], goals: [], skills: [], interests: [], needs: [], offers: [], ...overrides };
}
async function initialFromPage() {
  const result = await OnboardingPage();
  return result.props.children[1].props.initial as Partial<OnboardingData>;
}
beforeEach(() => { vi.clearAllMocks(); mocks.session.mockResolvedValue(session); mocks.profile.mockResolvedValue(storedProfile()); });

it("uses actual registration data but never widens fresh signup privacy or enables anonymous introductions implicitly", async () => {
  const initial = await initialFromPage();
  expect(initial).toMatchObject({ firstName: "Asha", lastName: "Rao", location: "Bengaluru", languages: "English", privacy: "MATCHING_ONLY", anonymousIntroductions: false });
  expect(initial).not.toHaveProperty("relationshipTypes");
  expect(initial).not.toHaveProperty("communication");
  expect(mocks.profile).toHaveBeenCalledWith("member-1");
});

it("preserves explicit preferences and never widens a previously private profile field", async () => {
  mocks.profile.mockResolvedValue(storedProfile({ preference: { relationshipTypes: ["JOB", "MENTORSHIP"], communicationModes: ["TEXT", "IN_PERSON"], defaultProfileVisibility: "PUBLIC" }, profilePrivacy: [{ field: "location", visibility: "PUBLIC" }, { field: "bio", visibility: "PRIVATE" }] }));
  expect(await initialFromPage()).toMatchObject({ relationshipTypes: ["Jobs", "Mentorship"], communication: ["Text", "In person"], privacy: "PRIVATE" });
});

it("preserves private profile preferences even without field-specific overrides", async () => {
  mocks.profile.mockResolvedValue(storedProfile({ preference: { relationshipTypes: [], communicationModes: [], defaultProfileVisibility: "PRIVATE" } }));
  expect(await initialFromPage()).toMatchObject({ privacy: "PRIVATE" });
});

it("never widens a private graph entry when profile fields have no overrides", async () => {
  mocks.profile.mockResolvedValue(storedProfile({ offers: [{ offer: { name: "A private mentoring offer" }, visibility: "PRIVATE" }] }));
  expect(await initialFromPage()).toMatchObject({ privacy: "PRIVATE", offers: "A private mentoring offer" });
});

it.each([
  [null, "/login"],
  [{ ...session, legalAcceptanceCurrent: false }, "/legal-acceptance"],
  [{ ...session, emailVerified: false }, "/verify-email"],
  [{ ...session, onboardingCompleted: true }, "/home"],
])("checks session access before reading private profile data", async (identity, destination) => {
  mocks.session.mockResolvedValue(identity);
  await expect(OnboardingPage()).rejects.toThrow(`Redirect:${destination}`);
  expect(mocks.profile).not.toHaveBeenCalled();
});
