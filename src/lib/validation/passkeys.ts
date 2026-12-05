import { z } from "zod";
import { accountPasswordSchema } from "./account-security";

const encoded = (maximum: number) => z.string().min(1).max(maximum).regex(/^[A-Za-z0-9_-]+$/u);
const credentialBase = z.object({
  id: encoded(2048),
  rawId: encoded(2048),
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  clientExtensionResults: z.record(z.unknown()),
});

export const passkeyOptionsSchema = z.object({}).strict();
export const passkeyRegistrationOptionsSchema = accountPasswordSchema;
export const passkeyRegistrationSchema = z.object({
  name: z.string().trim().min(1).max(64).refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), "Use a plain-text device name"),
  response: credentialBase.extend({
    response: z.object({
      clientDataJSON: encoded(16384),
      attestationObject: encoded(131072),
      transports: z.array(z.enum(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"])).max(7).optional(),
      publicKeyAlgorithm: z.number().int().optional(),
      publicKey: encoded(16384).optional(),
      authenticatorData: encoded(16384).optional(),
    }).strict(),
  }).strict().refine((value) => value.id === value.rawId, "Credential identifiers must match"),
}).strict();
export const passkeyAuthenticationSchema = z.object({
  response: credentialBase.extend({
    response: z.object({
      clientDataJSON: encoded(16384),
      authenticatorData: encoded(16384),
      signature: encoded(16384),
      userHandle: encoded(128),
    }).strict(),
  }).strict().refine((value) => value.id === value.rawId, "Credential identifiers must match"),
}).strict();

export type PasskeyRegistrationInput = z.infer<typeof passkeyRegistrationSchema>;
export type PasskeyAuthenticationInput = z.infer<typeof passkeyAuthenticationSchema>;
