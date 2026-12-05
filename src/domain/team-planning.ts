import { normalizeMatchText } from "./matching";

export type TeamPlan = {
  objective: string;
  roles: { role: string; rationale: string; requiredSkills: string[] }[];
  gaps: string[];
};

const SKILLS = {
  engineering: ["TypeScript", "JavaScript", "Java", "Python", "Go", "Rust", "C", "C++", "C#", ".NET", "Kotlin", "Swift", "React", "Next.js", "Node.js", "Vue", "Angular", "Django", "FastAPI", "Spring Boot", "PostgreSQL", "MySQL", "Redis", "Docker", "Kubernetes", "AWS", "Azure", "Google Cloud", "HTML", "CSS", "Software engineering", "Systems design", "Software testing"],
  data: ["Machine learning", "Artificial intelligence", "Data analysis", "Data science", "Statistics", "SQL"],
  design: ["Product design", "UX research", "UX design", "UI design", "Figma", "Prototyping", "Graphic design", "Illustration"],
  product: ["Product strategy", "Product management", "User research", "Business strategy"],
  business: ["Marketing", "Sales", "Fundraising", "Go-to-market", "Finance", "Accounting", "Operations"],
  event: ["Event planning", "Community management", "Facilitation", "Public speaking"],
  creative: ["Writing", "Copywriting", "Editing", "Photography", "Videography", "Video editing", "Video production", "Animation", "Music production", "Audio editing"],
  domain: ["Agronomy", "Instructional design", "Supply chain management", "Renewable energy", "Marine biology"],
} as const;

type SkillGroup = keyof typeof SKILLS;

function affirmativeObjective(objective: string) {
  // Conservatively discard explicitly negated clauses rather than attributing
  // an excluded technology to the plan. Scope inference is not a language model.
  return objective.split(/[,;\n]|\.(?=\s|$)|\bbut\b/iu).filter((clause) => !/\b(?:no|not|never|without|avoid|excluding|cannot|can['’]t|don['’]t)\b/iu.test(clause)).join(" ");
}

function mentionedSkills(objective: string) {
  const positive = affirmativeObjective(objective);
  const tokens = new Set(normalizeMatchText(positive).split(" ").filter(Boolean));
  return Object.fromEntries(Object.entries(SKILLS).map(([group, skills]) => [group, skills.filter((skill) => {
    // "Go to market" is not a request for the Go programming language.
    if (skill === "Go") return /\b(?:golang|go\s+(?:language|programming)|(?:learn|study|practice|using|with|in)\s+go\b)/iu.test(positive) || positive.trim().toLowerCase() === "go";
    const required = normalizeMatchText(skill).split(" ").filter(Boolean);
    return required.length > 0 && required.every((token) => tokens.has(token));
  })])) as Record<SkillGroup, string[]>;
}

function addRole(plan: TeamPlan, role: string, rationale: string, requiredSkills: readonly string[]) {
  if (plan.roles.length >= 8) return;
  plan.roles.push({ role, rationale, requiredSkills: [...new Set(requiredSkills)].slice(0, 8) });
}

