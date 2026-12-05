import type { IneligibilityReason, MatchEligibility } from "./types";

export interface EligibilityDecision {
  eligible: boolean;
  reasons: IneligibilityReason[];
}

export function evaluateMatchEligibility(input: MatchEligibility): EligibilityDecision {
  const reasons: IneligibilityReason[] = [];

  if (input.isSelf) reasons.push("SELF");
  if (!input.accountActive) reasons.push("ACCOUNT_INACTIVE");
  if (!input.discoverable) reasons.push("NOT_DISCOVERABLE");
  if (input.discoveryMode !== "VISIBLE") reasons.push("DISCOVERY_DISABLED");
  if (input.blockedByViewer || input.blockedViewer) reasons.push("BLOCKED");
  if (input.reportedUnsafe) reasons.push("UNSAFE_REPORT");
  if (!input.privacyAllowsMatching) reasons.push("PRIVACY_RESTRICTED");
  if (!input.ageSafetyCompatible) reasons.push("AGE_SAFETY_INCOMPATIBLE");

  return { eligible: reasons.length === 0, reasons };
}
