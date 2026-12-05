import type { Metadata } from "next";
import { ProfileExperience } from "@/components/nexus/account-surfaces";
export const metadata: Metadata = { title: "Profile" };
export default function ProfilePage() { return <ProfileExperience />; }