/** A conservative, inspectable fallback: proposes roles, never invents people. */
export function planTeamForObjective(objective: string): TeamPlan {
  const skills = mentionedSkills(objective);
  const text = affirmativeObjective(objective).toLowerCase();
  const plan: TeamPlan = {
    objective,
    roles: [],
    gaps: ["Rule-based draft, not verified expertise. Confirm the role assumptions, public skills, availability, and mutual interest before inviting anyone."],
  };
  const software = /\b(?:software|app|application|platform|saas|api|website|mvp|web|mobile)\b/iu.exec(text);
  const venture = /\b(?:startup|start-up|business|company|venture)\b/iu.test(text);
  const learning = /\b(?:learn|study|practice|upskill|tutoring|mentorship|mentoring|find\s+(?:a\s+)?mentor)\b/iu.exec(text);
  const event = /\b(?:organize|organise|host|run|plan)\b.{0,60}\b(?:event|meetup|workshop|conference|festival|community)\b/iu.exec(text);
  const learningFirst = learning && (!software || learning.index < software.index);
  const eventFirst = event && (!software || event.index < software.index);
  const subjectSkills = [...skills.engineering, ...skills.data, ...skills.design, ...skills.product, ...skills.business, ...skills.creative, ...skills.domain];

  if (learningFirst && (!eventFirst || learning.index < event.index)) {
    addRole(plan, "Subject mentor", "Helps define a learning path and reviews exercises in the stated subject.", subjectSkills.length ? [...subjectSkills.slice(0, 7), "Mentoring"] : []);
    addRole(plan, "Practice partner", "Works through exercises and provides reciprocal accountability.", subjectSkills);
    if (!subjectSkills.length) plan.gaps.push("Specify the subject or skills you want to learn before selecting a mentor or practice partner.");
    plan.gaps.push("Confirm your starting level, learning outcome, and practice schedule.");
  } else if (eventFirst || (!software && /\b(?:event|meetup|workshop|conference|festival|community)\b/iu.test(text))) {
    addRole(plan, "Event coordinator", "Turns the stated gathering into an achievable schedule and logistics plan.", ["Event planning"]);
    addRole(plan, "Community facilitator", "Supports participation, clear expectations, and a welcoming discussion.", skills.event.length ? skills.event : ["Community management", "Facilitation"]);
    if (subjectSkills.length) addRole(plan, "Subject session contributor", "Contributes to sessions using the skills explicitly named in the objective.", subjectSkills);
    plan.gaps.push("Confirm the audience, venue or online format, budget, accessibility needs, and date.");
  } else if (software || venture || skills.engineering.length || skills.data.length) {
    addRole(plan, venture && !software ? "Venture lead" : "Product lead", "Defines a small outcome and tests its value with the intended users.", skills.product.length ? skills.product : ["Product strategy", "User research"]);
    if (software || skills.engineering.length || skills.data.length) {
      addRole(plan, "Engineering lead", "Plans implementation around the stated technical requirements; confirm depth and delivery experience.", skills.engineering.length ? skills.engineering : ["Software engineering"]);
      addRole(plan, "Design lead", "Shapes a useful, accessible experience and tests the proposed interactions.", skills.design.length ? skills.design : ["Product design", "Prototyping"]);
      if (!skills.engineering.length) plan.gaps.push("Confirm the technical stack and constraints before treating engineering coverage as complete.");
      if (skills.data.length) addRole(plan, "Data contributor", "Assesses the explicitly requested data methods and how their output will be evaluated.", skills.data);
    } else {
      addRole(plan, "Operations lead", "Plans practical delivery for the stated venture without assuming it needs software.", ["Operations"]);
    }
    if (venture || skills.business.length) addRole(plan, "Customer development lead", "Tests the initial audience, customer needs, and a sustainable route to market.", skills.business.length ? skills.business : ["Marketing", "Sales"]);
    if (skills.domain.length) addRole(plan, "Subject adviser", "Reviews the problem using the domain skills explicitly requested; qualifications still need confirmation.", skills.domain);
    plan.gaps.push("Confirm the first deliverable, intended users, budget, and timeline.");
  } else if (/\b(?:publish|newsletter|blog|podcast|video|film|book|article|content|creative|music|photography|art|design)\b/iu.test(text) || skills.creative.length || skills.design.length) {
    const video = /\b(?:video|film)\b/iu.test(text);
    const audio = /\b(?:podcast|audio|music)\b/iu.test(text);
    const visual = /\b(?:photography|illustration|art|design)\b/iu.test(text);
    const craft = skills.creative.length ? skills.creative : skills.design.length ? skills.design : video ? ["Video production"] : audio ? ["Audio editing"] : visual ? ["Graphic design"] : ["Writing"];
    addRole(plan, "Creative contributor", "Creates the first artifact in the requested medium and subject.", craft);
    addRole(plan, "Editorial reviewer", "Reviews clarity, quality, and audience fit before publication.", video ? ["Video editing"] : audio ? ["Audio editing"] : visual ? ["Graphic design"] : ["Editing"]);
    if (/\b(?:launch|publish|audience|promote|distribution)\b/iu.test(text)) addRole(plan, "Distribution contributor", "Plans how the finished work will reach its intended audience.", skills.business.length ? skills.business : ["Marketing"]);
    plan.gaps.push("Confirm the creative brief, intended audience, publishing format, and ownership expectations.");
  } else {
    addRole(plan, "Objective owner", "Clarifies the concrete outcome and what success would look like before recruiting.", []);
    addRole(plan, "Scoped contributor", "Contributes once the deliverable and required skills are explicit.", subjectSkills);
    plan.gaps.push("Clarify the deliverable, audience, required skills, and timeline. This objective does not yet support a reliable team recommendation.");
  }
  return plan;
}
