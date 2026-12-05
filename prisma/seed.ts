import {
  AccountStatus,
  AgeRange,
  AIProviderType,
  AIPromptCategory,
  AnalyticsEventType,
  AttendanceStatus,
  CircleMemberRole,
  CircleMemberStatus,
  CircleVisibility,
  CommunicationMode,
  ConnectionRequestStatus,
  EventMode,
  ExpertServiceType,
  FeedbackRating,
  JourneyType,
  MatchStatus,
  OpportunityStatus,
  OpportunityType,
  PlanCode,
  PostType,
  PrismaClient,
  ProficiencyLevel,
  RelationshipType,
  ReputationCategory,
  ReputationSignalType,
  UserRole,
  Visibility,
} from "@prisma/client";
import { hash } from "bcryptjs";
// Keep the CLI seed independent from React/CSS exports in the UI-facing legal
// barrel. `tsx` executes this file directly and cannot load CSS modules.
import { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } from "../src/lib/legal/catalog";
import { deriveDeterministicDemoInvitationCode, digestDemoInvitationCode, isDisposableMediaSeedTarget } from "./seed-helpers";

const prisma = new PrismaClient();
const SEED_NOW = new Date("2026-08-30T08:30:00.000Z");
const DEMO_PASSWORD = "NexusDemo123!";
const ADMIN_PASSWORD = "NexusAdmin123!";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function daysFromSeed(days: number, hour = 12): Date {
  const value = new Date(SEED_NOW);
  value.setUTCDate(value.getUTCDate() + days);
  value.setUTCHours(hour, 0, 0, 0);
  return value;
}

function mustGet<T>(map: ReadonlyMap<string, T>, key: string, entity: string): T {
  const value = map.get(key);
  if (value === undefined) throw new Error(`Missing ${entity}: ${key}`);
  return value;
}

const skillGroups = {
  Engineering: [
    "TypeScript",
    "JavaScript",
    "React",
    "Next.js",
    "Node.js",
    "Java",
    "Python",
    "Go",
    "Rust",
    "C#",
    "Kotlin",
    "Swift",
    "PostgreSQL",
    "MySQL",
    "MongoDB",
    "Redis",
    "GraphQL",
    "REST API Design",
    "Microservices",
    "Distributed Systems",
    "System Design",
    "Cloud Architecture",
    "AWS",
    "Google Cloud",
    "Microsoft Azure",
    "Docker",
    "Kubernetes",
    "Terraform",
    "CI/CD",
    "Observability",
    "Site Reliability Engineering",
    "Application Security",
    "OAuth",
    "WebSockets",
    "Event-Driven Architecture",
    "Apache Kafka",
    "Mobile Development",
    "React Native",
    "Android Development",
    "iOS Development",
    "Accessibility Engineering",
    "Performance Optimization",
    "Test Automation",
    "API Integrations",
    "Oracle Utilities",
    "Oracle Fusion",
    "Enterprise Workflows",
    "Geospatial Systems",
    "Developer Tooling",
    "Open Source Maintenance",
  ],
  "Data & AI": [
    "Machine Learning",
    "Deep Learning",
    "Generative AI",
    "Large Language Models",
    "Prompt Engineering",
    "AI Agents",
    "Retrieval-Augmented Generation",
    "Vector Databases",
    "Natural Language Processing",
    "Computer Vision",
    "Recommendation Systems",
    "Ranking Systems",
    "Data Engineering",
    "Data Science",
    "Analytics Engineering",
    "MLOps",
    "Model Evaluation",
    "Responsible AI",
    "Experiment Design",
    "A/B Testing",
    "SQL Analytics",
    "dbt",
    "Apache Spark",
    "Data Visualization",
    "Statistics",
    "Network Science",
  ],
  Design: [
    "Product Design",
    "UX Research",
    "UI Design",
    "Interaction Design",
    "Design Systems",
    "Service Design",
    "Information Architecture",
    "Prototyping",
    "Figma",
    "Visual Design",
    "Motion Design",
    "Brand Design",
    "Inclusive Design",
    "Content Design",
    "User Interviews",
    "Usability Testing",
    "Design Strategy",
    "Workshop Facilitation",
    "Journey Mapping",
    "Design Critique",
  ],
  Product: [
    "Product Management",
    "Product Strategy",
    "Product Discovery",
    "Product Analytics",
    "Roadmapping",
    "Go-to-Market Strategy",
    "Customer Development",
    "Pricing Strategy",
    "Marketplace Design",
    "Platform Strategy",
    "Technical Product Management",
    "Growth Product Management",
    "Product Operations",
    "Agile Delivery",
    "Requirements Discovery",
  ],
  Growth: [
    "Growth Strategy",
    "Content Marketing",
    "Community Growth",
    "SEO",
    "Performance Marketing",
    "Lifecycle Marketing",
    "Product-Led Growth",
    "Sales Enablement",
    "Demand Generation",
    "Partnerships",
    "Developer Relations",
    "Social Media Strategy",
    "Copywriting",
    "Email Marketing",
    "Market Research",
  ],
  Business: [
    "Startup Fundraising",
    "Venture Capital",
    "Angel Investing",
    "Financial Modeling",
    "Business Strategy",
    "Operations",
    "B2B Sales",
    "Enterprise Sales",
    "Negotiation",
    "Hiring",
    "Talent Acquisition",
    "Leadership",
    "Executive Coaching",
    "Legal Operations",
    "Program Management",
  ],
  Community: [
    "Community Building",
    "Mentoring",
    "Career Coaching",
    "Public Speaking",
    "Event Organizing",
    "Conflict Resolution",
    "Peer Facilitation",
    "Team Dynamics",
    "Teaching",
    "Technical Writing",
    "Cross-Cultural Communication",
  ],
  Creative: [
    "Video Production",
    "Podcasting",
    "Photography",
    "Illustration",
    "3D Design",
    "Storytelling",
    "Creative Direction",
    "Music Production",
    "Newsletter Publishing",
    "Documentary Filmmaking",
  ],
  Domain: [
    "Education Technology",
    "Health Technology",
    "Climate Technology",
    "Financial Technology",
    "Agricultural Technology",
    "Cybersecurity",
    "E-commerce",
    "Logistics",
    "Energy Systems",
    "Government Technology",
    "Human Resources Technology",
    "Creator Economy",
    "Future of Work",
    "Digital Public Infrastructure",
    "Social Impact",
    "Policy Research",
  ],
} as const;

const interests = [
  "AI-native products",
  "Open-source software",
  "Distributed systems",
  "Developer experience",
  "Future of work",
  "Human-computer interaction",
  "Responsible technology",
  "Climate solutions",
  "Digital health",
  "Education access",
  "Startup building",
  "Bootstrapped businesses",
  "Venture studios",
  "Social entrepreneurship",
  "Creator tools",
  "Community-led growth",
  "Product craftsmanship",
  "Design systems",
  "Inclusive design",
  "Behavioral science",
  "Knowledge management",
  "Personal productivity",
  "Remote collaboration",
  "Team dynamics",
  "Leadership development",
  "Career transitions",
  "Technical mentoring",
  "Engineering management",
  "Product management",
  "User research",
  "Data storytelling",
  "Privacy engineering",
  "Cybersecurity",
  "Web performance",
  "Mobile experiences",
  "Spatial computing",
  "Robotics",
  "Internet of Things",
  "Clean energy",
  "Sustainable cities",
  "Public transport",
  "Urban design",
  "Civic technology",
  "Digital public goods",
  "Financial inclusion",
  "SMB software",
  "Enterprise automation",
  "Healthcare operations",
  "Supply-chain resilience",
  "Agricultural innovation",
  "Language learning",
  "Japanese culture",
  "Indian classical music",
  "Electronic music",
  "Independent cinema",
  "Documentary film",
  "Photography walks",
  "Creative coding",
  "Generative art",
  "Typography",
  "Architecture",
  "Contemporary art",
  "Reading communities",
  "Science fiction",
  "History",
  "Philosophy",
  "Psychology",
  "Economics",
  "Policy research",
  "Space exploration",
  "Astronomy",
  "Hiking",
  "Trail running",
  "Cycling",
  "Yoga",
  "Mindfulness",
  "Strength training",
  "Football",
  "Cricket",
  "Badminton",
  "Travel",
  "Local food",
  "Coffee culture",
  "Home cooking",
  "Gardening",
  "Volunteering",
  "Animal welfare",
  "Meetup organizing",
  "Hackathons",
  "Maker culture",
  "Indie hacking",
  "No-code tools",
  "API ecosystems",
  "Cloud infrastructure",
  "Data platforms",
  "Machine learning research",
  "AI evaluation",
  "Agentic workflows",
  "Semantic search",
  "Network science",
] as const;

