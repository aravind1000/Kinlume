import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getServerSession } from "@/lib/auth/session";
import { AdminDashboard } from "@/components/nexus/admin-dashboard";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminPage() {
  const session = await getServerSession();
  if (!session || !["ADMIN", "MODERATOR"].includes(session.role)) notFound();
  return <AdminDashboard />;
}

