import { AppShell } from "@/components/nexus/app-shell";
import { redirect } from "next/navigation";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { getServerSession } from "@/lib/auth/session";

export default async function ProductLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  const requiredPath = getRequiredMemberPath(session);
  if (requiredPath) redirect(requiredPath);
  return <AppShell>{children}</AppShell>;
}
