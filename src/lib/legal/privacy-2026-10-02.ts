import { immutableLegalDocument } from "./immutable-document";

export const PRIVACY_2026_10_02 = immutableLegalDocument({
  kind: "PRIVACY",
  version: "2026-10-02",
  effectiveAt: "2026-10-02T00:00:00.000Z",
  contentHash: "f14419fe6c39c04a998114b40a7288874161f319e9cfd5565d82ec4d2546904b",
  title: "Kinlume Privacy Policy",
  summary: "This Policy explains what Kinlume processes, why it is used, how visibility choices affect discovery, and which account controls are available.",
  sections: [
    {
      heading: "1. Scope and age",
      paragraphs: [
        "This Policy applies to the Kinlume website, applications, APIs, communications, and related services that link to it. Kinlume is an adult-only service at launch and is not directed to anyone under 18.",
        "The operating entity, privacy contact, jurisdiction-specific disclosures, and representative details must be completed before public launch.",
      ],
    },
    {
      heading: "2. Information you provide",
      paragraphs: [
        "Kinlume processes account and profile information such as your name, email address, authentication credentials, profile photo, coarse location, timezone, languages, experience, availability, communication preferences, and privacy settings.",
        "The identity graph may include goals, skills, interests, needs, offers, intents, projects, journeys, expertise, communities, events, opportunities, applications, introductions, messages, feedback, reports, and information you choose to add during onboarding or later.",
      ],
    },
    {
      heading: "3. Information generated through use",
      paragraphs: [
        "Kinlume records service activity needed to operate and protect the network, including session and security events, feature usage, searches, recommendations shown, connection actions, message delivery state, notification state, plan usage, referral attribution, moderation reports, and audit events.",
        "Technical records may include approximate network information, device and browser information, timestamps, request identifiers, and diagnostic data. Kinlume should collect only what is necessary for security, reliability, analytics, or a feature you use.",
      ],
    },
    {
      heading: "4. How information is used",
      paragraphs: [
        "Kinlume uses authorized information to create and secure accounts, complete onboarding, provide discovery and search, rank compatible people and opportunities, generate explanations and introductions, enable communications, administer plans, send requested notices, prevent abuse, support members, and measure product reliability and meaningful-connection outcomes.",
        "Kinlume does not sell personal information. It does not use private profile fields for advertising, and it must not infer and expose sensitive personal characteristics as part of a recommendation.",
      ],
    },
    {
      heading: "5. Visibility and matching",
      paragraphs: [
        "Field-level choices may be private, matching-only, connections-only, or public. Private fields must not contribute to another member's recommendation. Matching-only fields may affect eligibility or ranking but are not returned as visible evidence to another member.",
        "Kinlume uses coarse city, region, neighborhood, or radius information for discovery. Exact coordinates are not required for core matching and must not be exposed by default. Discovery, presence, messaging, anonymous-introduction, and location controls are available in account settings where supported.",
      ],
    },
    {
      heading: "6. AI processing",
      paragraphs: [
        "AI-assisted features receive only the authorized records needed for the requested task. Structured outputs, prompt versions, provider metadata, timing, and failure information may be recorded to operate and audit those features without retaining unnecessary sensitive prompt content.",
        "Provider abstractions support local or mock processing when external credentials are absent. Before a live provider is enabled, its data-use terms, retention, region, subprocessors, and security controls must be reviewed and disclosed as required.",
      ],
    },
    {
      heading: "7. When information is shared",
      paragraphs: [
        "Information is shared with other members according to your visibility settings and the feature context. Accepted connections, Circle membership, event attendance, applications, public posts, and identity reveal may make additional information visible as described at the point of action.",
        "Kinlume may use vetted infrastructure, storage, email, AI, analytics, moderation, and payment providers acting under service agreements. Information may also be disclosed when required by law, to protect rights or safety, in a business transaction subject to appropriate safeguards, or at your direction.",
      ],
    },
    {
      heading: "8. Retention and deletion",
      paragraphs: [
        "Kinlume retains information for as long as needed to provide the service, meet security and fraud-prevention needs, resolve disputes, enforce agreements, and comply with legal obligations. Account deletion removes or de-identifies data according to the product's deletion flow, subject to lawful retention, other members' rights, payment records, and time-limited backups.",
        "Exact retention periods, backup deletion windows, legal-hold rules, and moderation-evidence treatment require an approved retention schedule before public launch. Account export must not include secret evidence hashes, security keys, or internal moderation signals.",
      ],
    },
    {
      heading: "9. Security",
      paragraphs: [
        "Kinlume uses access controls, encrypted transport, password hashing, secure session handling, input validation, rate limits, audit logging, and provider isolation appropriate to the service. No system can guarantee absolute security.",
        "Protect your credentials and use the in-product controls to report suspected compromise. Security and incident-response ownership, secrets management, monitoring, backup recovery, and infrastructure controls must pass operational review before public launch.",
      ],
    },
    {
      heading: "10. Your choices and rights",
      paragraphs: [
        "You can review or update profile information and privacy settings, opt out of discovery where available, manage notification preferences, block or report members, request an account export, change your password, end sessions, and request account deletion.",
        "Depending on your location, you may have additional rights to access, correct, delete, restrict, object, port, or withdraw consent. Kinlume must publish an authenticated request channel and jurisdiction-specific response process before serving locations where those disclosures are required.",
      ],
    },
    {
      heading: "11. International processing and policy changes",
      paragraphs: [
        "Service providers may process information outside your region. Required transfer mechanisms, data locations, and regional notices must be completed before live international processing is enabled.",
        "Material changes to this Policy use a new version and effective date. Kinlume will provide notice and request renewed acceptance when required rather than silently treating an earlier acceptance as consent to materially different terms.",
      ],
    },
    {
      heading: "12. Legal review status",
      paragraphs: [
        "This version is an engineering launch candidate and has not been approved by legal counsel. It must not be represented as counsel-approved or used to enable public launch until the operating entity, privacy contact, processor list, retention schedule, lawful bases, transfer safeguards, and jurisdiction-specific rights are reviewed and completed by qualified counsel.",
      ],
    },
  ],
} as const);
