import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type { PasskeyAuthenticationInput, PasskeyRegistrationInput } from "@/lib/validation/passkeys";

export function createPasskeyFixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const credentialId = randomBytes(32);
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")],
  ]));
  const id = credentialId.toString("base64url");
  const authData = (rpID: string, flags: number, counter: number) => {
    const count = Buffer.alloc(4); count.writeUInt32BE(counter);
    return Buffer.concat([createHash("sha256").update(rpID).digest(), Buffer.from([flags]), count]);
  };
  return {
    id,
    registration(challenge: string, options: { origin?: string; rpID?: string; verified?: boolean } = {}): PasskeyRegistrationInput {
      const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin: options.origin ?? "http://localhost:3000", crossOrigin: false }));
      const length = Buffer.alloc(2); length.writeUInt16BE(credentialId.length);
      const data = Buffer.concat([authData(options.rpID ?? "localhost", options.verified === false ? 0x41 : 0x45, 0), Buffer.alloc(16), length, credentialId, cose]);
      const attestation = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, string>>([
        ["fmt", "none"], ["authData", data], ["attStmt", new Map()],
      ]));
      return { name: "Synthetic test key", response: { id, rawId: id, type: "public-key", clientExtensionResults: { credProps: { rk: true } }, response: { clientDataJSON: clientData.toString("base64url"), attestationObject: Buffer.from(attestation).toString("base64url"), transports: ["internal"] } } };
    },
    authentication(challenge: string, userHandle: string, options: { origin?: string; rpID?: string; verified?: boolean; counter?: number; backedUp?: boolean } = {}): PasskeyAuthenticationInput {
      const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: options.origin ?? "http://localhost:3000", crossOrigin: false }));
      const flags = (options.verified === false ? 0x01 : 0x05) | (options.backedUp ? 0x18 : 0);
      const data = authData(options.rpID ?? "localhost", flags, options.counter ?? 1);
      const signature = sign("sha256", Buffer.concat([data, createHash("sha256").update(clientData).digest()]), privateKey);
      return { response: { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: clientData.toString("base64url"), authenticatorData: data.toString("base64url"), signature: signature.toString("base64url"), userHandle } } };
    },
  };
}
