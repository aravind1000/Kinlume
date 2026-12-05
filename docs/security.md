# Security model

Kinlume treats identity, relationship context, private goals, needs, and messages as sensitive data.

## Implemented controls

- Passwords are salted and hashed with a slow password hash implementation.
- Sessions use signed, HTTP-only, same-site cookies and expire server-side.
- Login, registration, password reset, AI, messaging, reports, and discovery endpoints are rate limited.
- Zod validates external input and Prisma parameterizes database access.
- Authorization is performed inside server handlers/services, never inferred from UI state.
- User content is normalized/sanitized before rendering; React escapes text by default.
- Security headers disable framing, MIME sniffing, and ambient camera/microphone/geolocation access.
- Blocks, account restrictions, discovery opt-out, message permissions, and field visibility are enforced in read and write paths.
- Admin operations require roles and create audit logs.
- Provider secrets stay server-side; `.env*` is ignored.
- Upload architecture constrains size, content type, ownership, and object key generation.

## CSRF

State-changing handlers require same-site session cookies and reject unexpected origins for browser requests. JSON content types and non-idempotent HTTP verbs are used consistently. A deployment spanning multiple registrable domains should add explicit synchronizer tokens.

## Operational checklist

Before production: rotate all secrets, use at least 32 random bytes for `AUTH_SECRET`, terminate TLS at the edge, restrict database and storage networks, configure a durable distributed rate limiter, verify email ownership, configure backups/PITR, enable dependency and container scanning, and test account export/deletion and incident response. Kinlume emits a unique no-store nonce policy for each HTML document, disallows script and style attributes, and keeps production free of `unsafe-inline` and `unsafe-eval`; validate that policy against the exact deployed asset origins and capture `securitypolicyviolation` events during staging journeys.

Set `TRUST_PROXY_MODE=single` only behind one selected edge that overwrites `X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Request-Id` and blocks direct origin traffic. `X-Forwarded-For` and the edge-only `X-Real-IP` are both mandatory and must agree; multiple, missing, or conflicting values fail closed. Next synthesizes forwarding fields for direct Node requests, so only exact health GETs may use the internally consistent synthesized shape without `X-Real-IP` or `X-Request-Id`; direct-origin blocking is still required. Use `none` for a directly reached local process; forwarded values are ignored in that mode.

The deterministic development providers are intentionally non-production: console email does not deliver mail, local storage is not replicated, in-memory rate limits are per process, and mock payments do not charge.
