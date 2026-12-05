import { z } from "zod";
import type { ProfilePatch } from "@/lib/validation/profile";

export const settingVisibility = z.enum(["PRIVATE", "MATCHING_ONLY", "CONNECTIONS_ONLY", "PUBLIC"]);
const preferencesSchema = z.object({
  anonymousIntroductions: z.boolean(),
  readReceipts: z.boolean().default(true),
  messagingPermission: z.enum(["REQUESTS", "CONNECTIONS", "NOBODY"]),
  presenceVisibility: z.enum(["NOBODY", "CONNECTIONS", "EVERYONE"]),
  defaultProfileVisibility: settingVisibility,
  defaultGoalVisibility: settingVisibility,
  defaultNeedVisibility: settingVisibility,
  defaultOfferVisibility: settingVisibility,
  locationVisibility: settingVisibility,
});
const settingsSchema = z.object({ user: z.object({
  id: z.string().min(1), email: z.string().email(), role: z.enum(["USER", "MODERATOR", "ADMIN"]),
  planCode: z.enum(["FREE", "PRO", "ELITE", "BUSINESS"]),
  emailVerifiedAt: z.string().datetime().nullable(),
  discoverable: z.boolean(), discoveryMode: z.enum(["VISIBLE", "HIDDEN", "OPTED_OUT"]),
  profile: z.object({ firstName: z.string(), lastName: z.string(), avatarUrl: z.string().nullable(), timezone: z.string().nullable() }),
  preference: preferencesSchema,
  profilePrivacy: z.array(z.object({ field: z.string(), visibility: settingVisibility }))
    .refine((rows) => new Set(rows.map((row) => row.field)).size === rows.length),
}) });
export type SettingsUser = z.infer<typeof settingsSchema>["user"];
export type SettingsVisibility = z.infer<typeof settingVisibility>;
export type SettingsDraft = {
  discoverable: boolean;
  discoveryMode: SettingsUser["discoveryMode"];
  preferences: Omit<SettingsUser["preference"], "locationVisibility">;
  locationOverride: SettingsVisibility | null;
};
export function parseSettings(payload: unknown): SettingsUser | null {
  const result = settingsSchema.safeParse(payload);
  return result.success ? result.data.user : null;
}
export function settingsDraft(user: SettingsUser): SettingsDraft {
  const { locationVisibility: _locationVisibility, ...preferences } = user.preference;
  void _locationVisibility;
  return { discoverable: user.discoverable, discoveryMode: user.discoveryMode, preferences, locationOverride: null };
}
export function effectiveLocation(user: SettingsUser, draft: SettingsDraft): SettingsVisibility {
  if (draft.locationOverride) return draft.locationOverride;
  const fieldRule = user.profilePrivacy.find((rule) => rule.field === "location")?.visibility ?? draft.preferences.defaultProfileVisibility;
  const order = settingVisibility.options;
  return order[Math.min(order.indexOf(fieldRule), order.indexOf(user.preference.locationVisibility))]!;
}
/** Keep unrelated values and stricter field overrides intact, including legacy hidden mode. */
export function settingsPatch(user: SettingsUser, draft: SettingsDraft): ProfilePatch {
  const patch: ProfilePatch = {};
  if (draft.discoverable !== user.discoverable) patch.discoverable = draft.discoverable;
  if (draft.discoveryMode !== user.discoveryMode) patch.discoveryMode = draft.discoveryMode;
  const preferences: NonNullable<ProfilePatch["preferences"]> = {};
  for (const key of Object.keys(draft.preferences) as (keyof SettingsDraft["preferences"])[]) {
    if (draft.preferences[key] !== user.preference[key]) Object.assign(preferences, { [key]: draft.preferences[key] });
  }
  if (draft.locationOverride && (draft.locationOverride !== user.preference.locationVisibility
    || draft.locationOverride !== user.profilePrivacy.find((rule) => rule.field === "location")?.visibility)) {
    preferences.locationVisibility = draft.locationOverride;
    patch.fieldPrivacy = { location: draft.locationOverride };
  }
  if (Object.keys(preferences).length) patch.preferences = preferences;
  return patch;
}

export function settingsPatchConfirmed(user: SettingsUser, patch: ProfilePatch): boolean {
  if (patch.discoverable !== undefined && patch.discoverable !== user.discoverable) return false;
  if (patch.discoveryMode !== undefined && patch.discoveryMode !== user.discoveryMode) return false;
  for (const [key, value] of Object.entries(patch.preferences ?? {})) {
    if (user.preference[key as keyof SettingsUser["preference"]] !== value) return false;
  }
  for (const [field, visibility] of Object.entries(patch.fieldPrivacy ?? {})) {
    if (user.profilePrivacy.find((rule) => rule.field === field)?.visibility !== visibility) return false;
  }
  return true;
}
