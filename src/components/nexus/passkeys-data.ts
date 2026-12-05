import { z } from "zod";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { NexusApiError } from "./api-client";

export const passkeySchema = z.object({ id: z.string().min(1).max(191), name: z.string().min(1).max(64), createdAt: z.string().datetime(), lastUsedAt: z.string().datetime().nullable(), deviceType: z.enum(["singleDevice", "multiDevice"]), backedUp: z.boolean() });
export const passkeysSchema = z.object({ passkeys: z.array(passkeySchema).max(100) });
export type SavedPasskey = z.infer<typeof passkeySchema>;
const challenge = z.string().min(16).max(1024).regex(/^[A-Za-z0-9_-]+$/);
const descriptor = z.object({ id: challenge, type: z.literal("public-key"), transports: z.array(z.enum(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"])).optional() });
const requestSchema = z.object({ challenge, rpId: z.string().min(1), timeout: z.number().positive().max(600_000).optional(), userVerification: z.literal("required"), allowCredentials: z.array(descriptor).max(100).optional() }).passthrough();
const registrationSchema = z.object({ challenge, rp: z.object({ id: z.string().min(1), name: z.string().min(1) }), user: z.object({ id: challenge, name: z.string().min(1), displayName: z.string() }), pubKeyCredParams: z.array(z.object({ type: z.literal("public-key"), alg: z.number().int() })).min(1), timeout: z.number().positive().max(600_000).optional(), excludeCredentials: z.array(descriptor).max(100).optional(), authenticatorSelection: z.object({ userVerification: z.literal("required"), residentKey: z.literal("required") }).passthrough() }).passthrough();
function belongsToHost(rpId: string): boolean { return typeof window !== "undefined" && (window.location.hostname === rpId || window.location.hostname.endsWith(`.${rpId}`)); }
export function authenticationOptions(value: unknown): PublicKeyCredentialRequestOptionsJSON {
  const result = z.object({ options: requestSchema }).safeParse(value);
  if (!result.success || !belongsToHost(result.data.options.rpId)) throw new Error("Kinlume could not prepare a secure passkey sign-in. Refresh and try again.");
  return result.data.options as PublicKeyCredentialRequestOptionsJSON;
}
export function registrationOptions(value: unknown): PublicKeyCredentialCreationOptionsJSON {
  const result = z.object({ options: registrationSchema }).safeParse(value);
  if (!result.success || !belongsToHost(result.data.options.rp.id)) throw new Error("Kinlume could not prepare secure passkey registration. Refresh and try again.");
  return result.data.options as PublicKeyCredentialCreationOptionsJSON;
}
export function passkeyError(error: unknown): string {
  if (error instanceof NexusApiError) return error.message;
  const name = typeof error === "object" && error !== null && "name" in error && typeof error.name === "string" ? error.name : "";
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  if (["NotAllowedError", "AbortError"].includes(name) || code === "ERROR_CEREMONY_ABORTED") return "Passkey verification was cancelled or timed out. Try again, or use your password.";
  if (name === "InvalidStateError" || code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "This passkey is already registered. Try another authenticator or use your existing passkey.";
  if (["SecurityError", "NotSupportedError"].includes(name) || ["ERROR_INVALID_DOMAIN", "ERROR_INVALID_RP_ID"].includes(String(code))) return "Passkeys require a supported browser on HTTPS or localhost. You can still use your password.";
  return error instanceof Error && error.message.startsWith("Kinlume could not") ? error.message : "Passkey verification could not be completed. Try again, or use your password.";
}
