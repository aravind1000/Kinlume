import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetPasswordForm } from "@/components/nexus/auth-forms";

export const metadata: Metadata = { title: "Choose a new password" };

export default function ResetPasswordPage() {
  return <div className="auth-card auth-card-compact"><div className="auth-heading"><span>Secure your account</span><h1>Choose a new password.</h1><p>Use at least ten characters with uppercase, lowercase, and a number.</p></div><Suspense fallback={<div className="auth-form-placeholder" />}><ResetPasswordForm /></Suspense></div>;
}
