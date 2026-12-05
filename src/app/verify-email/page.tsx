import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { VerifyEmail } from "@/components/nexus/verify-email";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { getServerSession } from "@/lib/auth/session";
import styles from "@/components/nexus/verify-email.module.css";

export const metadata: Metadata = { title: "Verify your email | Kinlume" };

type VerifyEmailPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function VerifyEmailPage({ searchParams }: VerifyEmailPageProps) {
  const [session, query] = await Promise.all([getServerSession(), searchParams]);
  const hasToken = typeof query.token === "string" && query.token.length > 0;
  if (!session && !hasToken) redirect("/login");
  // A token authorizes verification independently of the current browser's
  // session. Consume it before routing that session through member gates.
  if (session && !hasToken) {
    const requiredPath = getRequiredMemberPath(session);
    if (requiredPath !== "/verify-email") redirect(requiredPath ?? "/home");
  }
  return <Suspense fallback={<main className={styles.page} id="main-content"><div className={styles.shell}><section className={styles.card}><h1>Verify your email.</h1><p role="status">Preparing account verification…</p></section></div></main>}><VerifyEmail key={hasToken ? String(query.token) : "pending"} canResend={Boolean(session && !session.emailVerified && session.legalAcceptanceCurrent)} /></Suspense>;
}
