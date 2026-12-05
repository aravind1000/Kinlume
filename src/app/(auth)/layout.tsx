import { redirect } from "next/navigation";
import { AuthShell } from "@/components/nexus/auth-shell";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { getServerSession } from "@/lib/auth/session";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  if (session) redirect(getRequiredMemberPath(session) ?? "/home");
  return <AuthShell>{children}</AuthShell>;
}
