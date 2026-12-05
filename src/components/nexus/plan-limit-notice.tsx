import Link from "next/link";
import { isPlanLimitError, NexusApiError } from "./api-client";

export type ErrorRecovery = { message: string; planLimit: boolean };

export function recoveryFromError(error: unknown, fallback: string, preserveApiMessage = false): ErrorRecovery {
  if (isPlanLimitError(error)) return { message: error.message, planLimit: true };
  return { message: preserveApiMessage && error instanceof NexusApiError ? error.message : fallback, planLimit: false };
}

export function PlanLimitNotice({ recovery }: { recovery: ErrorRecovery }) {
  return <div className="form-notice error plan-limit-notice" role="alert">
    <span>{recovery.message}</span>
    {recovery.planLimit ? <Link href="/billing#compare-plans-title">Compare plans</Link> : null}
  </div>;
}
