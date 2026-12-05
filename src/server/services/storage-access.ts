export type ProfileUploadVisibility = "PRIVATE" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PUBLIC";

type ProfileUploadAccess = {
  viewerId?: string;
  ownerId: string;
  ownerAccessible: boolean;
  visibility: ProfileUploadVisibility;
  connected: boolean;
};

/** Pure authorization policy used before any stored profile object is read. */
export function canReadProfileUpload(access: ProfileUploadAccess): boolean {
  if (access.viewerId === access.ownerId) return true;
  if (!access.ownerAccessible) return false;
  if (access.visibility === "PUBLIC") return true;
  return Boolean(access.viewerId) && access.visibility === "CONNECTIONS_ONLY" && access.connected;
}
