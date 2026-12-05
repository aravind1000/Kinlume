import { immutableLegalDocument } from "./immutable-document";

export const TERMS_2026_10_02 = immutableLegalDocument({
  kind: "TERMS",
  version: "2026-10-02",
  effectiveAt: "2026-10-02T00:00:00.000Z",
  contentHash: "ce17396a42fe37a1d6b52e9c815dc2b0d699874407b494767ccb664856bfcf53",
  title: "Kinlume Terms of Use",
  summary: "These Terms explain the rules for using Kinlume to discover people, exchange introductions, communicate, and pursue opportunities.",
  sections: [
    {
      heading: "1. Eligibility and acceptance",
      paragraphs: [
        "Kinlume is an adult-only service at launch. You may use the service only if you are at least 18 years old, have the legal capacity to agree to these Terms, and are not prohibited from using the service under applicable law.",
        "By creating an account or continuing after a versioned notice, you confirm your eligibility and accept the version of these Terms and the Privacy Policy shown to you. If you do not agree, do not use the service.",
      ],
    },
    {
      heading: "2. Your account",
      paragraphs: [
        "Provide accurate information, keep your credentials confidential, and promptly update material account details. You are responsible for activity performed through your account unless you notify Kinlume of unauthorized access.",
        "Do not transfer, sell, rent, or share an individual account. Kinlume may require verification or restrict access when necessary to protect members, investigate abuse, or comply with law.",
      ],
    },
    {
      heading: "3. Recommendations and introductions",
      paragraphs: [
        "Kinlume ranks people, communities, and opportunities using profile information, stated goals, privacy settings, relationship context, and other permitted signals. A recommendation, compatibility score, TrustScore, or AI explanation is contextual information, not an endorsement, guarantee, professional credential, or promise of an outcome.",
        "Connection requests require the recipient's choice. Respect declines, blocks, conversation limits, identity-reveal controls, and communication preferences. Do not use information obtained through Kinlume outside the context and permissions in which it was shared.",
      ],
    },
    {
      heading: "4. Acceptable use",
      paragraphs: [
        "Use Kinlume to form lawful, authentic, and mutually respectful relationships. You must not harm members, undermine the service, or misuse access to another person's information.",
      ],
      bullets: [
        "Do not impersonate another person, misstate qualifications, operate scams, or publish deceptive opportunities.",
        "Do not harass, threaten, exploit, discriminate against, or facilitate harm to another person.",
        "Do not spam, scrape, harvest contact details, evade blocks, or send automated messages without authorization.",
        "Do not upload malware, probe security controls, disrupt the service, reverse engineer protected systems, or bypass plan and access limits.",
        "Do not post unlawful content or content that violates another person's privacy, confidentiality, intellectual property, or other rights.",
      ],
    },
    {
      heading: "5. Your content and permissions",
      paragraphs: [
        "You retain ownership of content you submit. You grant Kinlume a worldwide, non-exclusive, royalty-free license to host, reproduce, process, adapt for formatting and accessibility, transmit, and display that content only as needed to operate, secure, improve, and provide the service according to your settings.",
        "You represent that you have the rights needed to submit the content and grant this license. Deleting content or an account ends this license except where limited retention is required for security, legal compliance, dispute resolution, backups, or content another member is entitled to retain.",
      ],
    },
    {
      heading: "6. Opportunities and member transactions",
      paragraphs: [
        "Members create and evaluate jobs, projects, consultations, events, collaborations, and other opportunities. Unless a feature expressly says otherwise, Kinlume is not an employer, recruiter, agent, fiduciary, escrow provider, or party to an agreement between members.",
        "Perform appropriate due diligence before sharing confidential information, meeting in person, hiring, investing, paying, or beginning work. Report suspected fraud or unsafe conduct through the controls attached to the relevant member, message, or opportunity.",
      ],
    },
    {
      heading: "7. AI-assisted features",
      paragraphs: [
        "AI-assisted features organize authorized records, draft explanations and introductions, and help search the Kinlume graph. Outputs may be incomplete or incorrect and must be reviewed before you rely on or send them.",
        "Do not use AI-assisted output as a substitute for legal, medical, financial, employment, safety, or other professional judgment. Kinlume does not authorize an AI feature to reveal private data, invent people or opportunities, or take actions outside your permissions.",
      ],
    },
    {
      heading: "8. Plans, billing, and cancellation",
      paragraphs: [
        "Some features may have usage limits or require a paid plan. Before a purchase, Kinlume will show the provider, price, billing interval, included limits, and available cancellation controls. A third-party payment provider processes payment details; Kinlume does not store raw card numbers.",
        "Taxes, refunds, renewals, trials, and cancellation timing must be disclosed in the checkout terms applicable to the purchase. Mock or development billing does not create a paid entitlement or charge a payment method.",
      ],
    },
    {
      heading: "9. Safety, moderation, and enforcement",
      paragraphs: [
        "Kinlume may investigate reports and use proportionate measures including limiting discovery, removing content, restricting features, suspending an account, or banning an account. Serious or repeated abuse may be escalated to relevant authorities when legally required or necessary to address an imminent threat.",
        "Automated systems may help identify spam or unsafe content, but they do not replace human review. Where the product provides an appeal process, submit an appeal through that process rather than evading an enforcement action with another account.",
      ],
    },
    {
      heading: "10. Service changes and termination",
      paragraphs: [
        "Kinlume may change features, impose reasonable limits, or discontinue parts of the service. Material changes to these Terms will use a new version and require notice or renewed acceptance when appropriate.",
        "You may stop using Kinlume and request account deletion through account settings. Provisions that by their nature must survive termination, including ownership, permitted evidence retention, disclaimers, liability limits, and dispute obligations, continue to apply.",
      ],
    },
    {
      heading: "11. Disclaimers and responsibility",
      paragraphs: [
        "To the extent permitted by applicable law, the service is provided on an as-available basis. Kinlume does not guarantee uninterrupted availability, a particular match, the identity or conduct of a member, the accuracy of member content, or a specific professional, social, or commercial result.",
        "Nothing in these Terms excludes rights or liability that cannot lawfully be excluded. Final entity-specific liability limits, governing law, dispute process, refund terms, and legal contact details require counsel approval before public launch.",
      ],
    },
    {
      heading: "12. Legal review status",
      paragraphs: [
        "This version is an engineering launch candidate and has not been approved by legal counsel. It must not be represented as counsel-approved or used to enable public launch until the operating entity, jurisdiction, contact details, payment terms, and dispute provisions are reviewed and completed by qualified counsel.",
      ],
    },
  ],
} as const);