const goalThemes = [
  "Launch an AI-native product",
  "Find a complementary cofounder",
  "Build a trusted professional network",
  "Become a stronger technical leader",
  "Master distributed systems",
  "Grow a design practice",
  "Mentor emerging builders",
  "Create an open-source project",
  "Validate a startup idea",
  "Enter a new technology domain",
  "Build a high-impact community",
  "Find meaningful collaborators",
  "Develop a public body of work",
  "Transition into product engineering",
  "Scale an early-stage team",
  "Improve product discovery skills",
  "Contribute to climate solutions",
  "Create accessible learning tools",
  "Develop an expert reputation",
  "Turn a side project into a business",
] as const;

const goalHorizons = [
  "this month",
  "this quarter",
  "this year",
  "over two years",
  "long term",
] as const;

const needs = [
  "Product design partnership",
  "Technical cofounder",
  "Backend architecture review",
  "Frontend engineering support",
  "Mobile engineering support",
  "AI model evaluation advice",
  "Go-to-market strategy",
  "Early customer introductions",
  "Fundraising guidance",
  "User research support",
  "Brand identity help",
  "Content strategy",
  "Growth experiments",
  "Enterprise sales advice",
  "Cloud cost optimization",
  "Security review",
  "Data engineering support",
  "Machine learning mentorship",
  "Career coaching",
  "Engineering leadership mentorship",
  "Product management mentorship",
  "Design critique",
  "Community launch support",
  "Event co-organizer",
  "Domain expert in education",
  "Domain expert in healthcare",
  "Domain expert in climate",
  "Legal operations guidance",
  "Financial modeling support",
  "Hiring introductions",
  "Recruiting strategy",
  "Developer relations support",
  "Open-source maintainers",
  "Research collaborators",
  "Accountability partner",
  "Public speaking practice",
  "Technical writing review",
  "Podcast guest introductions",
  "Video production help",
  "Workshop facilitation",
  "Accessibility audit",
  "Localization advice",
  "Bengaluru local connections",
  "Remote collaboration partners",
  "Hackathon teammates",
  "Japanese language practice",
  "Investor introductions",
  "Pricing strategy review",
  "Operations process design",
  "Social impact measurement",
] as const;

const offers = [
  "Backend architecture guidance",
  "Product design reviews",
  "Technical cofounder perspective",
  "Frontend code review",
  "Mobile product prototyping",
  "AI evaluation frameworks",
  "Go-to-market coaching",
  "Customer discovery interviews",
  "Fundraising office hours",
  "User research facilitation",
  "Brand strategy sessions",
  "Content editing",
  "Growth experiment design",
  "Enterprise sales coaching",
  "Cloud architecture review",
  "Application security review",
  "Data pipeline review",
  "Machine learning mentoring",
  "Career coaching sessions",
  "Engineering leadership coaching",
  "Product management mentoring",
  "Design critique sessions",
  "Community building advice",
  "Event organizing help",
  "Education domain expertise",
  "Healthcare domain expertise",
  "Climate domain expertise",
  "Legal operations introductions",
  "Financial model review",
  "Hiring network introductions",
  "Recruiting process review",
  "Developer relations strategy",
  "Open-source onboarding",
  "Research peer review",
  "Accountability check-ins",
  "Public speaking feedback",
  "Technical writing feedback",
  "Podcast production advice",
  "Video storytelling support",
  "Workshop design",
  "Accessibility review",
  "Localization planning",
  "Bengaluru ecosystem introductions",
  "Remote team facilitation",
  "Hackathon mentoring",
  "Japanese conversation practice",
  "Investor readiness review",
  "Pricing workshop",
  "Operations systems review",
  "Social impact strategy",
] as const;

const locations = [
  ["Bengaluru", "Karnataka", "India", "IN", "Asia/Kolkata"],
  ["Mumbai", "Maharashtra", "India", "IN", "Asia/Kolkata"],
  ["Delhi", "Delhi", "India", "IN", "Asia/Kolkata"],
  ["Hyderabad", "Telangana", "India", "IN", "Asia/Kolkata"],
  ["Pune", "Maharashtra", "India", "IN", "Asia/Kolkata"],
  ["Chennai", "Tamil Nadu", "India", "IN", "Asia/Kolkata"],
  ["Singapore", null, "Singapore", "SG", "Asia/Singapore"],
  ["London", "England", "United Kingdom", "GB", "Europe/London"],
  ["Berlin", "Berlin", "Germany", "DE", "Europe/Berlin"],
  ["Toronto", "Ontario", "Canada", "CA", "America/Toronto"],
  ["San Francisco", "California", "United States", "US", "America/Los_Angeles"],
  ["Dubai", "Dubai", "United Arab Emirates", "AE", "Asia/Dubai"],
] as const;

const archetypes = {
  engineer: {
    headline: "Product-minded engineer building reliable systems",
    focus: "Turning complex workflows into dependable software",
    skills: ["TypeScript", "Node.js", "PostgreSQL", "System Design", "Cloud Architecture"],
    interests: ["Distributed systems", "Developer experience", "AI-native products"],
    needs: ["Product design partnership", "User research support"],
    offers: ["Backend architecture guidance", "Technical writing feedback"],
    relationships: [RelationshipType.COLLABORATION, RelationshipType.LEARNING],
  },
  designer: {
    headline: "Product designer making complex tools feel human",
    focus: "Designing a collaborative product from first principles",
    skills: ["Product Design", "UX Research", "Figma", "Design Systems", "Prototyping"],
    interests: ["Product craftsmanship", "Inclusive design", "Human-computer interaction"],
    needs: ["Technical cofounder", "Frontend engineering support"],
    offers: ["Product design reviews", "User research facilitation"],
    relationships: [RelationshipType.ENTREPRENEURSHIP, RelationshipType.COLLABORATION],
  },
  founder: {
    headline: "Founder exploring AI products for meaningful work",
    focus: "Validating an AI collaboration platform",
    skills: ["Product Strategy", "Customer Development", "Business Strategy", "Product Management", "B2B Sales"],
    interests: ["Startup building", "AI-native products", "Future of work"],
    needs: ["Product design partnership", "Technical cofounder"],
    offers: ["Customer discovery interviews", "Go-to-market coaching"],
    relationships: [RelationshipType.ENTREPRENEURSHIP, RelationshipType.COLLABORATION],
  },
  mentor: {
    headline: "Engineering leader helping thoughtful builders grow",
    focus: "Mentoring engineers through high-leverage career decisions",
    skills: ["Mentoring", "Leadership", "System Design", "Career Coaching", "Public Speaking"],
    interests: ["Technical mentoring", "Leadership development", "Career transitions"],
    needs: ["Community launch support", "Research collaborators"],
    offers: ["Engineering leadership coaching", "Career coaching sessions"],
    relationships: [RelationshipType.MENTORSHIP, RelationshipType.LEARNING],
  },
  recruiter: {
    headline: "Technical talent partner connecting people to meaningful teams",
    focus: "Helping early teams hire with clarity and care",
    skills: ["Talent Acquisition", "Hiring", "Career Coaching", "Market Research", "Cross-Cultural Communication"],
    interests: ["Career transitions", "Team dynamics", "Future of work"],
    needs: ["Hiring introductions", "Engineering leadership mentorship"],
    offers: ["Recruiting process review", "Hiring network introductions"],
    relationships: [RelationshipType.JOB, RelationshipType.MENTORSHIP],
  },
  creator: {
    headline: "Technical creator telling honest stories about building",
    focus: "Documenting how small teams build ambitious software",
    skills: ["Storytelling", "Video Production", "Technical Writing", "Content Marketing", "Podcasting"],
    interests: ["Creator tools", "Documentary film", "Indie hacking"],
    needs: ["Podcast guest introductions", "Technical writing review"],
    offers: ["Video storytelling support", "Content editing"],
    relationships: [RelationshipType.COLLABORATION, RelationshipType.NETWORKING],
  },
  investor: {
    headline: "Early-stage investor backing mission-driven technical founders",
    focus: "Meeting builders working on infrastructure and social impact",
    skills: ["Venture Capital", "Startup Fundraising", "Financial Modeling", "Business Strategy", "Market Research"],
    interests: ["Venture studios", "Social entrepreneurship", "Digital public goods"],
    needs: ["Domain expert in climate", "Early customer introductions"],
    offers: ["Fundraising office hours", "Investor readiness review"],
    relationships: [RelationshipType.ENTREPRENEURSHIP, RelationshipType.MENTORSHIP],
  },
  marketer: {
    headline: "Growth strategist for products people genuinely value",
    focus: "Building durable, community-led acquisition systems",
    skills: ["Growth Strategy", "Content Marketing", "Community Growth", "Product-Led Growth", "Lifecycle Marketing"],
    interests: ["Community-led growth", "Behavioral science", "SMB software"],
    needs: ["Technical cofounder", "Growth experiments"],
    offers: ["Growth experiment design", "Content editing"],
    relationships: [RelationshipType.COLLABORATION, RelationshipType.NETWORKING],
  },
  student: {
    headline: "Curious student learning by shipping real projects",
    focus: "Building a first production application with a small team",
    skills: ["Python", "JavaScript", "React", "Technical Writing", "Data Visualization"],
    interests: ["Hackathons", "Open-source software", "Language learning"],
    needs: ["Machine learning mentorship", "Hackathon teammates"],
    offers: ["Open-source onboarding", "Accountability check-ins"],
    relationships: [RelationshipType.LEARNING, RelationshipType.MENTORSHIP],
  },
  expert: {
    headline: "Domain expert translating deep knowledge into practical action",
    focus: "Advising teams at the intersection of technology and society",
    skills: ["Social Impact", "Program Management", "Workshop Facilitation", "Policy Research", "Business Strategy"],
    interests: ["Policy research", "Civic technology", "Social entrepreneurship"],
    needs: ["Technical cofounder", "Research collaborators"],
    offers: ["Social impact strategy", "Workshop design"],
    relationships: [RelationshipType.COLLABORATION, RelationshipType.MENTORSHIP],
  },
} as const;

