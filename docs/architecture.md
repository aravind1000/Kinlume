# Kinlume architecture

Kinlume is a modular monolith built with Next.js App Router, React, strict TypeScript, PostgreSQL, and Prisma. The modular-monolith boundary is intentional for the MVP: it keeps transactions, authorization, deployment, and product iteration simple while domain services and provider contracts remain extractable.

## Request path

1. A route handler parses untrusted input with Zod.
2. Authentication resolves a signed, HTTP-only session.
3. Authorization and field-level privacy are evaluated on the server.
4. A domain service performs the operation through Prisma.
5. Analytics and audit events are written without sensitive payloads.
6. The handler returns the shared `{ data, meta }` or `{ error }` envelope.

UI components never grant permission. Client state is used for interaction and optimistic presentation only; every mutation is re-authorized by the server.

## Modules

- `src/app`: route segments, layouts, loading/error boundaries, and typed API handlers.
- `src/components`: reusable product and design-system components.
- `src/domain`: platform-neutral ranking, privacy, limits, and reputation logic.
- `src/server`: authenticated application services and repositories.
- `src/lib`: database, sessions, rate limiting, validation, errors, and provider factories.
- `src/ai`: providers, versioned prompts, schemas, and grounded AI services.
- `prisma`: relational graph schema, migrations, and deterministic demo seed.

## Provider boundaries

AI, email, object storage, payments, content moderation, and realtime delivery are interfaces selected from environment configuration. Local providers are deterministic and require no paid credentials. Production adapters can be introduced without changing domain code.

## Evolution

The matching strategy is replaceable through a stable input/output contract. PostgreSQL text search is the MVP search implementation; semantic retrieval can add pgvector beside the same search service. Messaging uses a realtime event boundary so a hosted WebSocket/pub-sub adapter can replace the in-process development transport. Domain logic has no browser dependency and can be reused by a future React Native client.
