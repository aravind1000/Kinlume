import type { Metadata } from "next";
import { ProfileEditor } from "@/components/nexus/profile-editor";
export const metadata: Metadata = { title: "Edit profile" };
export default function EditProfilePage() { return <ProfileEditor />; }