type ArchetypeKey = keyof typeof archetypes;

interface PersonSeed {
  firstName: string;
  lastName: string;
  archetype: ArchetypeKey;
  city: string;
  email?: string;
  role?: UserRole;
  headline?: string;
  focus?: string;
  plan?: PlanCode;
  password?: string;
}

const demoPeople: PersonSeed[] = [
  {
    firstName: "Aravind",
    lastName: "Rao",
    archetype: "founder",
    city: "Bengaluru",
    email: "founder@nexus.local",
    plan: PlanCode.PRO,
    headline: "Founder building an AI-native collaboration product",
  },
  {
    firstName: "Dev",
    lastName: "Mehta",
    archetype: "engineer",
    city: "Bengaluru",
    email: "engineer@nexus.local",
    plan: PlanCode.PRO,
  },
  {
    firstName: "Sarah",
    lastName: "Chen",
    archetype: "designer",
    city: "Bengaluru",
    email: "designer@nexus.local",
    plan: PlanCode.PRO,
    headline: "Product designer seeking a deeply technical founding partner",
  },
  {
    firstName: "Priya",
    lastName: "Nair",
    archetype: "mentor",
    city: "Bengaluru",
    email: "mentor@nexus.local",
    plan: PlanCode.ELITE,
  },
  {
    firstName: "Maya",
    lastName: "Kapoor",
    archetype: "recruiter",
    city: "Mumbai",
    email: "recruiter@nexus.local",
    plan: PlanCode.PRO,
  },
  {
    firstName: "Kabir",
    lastName: "Shah",
    archetype: "creator",
    city: "Mumbai",
    email: "creator@nexus.local",
    plan: PlanCode.PRO,
  },
  {
    firstName: "Kinlume",
    lastName: "Administrator",
    archetype: "expert",
    city: "Bengaluru",
    email: "admin@nexus.local",
    role: UserRole.ADMIN,
    plan: PlanCode.BUSINESS,
    password: ADMIN_PASSWORD,
    headline: "Kinlume trust and safety administrator",
    focus: "Keeping the Kinlume community safe and useful",
  },
];

const communityNames = [
  ["Aanya", "Iyer"], ["Rohan", "Malhotra"], ["Neha", "Kulkarni"], ["Vikram", "Singh"],
  ["Ishita", "Bose"], ["Aditya", "Menon"], ["Meera", "Joshi"], ["Karan", "Patel"],
  ["Sana", "Mirza"], ["Nikhil", "Verma"], ["Ananya", "Desai"], ["Rahul", "Bhat"],
  ["Leena", "Thomas"], ["Siddharth", "Jain"], ["Pooja", "Reddy"], ["Arjun", "Sethi"],
  ["Tara", "Krishnan"], ["Manav", "Gupta"], ["Diya", "Chopra"], ["Varun", "Arora"],
  ["Aisha", "Khan"], ["Harsh", "Agarwal"], ["Riya", "Saxena"], ["Om", "Prakash"],
  ["Kavya", "Pillai"], ["Yash", "Khanna"], ["Naina", "Roy"], ["Dhruv", "Mathur"],
  ["Zoya", "Ali"], ["Sameer", "Naidu"], ["Emily", "Carter"], ["Noah", "Williams"],
  ["Sofia", "Martinez"], ["Liam", "Anderson"], ["Amara", "Okafor"], ["Ethan", "Lee"],
  ["Hana", "Sato"], ["Lucas", "Muller"], ["Chloe", "Martin"], ["Omar", "Haddad"],
  ["Mina", "Park"], ["Daniel", "Wilson"], ["Elena", "Rossi"], ["Mateo", "Silva"],
  ["Layla", "Rahman"], ["Theo", "Brown"], ["Ines", "Garcia"], ["Jonas", "Schmidt"],
  ["Fatima", "Noor"], ["Ben", "Taylor"],
] as const;

const archetypeOrder: readonly ArchetypeKey[] = [
  "engineer", "designer", "founder", "mentor", "recruiter",
  "creator", "investor", "marketer", "student", "expert",
];

const communityPeople: PersonSeed[] = communityNames.map(([firstName, lastName], index) => ({
  firstName,
  lastName,
  archetype: archetypeOrder[index % archetypeOrder.length] ?? "engineer",
  city: locations[index % locations.length]?.[0] ?? "Bengaluru",
  plan: index % 11 === 0 ? PlanCode.PRO : PlanCode.FREE,
}));

async function clearSeedData(): Promise<void> {
  const mediaCount = await prisma.storageObject.count();
  const attachmentCount = await prisma.messageAttachment.count();
  if (mediaCount || attachmentCount) {
    // Uploaded media must never be removed by a normal application's demo reset.
    // Only the explicitly opted-in disposable verification database is eligible.
    if (!isDisposableMediaSeedTarget(process.env.DATABASE_URL, process.env.NEXUS_TEST_DATABASE_URL)) {
      throw new Error("Reseeding a database containing uploaded media is restricted to the disposable loopback nexus_test database. No seed data has been cleared.");
    }
    const [target] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (target?.name !== "nexus_test") throw new Error("Disposable media cleanup database identity check failed.");
    await prisma.$transaction([
      prisma.messageAttachment.deleteMany(),
      prisma.storageObject.deleteMany(),
    ]);
  }
  // The shared limiter is application state. Keeping it across deterministic
  // reseeds can throttle a later verification run even when all users changed.
  await prisma.$executeRaw`TRUNCATE TABLE "LaunchInvitationRedemption", "LaunchInvitation", "LaunchCohort", "LegalAcceptance"`;
  await prisma.rateLimitBucket.deleteMany();
  await prisma.user.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.project.deleteMany();
  await prisma.aIRequest.deleteMany();
  await prisma.aIPromptVersion.deleteMany();
  await prisma.analyticsEvent.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.plan.deleteMany();
  await prisma.goal.deleteMany();
  await prisma.skill.deleteMany();
  await prisma.interest.deleteMany();
  await prisma.need.deleteMany();
  await prisma.offer.deleteMany();
  await prisma.intent.deleteMany();
  await prisma.language.deleteMany();
  await prisma.location.deleteMany();
}

