import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/nexus/auth-forms";

export const metadata: Metadata = { title: "Reset your password" };

export default function ForgotPasswordPage() {
  return <div className="auth-card auth-card-compact"><div className="auth-heading"><span>Account recovery</span><h1>Reset your password.</h1><p>Enter the email you use for Kinlume. We&apos;ll send a time-limited reset link.</p></div><ForgotPasswordForm /></div>;
}
