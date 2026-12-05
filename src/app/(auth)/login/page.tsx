import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "@/components/nexus/auth-forms";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage() {
  return <div className="auth-card"><div className="auth-heading"><span>Welcome back</span><h1>Continue your Kinlume.</h1><p>Meaningful people and opportunities are waiting—people and purpose first.</p></div><Suspense fallback={<div className="auth-form-placeholder" />}><LoginForm /></Suspense></div>;
}