async function seedLaunchAccess(): Promise<void> {
  const documents = await prisma.legalDocumentVersion.findMany({
    where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({ kind: document.kind, version: document.version })) },
    select: { id: true, kind: true, version: true, contentHash: true, effectiveAt: true },
  });
  if (
    documents.length !== 2
    || !Object.values(CURRENT_LEGAL_DOCUMENTS).every((document) => documents.some((row) => row.kind === document.kind && hasCurrentLegalDocumentIdentity(row)))
  ) throw new Error("Current legal catalog is missing or does not match the checked-in content.");

  const cohort = await prisma.launchCohort.create({
    data: {
      id: "seed-local-launch-cohort",
      name: "Kinlume local verified launch",
      capacity: 10_000,
      startsAt: new Date("2026-01-01T00:00:00.000Z"),
      endsAt: new Date("2036-01-01T00:00:00.000Z"),
    },
  });
  const localSecret = process.env.LAUNCH_INVITATION_HMAC_SECRET ?? "nexion-local-launch-invitation-hmac-change-me";
  const code = deriveDeterministicDemoInvitationCode(localSecret, "guarded-signup");
  await prisma.launchInvitation.create({
    data: {
      id: "seed-local-launch-invitation",
      cohortId: cohort.id,
      codeHash: digestDemoInvitationCode(code),
      maxUses: 10_000,
      expiresAt: cohort.endsAt,
    },
  });
}

async function seedCatalogs() {
  const skills = Object.entries(skillGroups).flatMap(([category, names]) =>
    names.map((name) => ({ name, slug: slugify(name), category })),
  );
  const goals = goalThemes.flatMap((theme, themeIndex) =>
    goalHorizons.map((horizon, horizonIndex) => ({
      name: `${theme} ${horizon}`,
      slug: `${slugify(theme)}-${horizonIndex + 1}`,
      category: themeIndex < 5 ? "Professional" : themeIndex < 10 ? "Building" : "Growth",
    })),
  );

  await prisma.plan.createMany({
    data: [
      { code: PlanCode.FREE, name: "Free", dailyDiscoveryLimit: 5, monthlyAIQueryLimit: 20, monthlyAdvancedSearchLimit: 10, monthlyCompilerLimit: 2, monthlyOpportunityLimit: 3 },
      { code: PlanCode.PRO, name: "Pro", dailyDiscoveryLimit: 20, monthlyAIQueryLimit: 200, monthlyAdvancedSearchLimit: 200, monthlyCompilerLimit: 20, monthlyOpportunityLimit: 20 },
      { code: PlanCode.ELITE, name: "Elite", dailyDiscoveryLimit: 50, monthlyAIQueryLimit: 1000, monthlyAdvancedSearchLimit: -1, monthlyCompilerLimit: 100, monthlyOpportunityLimit: 100 },
      { code: PlanCode.BUSINESS, name: "Business", dailyDiscoveryLimit: -1, monthlyAIQueryLimit: -1, monthlyAdvancedSearchLimit: -1, monthlyCompilerLimit: -1, monthlyOpportunityLimit: -1 },
    ],
  });
  await prisma.skill.createMany({ data: skills });
  await prisma.goal.createMany({ data: goals });
  await prisma.interest.createMany({
    data: interests.map((name, index) => ({
      name,
      slug: slugify(name),
      category: ["Technology", "Building", "Society", "Creative", "Lifestyle"][Math.floor(index / 20)] ?? "General",
    })),
  });
  await prisma.need.createMany({
    data: needs.map((name, index) => ({ name, slug: slugify(name), category: index < 18 ? "Expertise" : index < 34 ? "Growth" : "Collaboration" })),
  });
  await prisma.offer.createMany({
    data: offers.map((name, index) => ({ name, slug: slugify(name), category: index < 18 ? "Expertise" : index < 34 ? "Growth" : "Collaboration" })),
  });
  await prisma.intent.createMany({
    data: Object.values(RelationshipType).map((relationshipType) => ({
      name: relationshipType.toLowerCase().replaceAll("_", " "),
      slug: relationshipType.toLowerCase().replaceAll("_", "-"),
      relationshipType,
    })),
  });
  await prisma.language.createMany({
    data: [
      ["en", "English"], ["hi", "Hindi"], ["kn", "Kannada"], ["ta", "Tamil"],
      ["te", "Telugu"], ["mr", "Marathi"], ["bn", "Bengali"], ["de", "German"],
      ["fr", "French"], ["es", "Spanish"], ["ja", "Japanese"], ["ar", "Arabic"],
    ].map(([code, name]) => ({ code: code ?? "", name: name ?? "" })),
  });
  await prisma.location.createMany({
    data: locations.map(([city, region, country, countryCode, timezone]) => ({
      city,
      region,
      country,
      countryCode,
      timezone,
      geohashPrefix: `${countryCode.toLowerCase()}-${slugify(city).slice(0, 4)}`,
    })),
  });

  for (const category of Object.values(AIPromptCategory)) {
    await prisma.aIPromptVersion.create({
      data: {
        category,
        version: "v1",
        template: `Kinlume ${category.toLowerCase().replaceAll("_", " ")} structured prompt`,
        schemaName: category
          .toLowerCase()
          .split("_")
          .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
          .join(""),
      },
    });
  }

  return { skills, goals };
}

