# AI architecture

AI is an adapter, not a source of truth. Every AI response is grounded in application-service results that already passed authorization.

## Layout

- `src/ai/providers`: Gemini, OpenAI-compatible and deterministic mock providers.
- `src/ai/prompts`: versioned prompt definitions.
- `src/ai/schemas`: Zod schemas for every structured response.
- `src/ai/services`: profile extraction, explanations, introductions, summaries, agent orchestration, and constellation proposals.

Each request records provider, model, prompt name/version, latency, status, an input hash, and whether fallback behavior was used. Raw prompts, private profile data, and secrets are never written to the AI audit record. Structured operations validate JSON before use and fall back to deterministic local behavior on timeout, invalid output, or unavailable credentials.

## Agent tools

The user-facing agent calls bounded services such as `searchUsers`, `findMatches`, `findExperts`, `findOpportunities`, `findCommunities`, `findEvents`, and `generateIntroduction`. Mutating tools require the same confirmation and authorization as the corresponding direct UI flow.

## Safety invariants

- Never fabricate people, opportunities, relationships, activity, or reputation.
- Never reveal fields outside the viewer's authorized projection.
- Never infer or expose sensitive personal traits.
- Never turn hidden moderation data into user-facing text.
- Never perform a mutation because model text merely asked for it.
- Preserve source record IDs so the UI can show transparent evidence.

`AI_PROVIDER=mock` is the default and makes onboarding extraction, explanations, introduction drafts, basic agent search, and team proposals usable offline.

For real setup and explicit synthetic verification, follow [the integration guide](integrations.md#3-connect-gemini). All application requests default to private: external providers receive no task input unless `AI_EXTERNAL_PRIVATE_CONTENT=true` has been deliberately configured after reviewing provider data terms and user authorization. This setting never bypasses field-level or record access controls.

Gemini retries transient failures within one total deadline, respects Retry-After, rejects blocked/partial/oversized output, and validates each response schema. `npm run ai:verify -- --send-test` makes one synthetic operation (up to three bounded transport attempts); only a non-fallback result is reported as verified. This command does not query the application database or grant permission to send real user content.
