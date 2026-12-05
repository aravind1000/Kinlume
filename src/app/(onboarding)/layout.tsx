import { redirect } from "next/navigation";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { getServerSession } from "@/lib/auth/session";

export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  const requiredPath = getRequiredMemberPath(session);
  if (requiredPath !== "/onboarding") redirect(requiredPath ?? "/home");
  return children;
}