async function seedUsers(): Promise<Map<string, string>> {
  const [plans, skillRows, goalRows, interestRows, needRows, offerRows, intentRows, languageRows, locationRows, legalDocuments] = await Promise.all([
    prisma.plan.findMany(),
    prisma.skill.findMany(),
    prisma.goal.findMany({ orderBy: { slug: "asc" } }),
    prisma.interest.findMany(),
    prisma.need.findMany(),
    prisma.offer.findMany(),
    prisma.intent.findMany(),
    prisma.language.findMany(),
    prisma.location.findMany(),
    prisma.legalDocumentVersion.findMany({
      where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({ kind: document.kind, version: document.version })) },
      select: { id: true, effectiveAt: true },
    }),
  ]);
  const planByCode = new Map(plans.map((value) => [value.code, value.id]));
  const skillByName = new Map(skillRows.map((value) => [value.name, value.id]));
  const interestByName = new Map(interestRows.map((value) => [value.name, value.id]));
  const needByName = new Map(needRows.map((value) => [value.name, value.id]));
  const offerByName = new Map(offerRows.map((value) => [value.name, value.id]));
  const intentByType = new Map(intentRows.map((value) => [value.relationshipType, value.id]));
  const languageByCode = new Map(languageRows.map((value) => [value.code, value.id]));
  const locationByCity = new Map(locationRows.map((value) => [value.city, value]));
  const regularPasswordHash = await hash(DEMO_PASSWORD, 12);
  const adminPasswordHash = await hash(ADMIN_PASSWORD, 12);
  const userIdByEmail = new Map<string, string>();
  const people = [...demoPeople, ...communityPeople];

  for (const [index, person] of people.entries()) {
    const blueprint = archetypes[person.archetype];
    const location = mustGet(locationByCity, person.city, "location");
    const planCode = person.plan ?? PlanCode.FREE;
    const email = person.email ?? `${slugify(`${person.firstName}.${person.lastName}`)}@nexus.demo`;
    const languagesForProfile = location.countryCode === "IN" ? ["English", "Hindi"] : ["English"];
    const createdAt = daysFromSeed(-90 + (index % 70), 8 + (index % 8));

    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: person.password === ADMIN_PASSWORD ? adminPasswordHash : regularPasswordHash,
        emailVerifiedAt: createdAt,
        adultEligibilityConfirmedAt: createdAt,
        role: person.role ?? UserRole.USER,
        status: AccountStatus.ACTIVE,
        onboardingCompleted: true,
        onboardingCompletedAt: createdAt,
        discoverable: person.role !== UserRole.ADMIN,
        referralCode: `NEXUS-${slugify(person.firstName).toUpperCase()}-${String(index + 1).padStart(3, "0")}`,
        planCode,
        planId: mustGet(planByCode, planCode, "plan"),
        lastActiveAt: daysFromSeed(-(index % 5), 7 + (index % 10)),
        createdAt,
        profile: {
          create: {
            firstName: person.firstName,
            lastName: person.lastName,
            headline: person.headline ?? blueprint.headline,
            bio: `${person.firstName} is ${blueprint.headline.toLowerCase()} and is here to meet people outside the usual professional bubble.`,
            ageRange: index % 8 === 0 ? AgeRange.AGE_35_44 : index % 3 === 0 ? AgeRange.AGE_25_34 : AgeRange.AGE_18_24,
            avatarUrl: `https://api.dicebear.com/9.x/notionists/svg?seed=${encodeURIComponent(`${person.firstName}-${person.lastName}`)}`,
            city: location.city,
            region: location.region,
            country: location.country,
            countryCode: location.countryCode,
            radiusBucket: "within 25 km",
            timezone: location.timezone,
            languages: languagesForProfile,
            currentFocus: person.focus ?? blueprint.focus,
            currentBuilding: blueprint.focus,
            currentLearning: blueprint.skills[1],
            currentExploring: blueprint.interests[0],
            availability: index % 3 === 0 ? "Weekday evenings" : "Two hours each week",
            profileCompletion: 100,
          },
        },
        preference: {
          create: {
            relationshipTypes: [...blueprint.relationships],
            communicationModes: [CommunicationMode.TEXT, CommunicationMode.VIDEO, CommunicationMode.ONLINE],
            inPersonOkay: ["Bengaluru", "Mumbai", "Delhi"].includes(location.city),
            anonymousIntroductions: index % 4 === 0,
          },
        },
        notificationSetting: { create: {} },
        profilePrivacy: {
          create: [
            { field: "ageRange", visibility: Visibility.MATCHING_ONLY },
            { field: "location", visibility: Visibility.MATCHING_ONLY },
            { field: "goals", visibility: Visibility.MATCHING_ONLY },
            { field: "needs", visibility: Visibility.MATCHING_ONLY },
            { field: "offers", visibility: Visibility.PUBLIC },
          ],
        },
      },
    });
    userIdByEmail.set(email, user.id);
    await prisma.legalAcceptance.createMany({
      data: legalDocuments.map((document) => ({
        userId: user.id,
        documentVersionId: document.id,
        acceptedAt: new Date(Math.max(createdAt.getTime(), document.effectiveAt.getTime())),
        evidenceFormatVersion: 1,
        evidenceKeyVersion: 1,
      })),
    });

    const goalStart = (index * 2) % Math.max(1, goalRows.length - 3);
    await Promise.all([
      prisma.userSkill.createMany({
        data: blueprint.skills.map((name, skillIndex) => ({
          userId: user.id,
          skillId: mustGet(skillByName, name, "skill"),
          proficiency: skillIndex === 0 ? ProficiencyLevel.EXPERT : skillIndex < 3 ? ProficiencyLevel.ADVANCED : ProficiencyLevel.INTERMEDIATE,
          years: Math.max(1, 2 + (index % 12) - skillIndex),
          verified: skillIndex === 0 && index % 3 === 0,
        })),
      }),
      prisma.userInterest.createMany({
        data: blueprint.interests.map((name, interestIndex) => ({
          userId: user.id,
          interestId: mustGet(interestByName, name, "interest"),
          strength: 5 - interestIndex,
        })),
      }),
      prisma.userGoal.createMany({
        data: [0, 1].map((offset) => ({
          userId: user.id,
          goalId: goalRows[goalStart + offset]?.id ?? goalRows[0]?.id ?? "",
          description: offset === 0 ? blueprint.focus : `Make measurable progress with the right collaborators`,
          horizon: offset === 0 ? "this quarter" : "this year",
          priority: 5 - offset,
        })),
      }),
      prisma.userNeed.createMany({
        data: blueprint.needs.map((name, needIndex) => ({
          userId: user.id,
          needId: mustGet(needByName, name, "need"),
          description: needIndex === 0 ? `Looking for thoughtful help with ${name.toLowerCase()}.` : undefined,
          timeframe: needIndex === 0 ? "Next 90 days" : "Exploring",
        })),
      }),
      prisma.userOffer.createMany({
        data: blueprint.offers.map((name) => ({
          userId: user.id,
          offerId: mustGet(offerByName, name, "offer"),
          description: `Happy to provide ${name.toLowerCase()} for a focused conversation.`,
          availability: "One introduction or session per week",
        })),
      }),
      prisma.userIntent.createMany({
        data: blueprint.relationships.map((relationshipType, intentIndex) => ({
          userId: user.id,
          intentId: mustGet(intentByType, relationshipType, "intent"),
          priority: 5 - intentIndex,
        })),
      }),
      prisma.userLanguage.createMany({
        data: [
          { userId: user.id, languageId: mustGet(languageByCode, "en", "language"), proficiency: ProficiencyLevel.ADVANCED, preferred: true },
          ...(location.countryCode === "IN"
            ? [{ userId: user.id, languageId: mustGet(languageByCode, "hi", "language"), proficiency: ProficiencyLevel.INTERMEDIATE, preferred: false }]
            : []),
        ],
      }),
      prisma.userLocation.create({
        data: { userId: user.id, locationId: location.id, primary: true, radiusBucket: "within 25 km" },
      }),
      prisma.reputation.createMany({
        data: Object.values(ReputationCategory).map((category, categoryIndex) => ({
          userId: user.id,
          category,
          score: Math.min(92, 56 + ((index + categoryIndex * 3) % 28)),
          signalCount: 3 + ((index + categoryIndex) % 9),
        })),
      }),
    ]);

    if (person.archetype === "mentor" || person.archetype === "expert") {
      await prisma.expertProfile.create({
        data: {
          userId: user.id,
          enabled: person.role !== UserRole.ADMIN,
          summary: blueprint.focus,
          services: {
            create: [
              { type: ExpertServiceType.MENTORING, title: "Focused mentoring session", durationMinutes: 30 },
              { type: ExpertServiceType.ASK_ME_ANYTHING, title: "Ask me anything", durationMinutes: 15 },
            ],
          },
        },
      });
    }
  }

  return userIdByEmail;
}

const anonymousMatchEvidence = [
  {
    senderEmail: "rahul-bhat@nexus.demo",
    recipientEmail: "diya-chopra@nexus.demo",
    goalSlugs: ["find-meaningful-collaborators-2", "find-meaningful-collaborators-4"],
  },
  {
    senderEmail: "leena-thomas@nexus.demo",
    recipientEmail: "varun-arora@nexus.demo",
    goalSlugs: ["improve-product-discovery-skills-2", "improve-product-discovery-skills-4"],
  },
  {
    senderEmail: "siddharth-jain@nexus.demo",
    recipientEmail: "aisha-khan@nexus.demo",
    goalSlugs: ["create-accessible-learning-tools-2", "create-accessible-learning-tools-4"],
  },
  {
    senderEmail: "ananya-desai@nexus.demo",
    recipientEmail: "manav-gupta@nexus.demo",
    goalSlugs: ["mentor-emerging-builders-1", "mentor-emerging-builders-3"],
  },
] as const;

