import { redirect } from "next/navigation";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { getServerSession } from "@/lib/auth/session";

export default async function LegalLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  const requiredPath = getRequiredMemberPath(session);
  if (requiredPath !== "/legal-acceptance") redirect(requiredPath ?? "/home");
  return children;
}
