export const LAUNCH_INVITATION_COOKIE = "nexion_launch_invitation";
export const LAUNCH_INVITATION_MARKER_COOKIE = "nexion_launch_invitation_present";
export const LAUNCH_INVITATION_COOKIE_MAX_AGE_SECONDS = 10 * 60;

const launchInvitationPattern = /^[A-Za-z0-9_-]{43,128}$/;

export function isLaunchInvitationCode(value: string | undefined): value is string {
  return typeof value === "string" && launchInvitationPattern.test(value);
}