async function seedAnonymousMatchEvidence(userIdByEmail: ReadonlyMap<string, string>): Promise<void> {
  const goalSlugs = [...new Set(anonymousMatchEvidence.flatMap(({ goalSlugs: pairGoalSlugs }) => pairGoalSlugs))];
  const goals = await prisma.goal.findMany({ where: { slug: { in: goalSlugs } }, select: { id: true, name: true, slug: true } });
  const goalBySlug = new Map(goals.map((goal) => [goal.slug, goal]));
  if (goalBySlug.size !== goalSlugs.length) throw new Error("Anonymous demo match evidence requires the expected goal catalog.");

  const rows = anonymousMatchEvidence.flatMap(({ senderEmail, recipientEmail, goalSlugs: pairGoalSlugs }) => {
    const senderId = mustGet(userIdByEmail, senderEmail, "anonymous match sender");
    const recipientId = mustGet(userIdByEmail, recipientEmail, "anonymous match recipient");
    return [senderId, recipientId].flatMap((userId) => pairGoalSlugs.map((goalSlug) => {
      const goal = mustGet(goalBySlug, goalSlug, "anonymous match goal");
      return {
        userId,
        goalId: goal.id,
        description: `Seeking a consent-based first conversation around ${goal.name.toLowerCase()}.`,
        horizon: "current collaboration",
        priority: 5,
        status: "ACTIVE" as const,
        visibility: Visibility.MATCHING_ONLY,
      };
    }));
  });
  const uniqueRows = new Set(rows.map(({ userId, goalId }) => `${userId}\0${goalId}`));
  if (rows.length !== 16 || uniqueRows.size !== rows.length) {
    throw new Error("Anonymous demo match evidence must resolve to 16 unique user-goal links.");
  }

  await prisma.userGoal.createMany({ data: rows, skipDuplicates: true });
  const persisted = await prisma.userGoal.count({
    where: { OR: rows.map(({ userId, goalId }) => ({ userId, goalId })) },
  });
  if (persisted !== rows.length) {
    throw new Error("Anonymous demo match evidence must persist every expected user-goal link exactly once.");
  }
}

async function seedProjectsAndOpportunities(userIds: readonly string[]): Promise<string[]> {
  const projectTitles = [
    "Signal — AI learning companion", "LocalLoop climate action map", "OpenCare operations toolkit",
    "Crafted developer portal", "MentorMesh peer learning", "QuietFocus collaboration space",
    "Kite accessible finance", "FieldNote research platform", "CarbonLedger for small teams",
    "IndieStack launch toolkit", "CivicLens public data explorer", "StudioOS creative operations",
    "LanguageBridge practice circles", "SafeAgent evaluation suite", "Commons community platform",
  ];
  for (const [index, title] of projectTitles.entries()) {
    const creatorId = userIds[index % userIds.length];
    if (!creatorId) continue;
    await prisma.project.create({
      data: {
        creatorId,
        title,
        slug: slugify(title),
        description: `An early-stage initiative bringing complementary people together around ${title.toLowerCase()}.`,
        members: { create: { userId: creatorId, role: "Lead" } },
      },
    });
  }

  const skillRows = await prisma.skill.findMany();
  const skillByName = new Map(skillRows.map((value) => [value.name, value.id]));
  const types = Object.values(OpportunityType);
  const opportunityIds: string[] = [];
  const titles = [
    "Founding product designer for an AI education studio",
    "Backend collaborator for a climate data prototype",
    "Mentor for first-time engineering managers",
    "UX researcher for healthcare workflows",
    "Kubernetes expert for an architecture review",
    "Growth partner for a developer tool launch",
    "Technical cofounder for accessible finance",
    "Community lead for Bengaluru AI builders",
    "Open-source contributors for agent evaluation",
    "Data storyteller for a civic technology project",
    "Mobile engineer for a language learning pilot",
    "Workshop facilitator for a remote team retreat",
    "Creator collaboration on an engineering documentary",
    "Recruiter office hours for early founders",
    "Design systems audit for an education platform",
    "Climate domain expert for a weekend sprint",
    "Product strategy peer circle",
    "Student team for an inclusive tech hackathon",
    "Security reviewer for a nonprofit platform",
    "Research collaborator in meaningful network science",
  ];
  const opportunitySkills = [
    ["Product Design", "UX Research"], ["Node.js", "PostgreSQL"], ["Leadership", "Mentoring"],
    ["UX Research", "Service Design"], ["Kubernetes", "Cloud Architecture"], ["Growth Strategy", "Developer Relations"],
    ["System Design", "Product Strategy"], ["Community Building", "Event Organizing"], ["Open Source Maintenance", "AI Agents"],
    ["Data Visualization", "Storytelling"], ["React Native", "Mobile Development"], ["Workshop Facilitation", "Team Dynamics"],
    ["Video Production", "Technical Writing"], ["Talent Acquisition", "Hiring"], ["Design Systems", "Accessibility Engineering"],
    ["Climate Technology", "Social Impact"], ["Product Strategy", "Product Discovery"], ["React", "Prototyping"],
    ["Application Security", "Cybersecurity"], ["Recommendation Systems", "Network Science"],
  ];

  for (const [index, title] of titles.entries()) {
    const creatorId = userIds[(index + 6) % userIds.length];
    if (!creatorId) continue;
    const opportunity = await prisma.opportunity.create({
      data: {
        creatorId,
        type: types[index % types.length] ?? OpportunityType.COLLABORATION,
        title,
        slug: `${slugify(title)}-${index + 1}`,
        description: `${title}. This is a concrete, scoped opportunity for someone who values thoughtful collaboration and clear outcomes.`,
        budgetMin: index % 3 === 0 ? 500 : undefined,
        budgetMax: index % 3 === 0 ? 2000 : undefined,
        currency: index % 3 === 0 ? "USD" : undefined,
        deadline: daysFromSeed(14 + index * 2),
        location: index % 4 === 0 ? "Bengaluru" : undefined,
        remote: index % 4 !== 0,
        status: OpportunityStatus.OPEN,
        skills: {
          create: (opportunitySkills[index] ?? []).map((name, skillIndex) => ({
            skillId: mustGet(skillByName, name, "opportunity skill"),
            required: skillIndex === 0,
            weight: skillIndex === 0 ? 3 : 2,
          })),
        },
      },
    });
    opportunityIds.push(opportunity.id);
  }

  return opportunityIds;
}

async function seedConnections(userIds: readonly string[]): Promise<void> {
  const pairs = [
    [1, 3], [4, 5], [7, 9], [8, 12], [10, 13], [11, 17], [14, 18], [15, 22],
    [16, 24], [19, 25], [20, 28], [21, 30], [23, 31], [26, 33], [27, 35], [29, 38],
    [32, 40], [34, 43], [36, 45], [37, 47], [39, 50], [41, 52], [42, 54], [44, 55],
  ] as const;

  for (const [index, [leftIndex, rightIndex]] of pairs.entries()) {
    const userAId = userIds[leftIndex];
    const userBId = userIds[rightIndex];
    if (!userAId || !userBId) continue;
    const request = await prisma.connectionRequest.create({
      data: {
        senderId: userAId,
        receiverId: userBId,
        relationshipType: index % 2 === 0 ? RelationshipType.COLLABORATION : RelationshipType.MENTORSHIP,
        reason: "Kinlume found complementary experience and a useful shared objective.",
        commonGround: "Both care about building useful, human-centered technology.",
        message: "I would enjoy comparing notes and seeing where we can help each other.",
        status: ConnectionRequestStatus.ACCEPTED,
        respondedAt: daysFromSeed(-35 + index),
        createdAt: daysFromSeed(-37 + index),
      },
    });
    const connection = await prisma.connection.create({
      data: {
        userAId,
        userBId,
        requestId: request.id,
        relationshipType: index % 2 === 0 ? RelationshipType.COLLABORATION : RelationshipType.MENTORSHIP,
        introduction: "Kinlume introduced you because one person's current need aligns with the other's practical experience.",
        connectedAt: daysFromSeed(-35 + index),
        relationship: {
          create: {
            userAId,
            userBId,
            relationshipType: index % 2 === 0 ? RelationshipType.COLLABORATION : RelationshipType.MENTORSHIP,
            introductionReason: "Complementary skills, compatible timing, and a shared interest.",
            interactionCount: 2 + (index % 8),
            lastInteractionAt: daysFromSeed(-(index % 20)),
            positiveFeedback: index % 3 === 0 ? 1 : 0,
          },
        },
        conversation: {
          create: {
            lastMessageAt: daysFromSeed(-(index % 20)),
            participants: { create: [{ userId: userAId }, { userId: userBId }] },
            messages: {
              create: [
                {
                  senderId: userAId,
                  body: "The introduction made sense. Would you be open to a short call next week?",
                  sanitizedBody: "The introduction made sense. Would you be open to a short call next week?",
                },
                {
                  senderId: userBId,
                  body: "Yes — I can share what I have learned and would like to hear what you are building.",
                  sanitizedBody: "Yes — I can share what I have learned and would like to hear what you are building.",
                },
              ],
            },
          },
        },
      },
    });
    if (index % 3 === 0) {
      await prisma.connectionFeedback.create({
        data: {
          connectionId: connection.id,
          userId: userAId,
          rating: index % 6 === 0 ? FeedbackRating.EXTREMELY_USEFUL : FeedbackRating.USEFUL,
          reason: "We exchanged practical advice and agreed on a useful next step.",
        },
      });
    }
  }
}

