import { AuthShell } from "@/components/nexus/auth-shell";

export default function RecoveryLayout({ children }: { children: React.ReactNode }) {
  // Reset links are bearer-token flows. An existing browser session must not
  // redirect away from the form; the reset API validates and consumes the token.
  return <AuthShell>{children}</AuthShell>;
}
