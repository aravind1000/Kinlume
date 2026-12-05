import { describe, expect, it } from "vitest";
import {
  assignTeamRoles,
  MAX_TEAM_CANDIDATES,
  MAX_TEAM_ROLES,
  type TeamAssignmentCandidate,
  type TeamRoleRequirement,
} from "@/domain/team-assignment";

const role = (name: string, requiredSkills: string[]): TeamRoleRequirement => ({ role: name, rationale: `Deliver ${name}`, requiredSkills });
const person = (id: string, skills: string[], compatibility = 50): TeamAssignmentCandidate => ({ id, skills, compatibility });

describe("grounded global team assignment", () => {
  it("reserves a scarce multi-skilled person for the role no other candidate can fill", () => {
    const result = assignTeamRoles([role("Product", ["Product strategy"]), role("Research", ["User research"])], [
      person("generalist", ["Product strategy", "User research"], 99),
      person("product-specialist", ["Product strategy"], 70),
    ]);
    expect(result.map(({ candidateId }) => candidateId)).toEqual(["product-specialist", "generalist"]);
    expect(result.every(({ roleFit }) => roleFit === 100)).toBe(true);
  });

  it("never fills a role using compatibility without actual required-skill evidence", () => {
    expect(assignTeamRoles([role("Engineering", ["Software engineering"])], [person("popular", ["Marketing"], 100)])[0])
      .toMatchObject({ candidateId: null, roleFit: null, compatibility: null, matchedSkills: [], missingSkills: ["Software engineering"] });
  });

  it("requires at least half of the distinct role requirements and reports partial gaps", () => {
    const result = assignTeamRoles([role("Product", ["Product strategy", "User research"])], [person("strategist", ["Product strategy"], 94)])[0]!;
    expect(result).toMatchObject({ candidateId: "strategist", roleFit: 50, compatibility: 94, matchedSkills: ["Product strategy"], missingSkills: ["User research"] });
    expect(result.skillEvidence).toEqual([{ requiredSkill: "Product strategy", publicSkill: "Product strategy" }]);
    expect(assignTeamRoles([role("Product", ["Product strategy", "User research", "Analytics"])], [person("strategist", ["Product strategy"], 94)])[0]?.candidateId).toBeNull();
  });

  it("uses skill coverage before popularity when both candidates can fill a role", () => {
    const result = assignTeamRoles([role("Product", ["Product strategy", "User research"])], [
      person("popular", ["Product strategy"], 100), person("qualified", ["Product strategy", "User research"], 30),
    ]);
    expect(result[0]).toMatchObject({ candidateId: "qualified", roleFit: 100, compatibility: 30 });
  });

  it("fills more grounded roles before optimizing individual compatibility", () => {
    const result = assignTeamRoles([role("Delivery", ["Java", "Systems design"]), role("Security", ["Security"])], [
      person("generalist", ["Java", "Systems design", "Security"], 100), person("java-specialist", ["Java"], 10),
    ]);
    expect(result.map(({ candidateId }) => candidateId)).toEqual(["java-specialist", "generalist"]);
    expect(result[0]?.roleFit).toBe(50);
  });

  it("deduplicates repeated person records without assigning anyone twice", () => {
    const candidates = [person("same-person", ["Java", "Security"]), person("same-person", ["Java", "Security"])];
    const result = assignTeamRoles([role("Engineering", ["Java"]), role("Security", ["Security"])], candidates);
    expect(result.filter(({ candidateId }) => candidateId === "same-person")).toHaveLength(1);
    expect(result.filter(({ candidateId }) => candidateId === null)).toHaveLength(1);
  });

  it("does not union inconsistent duplicate snapshots into invented qualifications", () => {
    const candidates = [person("same-person", ["Java"], 60), person("same-person", ["Security"], 70)];
    const result = assignTeamRoles([role("Secure engineering", ["Java", "Security", "Systems design"])], candidates);
    expect(result[0]?.candidateId).toBeNull();
    expect(assignTeamRoles([role("Secure engineering", ["Java", "Security", "Systems design"])], [...candidates].reverse())).toEqual(result);
  });

  it("makes stable choices for ties regardless of input candidate order", () => {
    const roles = [role("Backend", ["Java"]), role("API", ["Java"])];
    const candidates = [person("b", ["Java"]), person("a", ["Java"]), person("c", ["Java"])];
    const result = assignTeamRoles(roles, candidates);
    expect(result.map(({ candidateId }) => candidateId)).toEqual(["a", "b"]);
    expect(assignTeamRoles(roles, [...candidates].reverse())).toEqual(result);
  });

  it("keeps Java, JavaScript, C++, C#, and generic engineering distinct", () => {
    for (const [requiredSkill, otherSkill] of [["Java", "JavaScript"], ["C++", "C#"], ["C#", "C++"], ["Software engineering", "Mechanical engineering"], ["Product design", "Product strategy"]]) {
      expect(assignTeamRoles([role("Specialist", [requiredSkill!])], [person("other", [otherSkill!], 100)])[0]?.candidateId).toBeNull();
    }
  });

  it("recognizes reviewed aliases while preserving the actual public evidence label", () => {
    const result = assignTeamRoles([role("Web", ["React", "JavaScript"])], [person("web", ["React.js", "JS"])])[0]!;
    expect(result).toMatchObject({ candidateId: "web", roleFit: 100, missingSkills: [] });
    expect(result.skillEvidence).toEqual([
      { requiredSkill: "JavaScript", publicSkill: "JS" }, { requiredSkill: "React", publicSkill: "React.js" },
    ]);
  });

  it("prevents duplicate required skills from inflating coverage", () => {
    const result = assignTeamRoles([role("Web", ["JS", "JavaScript", "React"])], [person("js", ["JS", "JS", "JavaScript"])])[0]!;
    expect(result).toMatchObject({ candidateId: "js", roleFit: 50, missingSkills: ["React"] });
    expect(result.matchedSkills).toHaveLength(1);
  });

  it("leaves unspecified requirements open instead of fabricating role evidence", () => {
    expect(assignTeamRoles([role("Unspecified", ["", "   "])], [person("available", ["Java"], 100)])[0])
      .toMatchObject({ candidateId: null, roleFit: null, skillEvidence: [] });
    expect(assignTeamRoles([], [person("available", ["Java"])])).toEqual([]);
  });

  it("clamps malformed general compatibility without changing real role evidence", () => {
    for (const [input, expected] of [[Number.NaN, 0], [Infinity, 0], [-90, 0], [200, 100]]) {
      expect(assignTeamRoles([role("Engineering", ["Java"])], [person("java", ["Java"], input)])[0])
        .toMatchObject({ candidateId: "java", roleFit: 100, compatibility: expected });
    }
  });

  it("bounds work to the supported role and candidate pool sizes", () => {
    expect(() => assignTeamRoles(Array.from({ length: MAX_TEAM_ROLES + 1 }, (_, index) => role(`Role ${index}`, ["Java"])), [])).toThrow(RangeError);
    expect(() => assignTeamRoles([role("Java", ["Java"])], Array.from({ length: MAX_TEAM_CANDIDATES + 1 }, (_, index) => person(`candidate-${index}`, ["Java"])))).toThrow(RangeError);
    const result = assignTeamRoles(Array.from({ length: MAX_TEAM_ROLES }, (_, index) => role(`Role ${index}`, ["Java"])), Array.from({ length: MAX_TEAM_CANDIDATES }, (_, index) => person(`candidate-${String(index).padStart(3, "0")}`, ["Java"])));
    expect(result.map(({ candidateId }) => candidateId)).toEqual(Array.from({ length: MAX_TEAM_ROLES }, (_, index) => `candidate-${String(index).padStart(3, "0")}`));
  });

  it("matches an exhaustive assignment oracle across varied small candidate pools", () => {
    const roles = [role("A", ["Java"]), role("B", ["Python"]), role("C", ["React"])];
    for (let seed = 1; seed <= 20; seed += 1) {
      const candidates = Array.from({ length: 5 }, (_, index) => person(`p${index}`, roles.flatMap((item, roleIndex) => ((seed * (index + 3) + roleIndex * 7) % (roleIndex + 3) !== 0) ? [...item.requiredSkills] : []), (seed * 13 + index * 17) % 101));
      let optimum = -1;
      const search = (roleIndex: number, used: Set<string>, score: number) => {
        if (roleIndex === roles.length) { optimum = Math.max(optimum, score); return; }
        search(roleIndex + 1, used, score);
        for (const candidate of candidates) {
          if (used.has(candidate.id) || !candidate.skills.includes(roles[roleIndex]!.requiredSkills[0]!)) continue;
          search(roleIndex + 1, new Set([...used, candidate.id]), score + 10_000 + candidate.compatibility);
        }
      };
      search(0, new Set(), 0);
      const assignments = assignTeamRoles(roles, candidates);
      const actual = assignments.reduce((total, assignment) => total + (assignment.candidateId ? 10_000 + assignment.compatibility! : 0), 0);
      expect(actual).toBe(optimum);
    }
  });

  it("globally optimizes partial skill coverage as well as filled-role counts", () => {
    const roles = [role("Backend", ["Java", "Security"]), role("Data", ["Python", "SQL"]), role("Systems", ["Java", "Python"])];
    const vocabulary = ["Java", "Security", "Python", "SQL"];
    for (let seed = 1; seed <= 16; seed += 1) {
      const candidates = Array.from({ length: 4 }, (_, index) => person(`p${index}`, vocabulary.filter((_, skillIndex) => ((seed + index * 3) & (1 << skillIndex)) !== 0), (seed + index * 7) % 101));
      const edgeWeight = (requirement: TeamRoleRequirement, candidate: TeamAssignmentCandidate) => {
        const coverage = requirement.requiredSkills.filter((skill) => candidate.skills.includes(skill)).length / requirement.requiredSkills.length;
        return coverage >= 0.5 ? 1_000_000 + Math.round(coverage * 100) * 1_000 + candidate.compatibility : 0;
      };
      let optimum = 0;
      const search = (roleIndex: number, used: Set<string>, total: number) => {
        if (roleIndex === roles.length) { optimum = Math.max(optimum, total); return; }
        search(roleIndex + 1, used, total);
        for (const candidate of candidates) {
          const weight = edgeWeight(roles[roleIndex]!, candidate);
          if (!weight || used.has(candidate.id)) continue;
          search(roleIndex + 1, new Set([...used, candidate.id]), total + weight);
        }
      };
      search(0, new Set(), 0);
      const result = assignTeamRoles(roles, candidates);
      expect(result.reduce((total, item) => total + (item.candidateId ? 1_000_000 + item.roleFit! * 1_000 + item.compatibility! : 0), 0)).toBe(optimum);
    }
  });
});