async function seedMatches(userIds: readonly string[]): Promise<void> {
  const recommendationDate = new Date("2026-08-30T00:00:00.000Z");
  for (const [index, userId] of userIds.entries()) {
    const candidateId = index === 0 ? userIds[2] : userIds[(index + 7) % userIds.length];
    if (!candidateId || candidateId === userId) continue;
    const score = index === 0 ? 93 : 72 + (index % 21);
    await prisma.match.create({
      data: {
        userId,
        candidateId,
        score,
        breakdown: {
          goalCompatibility: index === 0 ? 0.95 : 0.78,
          complementarySkills: index === 0 ? 1 : 0.8,
          sharedInterests: 0.82,
          intentCompatibility: 0.9,
          timingCompatibility: 0.8,
          communicationCompatibility: 0.85,
          reciprocity: index === 0 ? 1 : 0.76,
          geography: index === 0 ? 1 : 0.6,
          serendipity: 0.72,
        },
        explanation: index === 0
          ? "Sarah is seeking a technical founding partner while your highest-priority need is product design. You are both validating AI products now and prefer focused online collaboration."
          : "Kinlume found a strong combination of compatible goals, useful complementary experience, and shared timing.",
        sharedObjective: index === 0 ? "Validate and launch a thoughtful AI product" : "Build something useful with the right collaborator",
        complementaryValue: index === 0 ? "You bring product direction; Sarah brings product design and research." : "Each person can contribute something the other currently needs.",
        potentialOutcome: index === 0 ? "A focused discovery sprint could test whether you make a strong founding team." : "A short conversation may unlock a practical collaboration.",
        suggestedNextStep: "Exchange a focused 20-minute introduction about the current objective.",
        algorithmVersion: "deterministic-v1",
        status: MatchStatus.SHOWN,
        recommendationDate,
        shownAt: SEED_NOW,
      },
    });
  }
}

async function seedCirclesAndEvents(userIds: readonly string[]): Promise<void> {
  const circleSeeds = [
    ["Bengaluru AI Builders", "AI & Engineering"], ["Designing Humane Tools", "Design"],
    ["First-Time Founders", "Entrepreneurship"], ["Engineering Leadership Guild", "Leadership"],
    ["Climate Tech Commons", "Climate"], ["Open Source Maintainers India", "Open Source"],
    ["Creator Engineers", "Creator Economy"], ["Women Building the Future", "Community"],
    ["Accessible Product Collective", "Accessibility"], ["Meaningful Work Lab", "Future of Work"],
  ] as const;
  const circleIds: string[] = [];

  for (const [index, [name, category]] of circleSeeds.entries()) {
    const creatorId = userIds[(index + 3) % userIds.length];
    if (!creatorId) continue;
    const memberIds = [creatorId, userIds[(index + 10) % userIds.length], userIds[(index + 20) % userIds.length]].filter(
      (value): value is string => Boolean(value),
    );
    const circle = await prisma.circle.create({
      data: {
        creatorId,
        name,
        slug: slugify(name),
        description: `A focused Circle for people who want to learn, contribute, and meet collaborators around ${category.toLowerCase()}.`,
        category,
        rules: "Be specific, generous, and respectful. Share context before asking for help. No unsolicited promotion.",
        visibility: index === 7 ? CircleVisibility.INVITE_ONLY : CircleVisibility.PUBLIC,
        tags: [slugify(category), "collaboration", "peer-learning"],
        memberCount: memberIds.length,
        members: {
          create: memberIds.map((userId, memberIndex) => ({
            userId,
            role: memberIndex === 0 ? CircleMemberRole.OWNER : CircleMemberRole.MEMBER,
            status: CircleMemberStatus.ACTIVE,
          })),
        },
        posts: {
          create: {
            authorId: creatorId,
            type: PostType.QUESTION,
            title: "What are you building, and what is the one missing perspective?",
            body: "Introduce your current objective and name one kind of person who could change your approach.",
            sanitizedBody: "Introduce your current objective and name one kind of person who could change your approach.",
          },
        },
      },
    });
    circleIds.push(circle.id);
  }

  const eventNames = [
    "AI Builder Match Night", "Design Critique Without Ego", "Founder Problem-Swap Breakfast",
    "Engineering Mentors Office Hours", "Climate Data Collaboration Sprint", "Open Source First Contribution",
    "Creators Who Code Salon", "Inclusive Leadership Roundtable", "Accessibility Testing Lab",
    "Meaningful Careers Peer Session",
  ];
  for (const [index, title] of eventNames.entries()) {
    const organizerId = userIds[(index + 8) % userIds.length];
    if (!organizerId) continue;
    const attendees = [organizerId, userIds[(index + 16) % userIds.length], userIds[(index + 26) % userIds.length]].filter(
      (value): value is string => Boolean(value),
    );
    await prisma.event.create({
      data: {
        organizerId,
        circleId: circleIds[index],
        title,
        slug: slugify(title),
        description: "A small, facilitated gathering designed to produce useful conversations rather than passive networking.",
        startsAt: daysFromSeed(3 + index * 4, 12 + (index % 6)),
        endsAt: daysFromSeed(3 + index * 4, 14 + (index % 6)),
        timezone: index < 7 ? "Asia/Kolkata" : "UTC",
        location: index % 3 === 0 ? "Bengaluru — venue shared after RSVP" : undefined,
        meetingUrl: index % 3 !== 0 ? "https://meet.example.test/nexus-demo" : undefined,
        mode: index % 3 === 0 ? EventMode.OFFLINE : EventMode.ONLINE,
        capacity: 24 + index * 4,
        tags: ["curated-connections", slugify(circleSeeds[index]?.[1] ?? "community")],
        attendees: {
          create: attendees.map((userId, attendeeIndex) => ({
            userId,
            status: attendeeIndex === 2 ? AttendanceStatus.WAITLISTED : AttendanceStatus.RSVP,
          })),
        },
      },
    });
  }
}

