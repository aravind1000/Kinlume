export type FieldVisibility = "PRIVATE" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PUBLIC";

export type ViewerContext =
  | { kind: "OWNER" }
  | { kind: "PUBLIC" }
  | { kind: "CONNECTION" }
  | { kind: "SYSTEM"; purpose: "MATCHING" | "MODERATION" | "DELIVERY" };

export interface DiscoverySubject {
  userId: string;
  accountStatus: "ACTIVE" | "SUSPENDED" | "BANNED" | "DELETED";
  discoverable: boolean;
  discoveryMode: "VISIBLE" | "HIDDEN" | "OPTED_OUT";
  unsafeForRecommendations: boolean;
}

export interface DiscoveryViewer {
  userId: string;
  blockedUserIds: ReadonlySet<string>;
  blockedByUserIds: ReadonlySet<string>;
}

export interface ApproximateLocation {
  city?: string;
  neighborhood?: string;
  radiusBucket?: string;
  country?: string;
  latitude?: number;
  longitude?: number;
}

export interface PublicLocation {
  city?: string;
  country?: string;
  area?: string;
}

export function canViewField(
  visibility: FieldVisibility,
  viewer: ViewerContext,
): boolean {
  if (viewer.kind === "OWNER") return true;
  if (visibility === "PRIVATE") return false;
  if (viewer.kind === "SYSTEM") {
    if (viewer.purpose === "MODERATION") return true;
    return viewer.purpose === "MATCHING" && visibility === "MATCHING_ONLY";
  }
  if (visibility === "MATCHING_ONLY") return false;
  if (visibility === "CONNECTIONS_ONLY") return viewer.kind === "CONNECTION";
  return true;
}

export function filterVisibleFields<T extends Record<string, unknown>>(
  source: T,
  visibilityByField: Partial<Record<keyof T, FieldVisibility>>,
  viewer: ViewerContext,
  defaultVisibility: FieldVisibility = "PRIVATE",
): Partial<T> {
  const visible: Partial<T> = {};

  for (const key of Object.keys(source) as Array<keyof T>) {
    if (canViewField(visibilityByField[key] ?? defaultVisibility, viewer)) {
      visible[key] = source[key];
    }
  }

  return visible;
}

export function canAppearInDiscovery(
  viewer: DiscoveryViewer,
  subject: DiscoverySubject,
): boolean {
  return (
    viewer.userId !== subject.userId &&
    subject.accountStatus === "ACTIVE" &&
    subject.discoverable &&
    subject.discoveryMode === "VISIBLE" &&
    !subject.unsafeForRecommendations &&
    !viewer.blockedUserIds.has(subject.userId) &&
    !viewer.blockedByUserIds.has(subject.userId)
  );
}

/** Never returns coordinates, street data, or an exact radius. */
export function toApproximateLocation(
  location: ApproximateLocation,
  viewer: ViewerContext,
): PublicLocation {
  const result: PublicLocation = {};
  if (location.country) result.country = location.country;

  if (viewer.kind === "OWNER") {
    if (location.city) result.city = location.city;
    if (location.neighborhood) result.area = location.neighborhood;
    return result;
  }

  if (location.city) result.city = location.city;
  if (location.radiusBucket) result.area = location.radiusBucket;
  return result;
}
