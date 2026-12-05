import { normalizeMatchText, textSimilarity } from "@/domain/matching";

export const TEAM_ASSIGNMENT_VERSION = "grounded-assignment-v2";
export const MAX_TEAM_ROLES = 8;
export const MAX_TEAM_CANDIDATES = 100;
export const MINIMUM_ROLE_COVERAGE = 0.5;
export const MINIMUM_SKILL_EVIDENCE = 0.8;

export type TeamRoleRequirement = {
  role: string;
  rationale: string;
  requiredSkills: readonly string[];
};

/** Only pass skills from the authorized PUBLIC candidate projection. */
export type TeamAssignmentCandidate = {
  id: string;
  skills: readonly string[];
  compatibility: number;
};

export type RoleAssignment = {
  roleIndex: number;
  candidateId: string | null;
  roleFit: number | null;
  compatibility: number | null;
  matchedSkills: string[];
  missingSkills: string[];
  skillEvidence: Array<{ requiredSkill: string; publicSkill: string }>;
};

type Evidence = Pick<RoleAssignment, "roleFit" | "matchedSkills" | "missingSkills" | "skillEvidence">;
type AssignmentState = { assignments: Array<RoleAssignment | null>; roleFit: number; compatibility: number };

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function distinctSkills(skills: readonly string[], limit: number): string[] {
  const labels = [...skills].filter((skill) => typeof skill === "string" && skill.trim())
    .map((skill) => skill.trim().slice(0, 160))
    .sort(compareText);
  const unique = new Map<string, string>();
  for (const skill of labels) {
    const key = normalizeMatchText(skill);
    if (key && !unique.has(key)) unique.set(key, skill);
  }
  return [...unique.values()].slice(0, limit);
}

function roleEvidence(requiredSkills: readonly string[], publicSkills: readonly string[]): Evidence {
  const requirements = distinctSkills(requiredSkills, 8);
  const skills = distinctSkills(publicSkills, 30);
  const skillEvidence: RoleAssignment["skillEvidence"] = [];
  for (const requiredSkill of requirements) {
    const best = skills.map((publicSkill) => ({ publicSkill, similarity: textSimilarity(requiredSkill, publicSkill) }))
      .filter(({ similarity }) => similarity >= MINIMUM_SKILL_EVIDENCE)
      .sort((left, right) => right.similarity - left.similarity || compareText(left.publicSkill, right.publicSkill))[0];
    if (best) skillEvidence.push({ requiredSkill, publicSkill: best.publicSkill });
  }
  const matchedSkills = skillEvidence.map(({ requiredSkill }) => requiredSkill);
  const missingSkills = requirements.filter((skill) => !matchedSkills.includes(skill));
  const coverage = requirements.length ? skillEvidence.length / requirements.length : 0;
  return {
    roleFit: coverage >= MINIMUM_ROLE_COVERAGE && skillEvidence.length ? Math.round(coverage * 100) : null,
    matchedSkills,
    missingSkills,
    skillEvidence,
  };
}

function boundedCompatibility(value: number): number {
  return Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : 0;
}

function betterState(candidate: AssignmentState, current: AssignmentState | undefined): boolean {
  if (!current) return true;
  if (candidate.roleFit !== current.roleFit) return candidate.roleFit > current.roleFit;
  if (candidate.compatibility !== current.compatibility) return candidate.compatibility > current.compatibility;
  for (let index = 0; index < candidate.assignments.length; index += 1) {
    const left = candidate.assignments[index]?.candidateId;
    const right = current.assignments[index]?.candidateId;
    if (left === right) continue;
    if (left === null || left === undefined) return false;
    if (right === null || right === undefined) return true;
    return compareText(left, right) < 0;
  }
  return false;
}

/**
 * Exact, deterministic assignment over at most 8 roles / 100 real people.
 * Optimize filled roles, then total required-skill coverage, then compatibility.
 * A role-mask dynamic program avoids greedy scarcity failures in O(C * R * 2^R).
 * General compatibility never qualifies an otherwise ungrounded candidate.
 */
export function assignTeamRoles(
  roles: readonly TeamRoleRequirement[],
  candidates: readonly TeamAssignmentCandidate[],
): RoleAssignment[] {
  if (roles.length > MAX_TEAM_ROLES) throw new RangeError(`A team supports at most ${MAX_TEAM_ROLES} roles`);
  if (!roles.length) return [];

  // Repeated match records must never allow one person to occupy two roles.
  // Keep one deterministic snapshot, rather than unioning potentially stale skills.
  const unique = new Map<string, TeamAssignmentCandidate>();
  const canonicalCandidates = candidates.filter(({ id }) => typeof id === "string" && id.trim()).map((candidate) => ({
    id: candidate.id,
    skills: distinctSkills(candidate.skills, 30),
    compatibility: boundedCompatibility(candidate.compatibility),
  })).sort((left, right) => compareText(left.id, right.id) || right.compatibility - left.compatibility
    || compareText(JSON.stringify(left.skills), JSON.stringify(right.skills)));
  for (const candidate of canonicalCandidates) if (!unique.has(candidate.id)) unique.set(candidate.id, candidate);
  if (unique.size > MAX_TEAM_CANDIDATES) throw new RangeError(`A team supports at most ${MAX_TEAM_CANDIDATES} candidate profiles`);

  let states = new Map<number, AssignmentState>([[0, { assignments: roles.map(() => null), roleFit: 0, compatibility: 0 }]]);
  for (const candidate of unique.values()) {
    const evidence = roles.map(({ requiredSkills }) => roleEvidence(requiredSkills, candidate.skills));
    const next = new Map(states);
    for (const [mask, state] of states) {
      for (let roleIndex = 0; roleIndex < roles.length; roleIndex += 1) {
        const bit = 1 << roleIndex;
        const fit = evidence[roleIndex]!;
        if ((mask & bit) || fit.roleFit === null) continue;
        const assignments = [...state.assignments];
        assignments[roleIndex] = { roleIndex, candidateId: candidate.id, compatibility: candidate.compatibility, ...fit };
        const updated = { assignments, roleFit: state.roleFit + fit.roleFit, compatibility: state.compatibility + candidate.compatibility };
        if (betterState(updated, next.get(mask | bit))) next.set(mask | bit, updated);
      }
    }
    states = next;
  }

  let best = states.get(0)!;
  let filled = 0;
  for (const state of states.values()) {
    const count = state.assignments.filter(Boolean).length;
    if (count > filled || (count === filled && betterState(state, best))) {
      best = state;
      filled = count;
    }
  }
  return roles.map(({ requiredSkills }, roleIndex) => best.assignments[roleIndex] ?? {
    roleIndex,
    candidateId: null,
    roleFit: null,
    compatibility: null,
    matchedSkills: [],
    missingSkills: distinctSkills(requiredSkills, 8),
    skillEvidence: [],
  });
}
