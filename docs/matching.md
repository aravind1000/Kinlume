# Kinlume matching v2

Kinlume recommends relevant, consent-based introductions. The current engine is deterministic and explainable; it is not a trained model or a prediction of relationship success.

## Ranking pipeline

1. Apply eligibility before retrieval limits: active, verified, onboarded, visible discovery, compatible messaging/privacy, no blocks or unresolved pairwise safety reports in either direction.
2. Retrieve separate goal, needed capability, reciprocal need, and interest pools, plus a small daily-rotating exploration pool. Existing eligible saved/seen records join the pool. This replaces the arbitrary first 200 accounts.
3. Normalize Unicode and reviewed aliases. Match token boundaries, not substrings. Java is not JavaScript; C, C++ and C# remain distinct. Repeated labels cannot inflate evidence. Explicitly negated capabilities are not positive evidence.
4. Score current consented signals. Missing information contributes zero. A goal, useful capability, reciprocal need or sufficiently shared interest must anchor a recommendation; logistics alone cannot qualify it.
5. Apply bounded personal feedback weights, then a small topic-diversity adjustment. Deduplicate by candidate and retain the ranked slate order. Saved profiles are retained subject to current safety/privacy.
6. Re-read current privacy and graph state inside the output transaction, rebuild explanations, and atomically meter first exposure. No automatic connection request or message is sent.

## Compatibility index

| Factor | Base weight |
| --- | ---: |
| Goal compatibility | 22% |
| Complementary skills/offers against needs | 20% |
| Reciprocity | 15% |
| Relationship intent | 12% |
| Shared interests | 10% |
| Availability | 8% |
| Communication preferences | 8% |
| Location/remote compatibility | 3% |
| Relevant topic novelty | 2% |

The weighted total is rounded to an index from 0 to 100, not a probability. The current service threshold is 20 plus the core-evidence gate. A focused candidate sharing one exact goal can qualify even if the viewer has other goals. Mutual usefulness uses a harmonic balance, so strong one-way help is not mistaken for reciprocity.

Evidence coverage (the API's `confidence`) is the fraction of weighted factors with available information; it is not statistical certainty. Explanations omit unsupported factors. Topic novelty comes from actual skills/interests, not a hash of user IDs. Diversity can change ranking by at most 3 points by default (hard cap 5), never the displayed compatibility index.

Availability is a conservative comparison of declared text, with obvious unavailable/disjoint-day/time-period checks. It is not a calendar, timezone-overlap calculation, or confirmed availability. Neither age nor protected demographic attributes are ranking features.

## Privacy and freshness

Only PUBLIC and MATCHING_ONLY active graph rows are used for matching. PRIVATE and CONNECTIONS_ONLY graph rows are excluded. Location and availability respect field-level privacy; location also respects the stricter location preference.

Only PUBLIC labels and identity fields appear in candidate responses. Historical free text and arbitrary stored breakdown JSON are never copied into live match explanations: they may contain values whose visibility changed. Explanations and numeric contributions are reconstructed from current permitted evidence.

Current profiles and feedback are reconsidered on each recommendation request. Automatic records refresh in place, preserving IDs, saved state and metering history. Curated/historical database records are not overwritten. Cross-date records are deduplicated by person; a saved or previously seen record is preferred. Terminal states cannot be revived by viewing or saving. A passed candidate stays excluded; a declined connection request has a 30-day recommendation cooldown.

## Feedback

Use the connection's usefulness rating after a real conversation. Only the requesting viewer's authoritative ConnectionFeedback row is used, paired with that viewer's historical accepted-match factor breakdown. Other people's ratings, arbitrary analytics events, clicks and dwell time do not train personal weights.

At least three non-neutral usable observations are required. A neutral prior dampens small samples; each normalized weight remains within 15% of its base weight. Feedback never overrides eligibility. Current rating rows can be revised; changed ratings also append an observation, and duplicate submissions do not inflate relationship counters.

## Requests and consent

Exact same-direction retries reuse the pending request. Crossed requests direct the recipient to accept or decline, rather than auto-accepting. Acceptance, connection creation and conversation creation are transactional. A request is not marked as a mutually accepted match until the recipient consents.

Repeated acceptance/decline is safe. Reconnection requires new consent, archives the old conversation, and starts a fresh one. An introduction is only a draft until explicitly sent. Concurrent sends cannot duplicate it; recipient mute preferences are respected. Optional AI/realtime outages do not undo a committed connection.

Match detail distinguishes available, incoming-request, outgoing-request and connected states and links to /connections for the appropriate action.

## Human Compiler

Role planning uses the configured AI provider, or an explicitly rule-based goal-aware fallback. Candidates are real authorized profiles. Required skill retrieval has separate lanes and a fair final cap to keep rare roles from being crowded out by common skills.

Global assignment evaluates the team jointly, with one role per person. It first maximizes grounded role coverage, then skill coverage, then general compatibility. A required skill needs at least 0.8 token evidence; a role needs at least 50% of its declared requirements covered. Unsupported roles stay open; partial matches display missing skills. Declared skills are not verified qualifications.

Role skill coverage and connection compatibility are separate metrics. Overall saved-team coverage includes open roles. A 30-minute owner-bound proposal preserves the exact person/role mapping. Saving validates current public skills and safety again, does not charge the compiler twice, and is idempotent. Invitations remain a separate explicit action.

## Validation

Use two separate browser profiles/accounts:

1. In /profile/edit, add specific goals, skills, needs and offers. Save and open /matches; inspect the index, available-factor count, explanation and missing evidence.
2. Send a contextual request. Reload its match page: it should show the sent-request state. Sign in as the recipient, open Connections, and accept. Both sides should see one connection and one conversation.
3. Rate a completed conversation in Connections. Three usable ratings begin gently personalizing future priorities; one rating cannot dramatically change ranking.
4. Mark a goal MATCHING_ONLY: it may support matching but its label must not appear to another user. Mark it PRIVATE: it must not contribute. Block a member: recommendations and contact must disappear.
5. Describe a concrete objective in /compiler. Check matched/missing skills and open roles. Save once: the same proposal is retained without a second compiler charge or automatic invitations.

Automated commands in this workspace (guarded disposable loopback nexus_test only):

```powershell
node scripts/test-environment.mjs test
node scripts/test-environment.mjs build
node scripts/test-environment.mjs journeys
```

Stop the local development server before the build on Windows to avoid locking Prisma's native engine. Browser journeys require the guarded runner's mutation flag and disposable fixtures. Never seed or reset the real application database to run tests.

## Boundaries before scaling

Retrieval is bounded, not an exhaustive search of every possible user or team. Lexical aliases are deliberately limited; embeddings and learned ranking are not configured. Tests establish correctness on fixtures, not better real-world outcomes than another network. Before increasing traffic, measure database query latency/pool recall on representative data, successful mutual conversations, usefulness feedback, repeat exposure and safety failures. Roll out weight changes against those outcomes, not impressions alone.
