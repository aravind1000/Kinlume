import { matchingProfile, publicMatchingCandidate, type MatchingGraphUser } from "@/server/services/matching-graph";

function graph(): MatchingGraphUser {
  // Only fields consumed by these pure projections are populated; no database
  // is opened and no privately stored field is assumed to be public by default.
  return {
    id: "member", goals: [], skills: [], interests: [], needs: [], offers: [], intents: [],
    profile: { availability: "Monday 09:00–11:00", timezone: "Asia/Kolkata", city: "Bengaluru", countryCode: "IN", country: "India" },
    preference: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", relationshipTypes: [], communicationModes: [], remoteOkay: false },
    profilePrivacy: [],
  } as unknown as MatchingGraphUser;
}

describe("matching v3 timezone projection", () => {
  it("uses matching-consented timezone only internally, never in the public candidate DTO", () => {
    const user = graph();
    user.preference!.locationVisibility = "MATCHING_ONLY";
    expect(matchingProfile(user).timezone).toBe("Asia/Kolkata");
    const visible = publicMatchingCandidate(user);
    expect(visible).not.toHaveProperty("timezone");
    expect(visible).not.toHaveProperty("availability");
    expect(visible.location).toBeNull();
  });
  it.each(["location", "availability", "timezone"])("does not use a private %s field to determine simultaneous availability", (field) => {
    const user = graph(); user.profilePrivacy = [{ field, visibility: "PRIVATE" }] as typeof user.profilePrivacy;
    expect(matchingProfile(user).timezone).toBeNull();
  });
  it("does not infer timezone from city when location visibility excludes matching", () => {
    const user = graph(); user.preference!.locationVisibility = "CONNECTIONS_ONLY";
    expect(matchingProfile(user).timezone).toBeNull();
    expect(matchingProfile(user).city).toBeNull();
  });
});
