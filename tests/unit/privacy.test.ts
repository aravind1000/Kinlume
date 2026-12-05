import {
  canAppearInDiscovery,
  canViewField,
  filterVisibleFields,
  toApproximateLocation,
} from "@/domain/privacy";

describe("field-level privacy", () => {
  it.each([
    ["PRIVATE", { kind: "PUBLIC" }, false],
    ["PUBLIC", { kind: "PUBLIC" }, true],
    ["CONNECTIONS_ONLY", { kind: "PUBLIC" }, false],
    ["CONNECTIONS_ONLY", { kind: "CONNECTION" }, true],
    ["MATCHING_ONLY", { kind: "SYSTEM", purpose: "MATCHING" }, true],
    ["MATCHING_ONLY", { kind: "SYSTEM", purpose: "DELIVERY" }, false],
    ["PRIVATE", { kind: "OWNER" }, true],
  ] as const)("evaluates %s for %o", (visibility, viewer, expected) => {
    expect(canViewField(visibility, viewer)).toBe(expected);
  });

  it("returns only fields authorized for a public viewer", () => {
    const source = {
      headline: "Backend engineer",
      privateGoal: "Quietly explore a career move",
      city: "Bengaluru",
    };

    expect(
      filterVisibleFields(
        source,
        { headline: "PUBLIC", privateGoal: "PRIVATE", city: "MATCHING_ONLY" },
        { kind: "PUBLIC" },
      ),
    ).toEqual({ headline: "Backend engineer" });
  });
});

describe("discovery privacy", () => {
  const viewer = {
    userId: "viewer",
    blockedUserIds: new Set<string>(),
    blockedByUserIds: new Set<string>(),
  };
  const subject = {
    userId: "candidate",
    accountStatus: "ACTIVE" as const,
    discoverable: true,
    discoveryMode: "VISIBLE" as const,
    unsafeForRecommendations: false,
  };

  it("permits an active, visible, safe candidate", () => {
    expect(canAppearInDiscovery(viewer, subject)).toBe(true);
  });

  it("enforces blocks in both directions", () => {
    expect(
      canAppearInDiscovery({ ...viewer, blockedUserIds: new Set(["candidate"]) }, subject),
    ).toBe(false);
    expect(
      canAppearInDiscovery({ ...viewer, blockedByUserIds: new Set(["candidate"]) }, subject),
    ).toBe(false);
  });

  it("excludes self, suspended, hidden, opted-out, and unsafe profiles", () => {
    expect(canAppearInDiscovery(viewer, { ...subject, userId: "viewer" })).toBe(false);
    expect(canAppearInDiscovery(viewer, { ...subject, accountStatus: "SUSPENDED" })).toBe(false);
    expect(canAppearInDiscovery(viewer, { ...subject, discoverable: false })).toBe(false);
    expect(canAppearInDiscovery(viewer, { ...subject, discoveryMode: "HIDDEN" })).toBe(false);
    expect(canAppearInDiscovery(viewer, { ...subject, unsafeForRecommendations: true })).toBe(false);
  });
});

describe("location privacy", () => {
  it("never includes exact coordinates in a public location", () => {
    const publicLocation = toApproximateLocation(
      {
        city: "Bengaluru",
        neighborhood: "Indiranagar",
        radiusBucket: "within 10 km",
        country: "India",
        latitude: 12.9784,
        longitude: 77.6408,
      },
      { kind: "PUBLIC" },
    );

    expect(publicLocation).toEqual({
      city: "Bengaluru",
      country: "India",
      area: "within 10 km",
    });
    expect(publicLocation).not.toHaveProperty("latitude");
    expect(publicLocation).not.toHaveProperty("longitude");
  });
});