async function seedConnectedFeatures(
  userIds: readonly string[],
  opportunityIds: readonly string[],
): Promise<void> {
  const founderId = userIds[0];
  const engineerId = userIds[1];
  const designerId = userIds[2];
  const mentorId = userIds[3];
  const recruiterId = userIds[4];
  const adminId = userIds[6];
  if (!founderId || !engineerId || !designerId || !mentorId || !recruiterId || !adminId) return;

  await prisma.connectionRequest.create({
    data: {
      senderId: engineerId,
      receiverId: mentorId,
      relationshipType: RelationshipType.MENTORSHIP,
      reason: "I am growing into system design ownership and value Priya's experience developing engineering leaders.",
      commonGround: "Both care about reliable systems and thoughtful technical leadership.",
      message: "Would you be open to a short conversation about moving from delivery to architecture ownership?",
      status: ConnectionRequestStatus.PENDING,
    },
  });
  await prisma.notification.createMany({
    data: [
      { userId: mentorId, actorId: engineerId, type: "CONNECTION_REQUEST", title: "Dev wants to connect", body: "Dev is seeking engineering leadership mentorship.", actionUrl: "/matches" },
      { userId: founderId, actorId: designerId, type: "NEW_MATCH", title: "Today's Kinlume: Sarah", body: "A 93% match with complementary product design experience.", actionUrl: "/matches/today" },
    ],
  });

  if (opportunityIds[0] && opportunityIds[4]) {
    await prisma.opportunityApplication.createMany({
      data: [
        { opportunityId: opportunityIds[0], userId: designerId, message: "This aligns closely with my current search for a technically ambitious education product." },
        { opportunityId: opportunityIds[4], userId: engineerId, message: "I can contribute a focused architecture review and operational checklist." },
      ],
    });
    await prisma.opportunitySave.create({ data: { opportunityId: opportunityIds[0], userId: founderId } });
  }

  await prisma.constellation.create({
    data: {
      creatorId: founderId,
      objective: "Build and validate an AI education product for early-career engineers",
      generatedReason: "This team combines product direction, backend engineering, product design, and learning mentorship while preserving strong intent and communication compatibility.",
      compatibility: 89,
      startDate: daysFromSeed(7),
      endDate: daysFromSeed(37),
      members: {
        create: [
          { userId: founderId, role: "Product", selectionReason: "Owns the problem definition and customer discovery.", compatibility: 94, status: "ACCEPTED", joinedAt: SEED_NOW },
          { userId: engineerId, role: "Engineering", selectionReason: "Brings reliable backend and systems experience.", compatibility: 91, status: "INVITED", invitedAt: SEED_NOW },
          { userId: designerId, role: "Design", selectionReason: "Adds product design and research depth the team needs.", compatibility: 93, status: "INVITED", invitedAt: SEED_NOW },
          { userId: mentorId, role: "Domain mentor", selectionReason: "Understands how early-career engineers learn and grow.", compatibility: 84, status: "PROPOSED" },
        ],
      },
      tasks: {
        create: [
          { creatorId: founderId, assigneeId: founderId, title: "Write the riskiest learning hypothesis", description: "Name the behavior this product must change." },
          { creatorId: founderId, assigneeId: designerId, title: "Plan five learner interviews", description: "Recruit across different experience levels." },
        ],
      },
    },
  });

  const journeyUsers = userIds.slice(0, 12);
  for (const [index, userId] of journeyUsers.entries()) {
    const journey = await prisma.journey.create({
      data: {
        userId,
        type: [JourneyType.STARTUP, JourneyType.LEARNING, JourneyType.CAREER, JourneyType.PROJECT][index % 4] ?? JourneyType.OTHER,
        title: index === 0 ? "Building Kinlume in public" : `A focused learning journey ${index + 1}`,
        slug: index === 0 ? "building-nexus-in-public" : `focused-learning-journey-${index + 1}`,
        description: "Documenting decisions, progress, uncertainty, and the people who helped move the work forward.",
        posts: {
          create: {
            authorId: userId,
            body: "This week I replaced a broad goal with one concrete experiment and found the right person to review it.",
            sanitizedBody: "This week I replaced a broad goal with one concrete experiment and found the right person to review it.",
            progress: 20 + index * 5,
          },
        },
      },
    });
    if (userIds[index + 15]) {
      await prisma.journeyFollower.create({ data: { journeyId: journey.id, userId: userIds[index + 15] as string } });
    }
  }

  await prisma.report.create({
    data: {
      reporterId: recruiterId,
      reportedUserId: userIds[40],
      targetType: "USER",
      targetId: userIds[40] ?? "missing",
      reason: "SPAM",
      details: "Repeated unsolicited opportunity messages after a decline.",
    },
  });
  await prisma.block.create({
    data: { blockerId: recruiterId, blockedId: userIds[40] ?? founderId, reason: "Unwanted repeated outreach" },
  });
  await prisma.reputationSignal.createMany({
    data: [
      { userId: engineerId, actorId: mentorId, category: ReputationCategory.ENGINEERING, type: ReputationSignalType.VERIFIED_SKILL, points: 4 },
      { userId: designerId, actorId: founderId, category: ReputationCategory.DESIGN, type: ReputationSignalType.POSITIVE_CONNECTION_FEEDBACK, points: 4 },
      { userId: mentorId, actorId: engineerId, category: ReputationCategory.MENTORING, type: ReputationSignalType.EXPERT_ANSWER, points: 3 },
    ],
  });

  await prisma.usageRecord.createMany({
    data: [
      { userId: founderId, type: "DAILY_DISCOVERY", windowStart: new Date("2026-08-30T00:00:00.000Z"), windowEnd: new Date("2026-08-31T00:00:00.000Z"), quantity: 1 },
      { userId: founderId, type: "AI_QUERY", windowStart: new Date("2026-08-01T00:00:00.000Z"), windowEnd: new Date("2026-09-01T00:00:00.000Z"), quantity: 3 },
    ],
  });

  const prompt = await prisma.aIPromptVersion.findFirstOrThrow({ where: { category: AIPromptCategory.MATCH_EXPLANATION } });
  await prisma.aIRequest.create({
    data: {
      userId: founderId,
      promptVersionId: prompt.id,
      provider: AIProviderType.MOCK,
      model: "nexus-deterministic-v1",
      status: "SUCCEEDED",
      inputHash: "demo-founder-sarah-match",
      output: { score: 93, groundedUserIds: [founderId, designerId] },
      latencyMs: 4,
      usedFallback: false,
      completedAt: SEED_NOW,
    },
  });

  await prisma.referral.create({
    data: {
      inviterId: founderId,
      recipientId: engineerId,
      code: "NEXUS-ARAVIND-001",
      status: "REWARDED",
      rewardType: "EXTRA_DISCOVERIES",
      registeredAt: daysFromSeed(-60),
      onboardedAt: daysFromSeed(-59),
      activatedAt: daysFromSeed(-55),
      rewardedAt: daysFromSeed(-55),
    },
  });
  await prisma.user.update({ where: { id: engineerId }, data: { referredById: founderId } });

  await prisma.analyticsEvent.createMany({
    data: userIds.flatMap((userId, index) => [
      { userId, type: AnalyticsEventType.USER_SIGNED_UP, metadata: { seed: true, cohort: "demo" }, createdAt: daysFromSeed(-60 + (index % 30)) },
      { userId, type: AnalyticsEventType.ONBOARDING_COMPLETED, metadata: { seed: true }, createdAt: daysFromSeed(-59 + (index % 30)) },
      { userId, type: AnalyticsEventType.DISCOVERY_VIEWED, metadata: { seed: true }, createdAt: daysFromSeed(-(index % 7)) },
    ]),
  });
}

async function main(): Promise<void> {
  if (!process.argv.includes("--confirm-demo-data")) {
    throw new Error("Demo seeding deletes existing application data. Re-run with --confirm-demo-data only against a disposable development database.");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("Demo seeding is disabled when NODE_ENV=production.");
  }

  console.info("Seeding Kinlume deterministic demo community...");
  await clearSeedData();
  await seedLaunchAccess();
  const catalogSummary = await seedCatalogs();
  const userIdByEmail = await seedUsers();
  await seedAnonymousMatchEvidence(userIdByEmail);
  const users = await prisma.user.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  const userIds = users.map(({ id }) => id);
  const opportunityIds = await seedProjectsAndOpportunities(userIds);
  await seedConnections(userIds);
  await seedMatches(userIds);
  await seedCirclesAndEvents(userIds);
  await seedConnectedFeatures(userIds, opportunityIds);

  const counts = {
    users: await prisma.user.count(),
    goals: catalogSummary.goals.length,
    userGoals: await prisma.userGoal.count(),
    skills: catalogSummary.skills.length,
    userSkills: await prisma.userSkill.count(),
    interests: await prisma.interest.count(),
    needs: await prisma.userNeed.count(),
    offers: await prisma.userOffer.count(),
    opportunities: await prisma.opportunity.count(),
    circles: await prisma.circle.count(),
    events: await prisma.event.count(),
    connections: await prisma.connection.count(),
    matches: await prisma.match.count(),
  };

  console.info("Kinlume seed complete", counts);
  console.info("Development-only demo accounts were created. Credentials are documented in the local-development README.");
}

main()
  .catch((error: unknown) => {
    console.error("Kinlume seed failed", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
