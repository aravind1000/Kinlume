import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NexusMark } from "@/components/nexus/brand";
import { OnboardingFlow, type OnboardingData } from "@/components/nexus/onboarding-flow";
import { getServerSession } from "@/lib/auth/session";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { getOwnProfile } from "@/server/services/profile-service";
import styles from "@/components/nexus/onboarding-flow.module.css";

export const metadata: Metadata = { title: "Build your Kinlume" };

export default async function OnboardingPage() {
  const session = await getServerSession();
  const requiredPath = getRequiredMemberPath(session);
  if (!session || requiredPath !== "/onboarding") redirect(requiredPath ?? "/home");
  const { profile, preference, profilePrivacy, goals, skills, interests, needs, offers } = await getOwnProfile(session.userId);
  const relationshipLabels: Record<string, string> = { FRIENDSHIP: "Friendship", MENTORSHIP: "Mentorship", ENTREPRENEURSHIP: "Entrepreneurship", JOB: "Jobs", COLLABORATION: "Collaboration", LEARNING: "Learning", LOCAL_ACTIVITY: "Local activities", TRAVEL: "Travel", NETWORKING: "Networking" };
  const communicationLabels: Record<string, string> = { TEXT: "Text", AUDIO: "Audio", VIDEO: "Video", ONLINE: "Online", IN_PERSON: "In person" };
  const privacySignals = [
    ...profilePrivacy.map((field) => field.visibility),
    ...[...goals, ...skills, ...interests, ...needs, ...offers].map((item) => item.visibility),
    ...(preference?.defaultProfileVisibility === "PRIVATE" ? ["PRIVATE" as const] : []),
  ];
  const privacy = (["PRIVATE", "MATCHING_ONLY", "CONNECTIONS_ONLY", "PUBLIC"] as const).find((visibility) => privacySignals.includes(visibility)) ?? "MATCHING_ONLY";
  const initial: Partial<OnboardingData> = {
    firstName: profile?.firstName ?? "",
    lastName: profile?.lastName ?? "",
    ageRange: profile?.ageRange ?? "",
    location: profile?.city ?? "",
    timezone: profile?.timezone ?? "",
    languages: profile?.languages.join(", ") ?? "",
    currentGoals: profile?.currentFocus ?? goals.map(({ goal }) => goal.name).join(", "),
    projects: profile?.currentBuilding ?? "",
    ambitions: profile?.currentExploring ?? "",
    experience: profile?.bio ?? "",
    skills: skills.map(({ skill }) => skill.name).join(", "),
    interests: interests.map(({ interest }) => interest.name).join(", "),
    needs: needs.map(({ need }) => need.name).join(", "),
    offers: offers.map(({ offer }) => offer.name).join(", "),
    privacy,
    anonymousIntroductions: false,
    ...(preference ? {
      ...(preference.relationshipTypes.length ? { relationshipTypes: preference.relationshipTypes.flatMap((type) => relationshipLabels[type] ? [relationshipLabels[type]!] : []) } : {}),
      ...(preference.communicationModes.length ? { communication: preference.communicationModes.flatMap((mode) => communicationLabels[mode] ? [communicationLabels[mode]!] : []) } : {}),
    } : {}),
  };
  return <div className={styles.shell}><header className={styles.header}><NexusMark href="/" /><span>Make your next connection meaningful.</span></header><OnboardingFlow initial={initial} /></div>;
}
