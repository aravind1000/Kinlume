import { describe, expect, it } from "vitest";
import { constellationProposalSchema } from "@/ai/schemas";
import { planTeamForObjective } from "@/domain/team-planning";

const requiredSkills = (objective: string) => planTeamForObjective(objective).roles.flatMap((role) => role.requiredSkills);

describe("objective-aware deterministic team planning", () => {
  it("anchors engineering requirements to the stated stack", () => {
    const plan = planTeamForObjective("Build a startup app with TypeScript, Next.js, Node.js, and PostgreSQL.");
    expect(plan.roles.find(({ role }) => role === "Engineering lead")?.requiredSkills).toEqual(expect.arrayContaining(["TypeScript", "Next.js", "Node.js", "PostgreSQL"]));
    expect(plan.roles.map(({ role }) => role)).toEqual(["Product lead", "Engineering lead", "Design lead", "Customer development lead"]);
    expect(plan.roles.some(({ requiredSkills }) => requiredSkills.includes("domain expertise"))).toBe(false);
    expect(plan.gaps[0]).toContain("Rule-based draft, not verified expertise");
  });

  it("does not infer Java from JavaScript or C from C++ and C#", () => {
    const skills = requiredSkills("Build a software project using JavaScript, C++, and C#.");
    expect(skills).toEqual(expect.arrayContaining(["JavaScript", "C++", "C#"]));
    expect(skills).not.toContain("Java");
    expect(skills).not.toContain("C");
    expect(requiredSkills("Build an app using Java and .NET.")).toEqual(expect.arrayContaining(["Java", ".NET"]));
    expect(requiredSkills("Build a reactive platform for JavaScript users.")).not.toContain("React");
  });

  it("does not confuse go-to-market work with the Go programming language", () => {
    const plan = planTeamForObjective("Launch a coffee startup and go to market with local sales.");
    expect(plan.roles.some(({ role }) => role === "Engineering lead")).toBe(false);
    expect(plan.roles.map(({ role }) => role)).toContain("Operations lead");
    expect(requiredSkills("Learn Go programming by practicing small exercises.")).toContain("Go");
    expect(requiredSkills("Build an app using Golang.")).toContain("Go");
  });

  it("omits explicitly excluded technologies while preserving positive clauses", () => {
    const skills = requiredSkills("Build a JavaScript app; don't use Java; avoid C++.");
    expect(skills).toContain("JavaScript");
    expect(skills).not.toContain("Java");
    expect(skills).not.toContain("C++");
    expect(planTeamForObjective("Publish a newsletter; not a software app.").roles[0]?.role).toBe("Creative contributor");
  });

  it("plans learning partners rather than a product team for a learning objective", () => {
    const plan = planTeamForObjective("Learn React and TypeScript to build my first app with a mentor.");
    expect(plan.roles.map(({ role }) => role)).toEqual(["Subject mentor", "Practice partner"]);
    expect(plan.roles[0]?.requiredSkills).toEqual(expect.arrayContaining(["React", "TypeScript", "Mentoring"]));
    expect(plan.gaps).toContain("Confirm your starting level, learning outcome, and practice schedule.");
  });

  it("leaves an unspecified learning subject unassigned with a visible clarification gap", () => {
    const plan = planTeamForObjective("Find a mentor and a practice partner to help me learn something new.");
    expect(plan.roles.every(({ requiredSkills }) => requiredSkills.length === 0)).toBe(true);
    expect(plan.gaps.join(" ")).toContain("Specify the subject or skills");
  });

  it("plans an event around logistics and facilitation with explicitly stated subject contributions", () => {
    const plan = planTeamForObjective("Organize a community workshop about Python for local beginners.");
    expect(plan.roles.map(({ role }) => role)).toEqual(["Event coordinator", "Community facilitator", "Subject session contributor"]);
    expect(plan.roles[2]?.requiredSkills).toEqual(["Python"]);
    expect(plan.roles.some(({ role }) => role === "Engineering lead")).toBe(false);
    expect(plan.gaps.join(" ")).toContain("venue or online format");
  });

  it("plans creative production, review, and distribution instead of a software team", () => {
    const plan = planTeamForObjective("Publish a monthly newsletter and blog for a local creative audience.");
    expect(plan.roles.map(({ role }) => role)).toEqual(["Creative contributor", "Editorial reviewer", "Distribution contributor"]);
    expect(plan.roles[0]?.requiredSkills).toEqual(["Writing"]);
    expect(plan.roles[1]?.requiredSkills).toEqual(["Editing"]);
    const video = planTeamForObjective("Create a short film and video series about local artists.");
    expect(video.roles[0]?.requiredSkills).toEqual(["Video production"]);
    expect(video.roles[1]?.requiredSkills).toEqual(["Video editing"]);
  });

  it("only adds a subject adviser when concrete domain skills were stated", () => {
    expect(planTeamForObjective("Build a platform using Python and agronomy for growers.").roles.find(({ role }) => role === "Subject adviser")?.requiredSkills).toEqual(["Agronomy"]);
    expect(planTeamForObjective("Build a helpful app for a new industry.").roles.some(({ role }) => role === "Subject adviser")).toBe(false);
  });

  it("does not fabricate requirements for an unclear goal", () => {
    const plan = planTeamForObjective("Make something amazing with some powerful people.");
    expect(plan.roles.every(({ requiredSkills }) => requiredSkills.length === 0)).toBe(true);
    expect(plan.gaps.join(" ")).toContain("does not yet support a reliable team recommendation");
  });

  it("retains the full API-supported objective and respects all structured output bounds", () => {
    const objective = `Build a TypeScript app. ${"Confirm the user outcome and a practical milestone. ".repeat(50)}`.slice(0, 2_000);
    const plan = planTeamForObjective(objective);
    expect(plan.objective).toBe(objective);
    expect(plan.objective.length).toBe(2_000);
    expect(constellationProposalSchema.parse(plan)).toEqual(plan);
    expect(constellationProposalSchema.safeParse({ ...plan, objective: `${objective}X` }).success).toBe(false);
  });

  it.each([
    "Learn Java and mentoring", "Host a Python workshop", "Publish a video series", "Launch a coffee startup", "Make something meaningful",
    "Build a startup app with Java, Python, React, TypeScript, PostgreSQL, AWS, Docker, Kubernetes, machine learning, UX research, finance, agronomy, and marketing.",
  ])("always produces a bounded and deterministic plan for %s", (objective) => {
    const plan = planTeamForObjective(objective);
    expect(constellationProposalSchema.safeParse(plan).success).toBe(true);
    expect(planTeamForObjective(objective)).toEqual(plan);
  });
});
