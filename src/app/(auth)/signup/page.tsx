import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { SignupForm } from "@/components/nexus/auth-forms";
import { LAUNCH_INVITATION_MARKER_COOKIE } from "@/lib/auth/launch-invitation-cookie";
import styles from "@/components/nexus/auth-forms.module.css";

export const metadata: Metadata = { title: "Create your profile" };

export default async function SignupPage() {
  const cookieStore = await cookies();
  const hasCapturedInvitation = cookieStore.get(LAUNCH_INVITATION_MARKER_COOKIE)?.value === "1";
  return (
    <div className="auth-card">
      <ol className={styles.steps} aria-label="Signup progress">
        <li aria-current="step"><span>1</span> Account</li>
        <li><span>2</span> Verify email</li>
        <li><span>3</span> Your profile</li>
      </ol>
      <div className="auth-heading"><h1>Join Kinlume.</h1><p>Meet people who can move your next chapter forward. Start with a free account.</p></div>
      <Suspense fallback={<div className="auth-form-placeholder" role="status">Checking launch availability…</div>}><SignupForm hasCapturedInvitation={hasCapturedInvitation} /></Suspense>
    </div>
  );
}
