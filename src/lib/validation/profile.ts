import { z } from "zod";
import { sanitizePlainText } from "@/lib/security/sanitize";

export const visibilitySchema = z.enum(["PRIVATE", "MATCHING_ONLY", "CONNECTIONS_ONLY", "PUBLIC"]);
const relationshipTypeSchema = z.enum(["FRIENDSHIP", "MENTORSHIP", "ENTREPRENEURSHIP", "JOB", "COLLABORATION", "LEARNING", "LOCAL_ACTIVITY", "TRAVEL", "NETWORKING"]);
const communicationModeSchema = z.enum(["TEXT", "AUDIO", "VIDEO", "ONLINE", "IN_PERSON"]);
const requiredPlainText = (max: number) => z.string().trim().min(1).max(max)
  .transform((name) => sanitizePlainText(name, max)).pipe(z.string().min(1, "A name is required after formatting is removed"));
const editableGraphItem = z.object({
  name: requiredPlainText(120),
  description: z.string().trim().max(500).optional(),
  visibility: visibilitySchema,
  proficiency: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"]).optional(),
  status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "ARCHIVED"]).optional(),
}).strict();
const graphList = (max: number) => z.array(editableGraphItem).max(max).refine(
  (items) => new Set(items.map((item) => item.name.normalize("NFKC").toLocaleLowerCase("en-US"))).size === items.length,
  "Each entry must have a different name",
);
export const identityGraphPatchSchema = z.object({
  goals: graphList(20).optional(), skills: graphList(30).optional(),
  interests: graphList(30).optional(), needs: graphList(20).optional(), offers: graphList(20).optional(),
}).strict();
export const profileFieldPrivacySchema = z.object({
  name: visibilitySchema.optional(),
  headline: visibilitySchema.optional(),
  bio: visibilitySchema.optional(),
  avatarUrl: visibilitySchema.optional(),
  ageRange: visibilitySchema.optional(),
  location: visibilitySchema.optional(),
  languages: visibilitySchema.optional(),
  currentFocus: visibilitySchema.optional(),
  currentBuilding: visibilitySchema.optional(),
  currentLearning: visibilitySchema.optional(),
  currentExploring: visibilitySchema.optional(),
}).strict();

export const profilePatchSchema = z.object({
  firstName: requiredPlainText(60).optional(),
  lastName: requiredPlainText(60).optional(),
  ageRange: z.enum(["AGE_18_24", "AGE_25_34", "AGE_35_44", "AGE_45_54", "AGE_55_64", "AGE_65_PLUS"]).nullable().optional(),
  headline: z.string().trim().max(160).nullable().optional(),
  bio: z.string().trim().max(2_000).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  region: z.string().trim().max(100).nullable().optional(),
  country: z.string().trim().max(100).nullable().optional(),
  countryCode: z.string().trim().length(2).toUpperCase().nullable().optional(),
  radiusBucket: z.string().trim().max(40).nullable().optional(),
  timezone: z.string().trim().max(80).nullable().optional(),
  languages: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  currentFocus: z.string().trim().max(500).nullable().optional(),
  currentBuilding: z.string().trim().max(500).nullable().optional(),
  currentLearning: z.string().trim().max(500).nullable().optional(),
  currentExploring: z.string().trim().max(500).nullable().optional(),
  availability: z.string().trim().max(200).nullable().optional(),
  discoverable: z.boolean().optional(),
  discoveryMode: z.enum(["VISIBLE", "HIDDEN", "OPTED_OUT"]).optional(),
  preferences: z.object({
    relationshipTypes: z.array(relationshipTypeSchema).max(9).optional(),
    communicationModes: z.array(communicationModeSchema).max(5).optional(),
    remoteOkay: z.boolean().optional(),
    inPersonOkay: z.boolean().optional(),
    messagingPermission: z.enum(["NOBODY", "CONNECTIONS", "REQUESTS"]).optional(),
    presenceVisibility: z.enum(["NOBODY", "CONNECTIONS", "EVERYONE"]).optional(),
    readReceipts: z.boolean().optional(),
    anonymousIntroductions: z.boolean().optional(),
    locationVisibility: visibilitySchema.optional(),
    defaultProfileVisibility: visibilitySchema.optional(),
    defaultGoalVisibility: visibilitySchema.optional(),
    defaultNeedVisibility: visibilitySchema.optional(),
    defaultOfferVisibility: visibilitySchema.optional(),
  }).optional(),
  fieldPrivacy: profileFieldPrivacySchema.optional(),
  identityGraph: identityGraphPatchSchema.optional(),
}).strict();

const graphItem = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  visibility: visibilitySchema.default("MATCHING_ONLY"),
});

export const onboardingSchema = z.object({
  freeForm: z.string().trim().max(10_000).optional(),
  profile: profilePatchSchema.omit({ preferences: true, fieldPrivacy: true, discoverable: true, discoveryMode: true, identityGraph: true }).optional(),
  goals: z.array(graphItem).max(20).default([]),
  skills: z.array(graphItem.extend({ proficiency: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"]).default("INTERMEDIATE") })).max(30).default([]),
  interests: z.array(graphItem).max(30).default([]),
  needs: z.array(graphItem).max(20).default([]),
  offers: z.array(graphItem).max(20).default([]),
  intents: z.array(z.object({ name: z.string().trim().min(1).max(100), relationshipType: relationshipTypeSchema, visibility: visibilitySchema.default("MATCHING_ONLY") })).max(12).default([]),
  preferences: profilePatchSchema.shape.preferences,
  fieldPrivacy: profileFieldPrivacySchema.optional(),
}).strict();

export type ProfilePatch = z.infer<typeof profilePatchSchema>;
export type OnboardingInput = z.infer<typeof onboardingSchema>;
