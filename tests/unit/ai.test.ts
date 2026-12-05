import { describe, expect, it } from "vitest";
import { extractOpportunity, extractProfile, proposeConstellation, summarizeCircle, summarizeConversation } from "@/ai/services/nexus-ai";

describe("deterministic structured AI fallbacks", () => {
  it("uses objective-aware constellation plans without truncating long accepted objectives", async () => {
    const objective = `Learn Python with a mentor. ${"I want practical exercises with clear feedback. ".repeat(35)}`;
    const plan = await proposeConstellation(objective);
    expect(plan.objective).toBe(objective);
    expect(plan.roles.map(({ role }) => role)).toEqual(["Subject mentor", "Practice partner"]);
    expect(plan.roles[0]?.requiredSkills).toContain("Python");
  });

  it("bounds long onboarding sentences to the structured profile schema", async () => {
    const longDetail = " across dependable distributed systems, thoughtful collaboration, and measurable product outcomes".repeat(3);
    const result = await extractProfile([
      `My goal is to build an AI education product${longDetail}`,
      `I am an engineering and product design leader${longDetail}`,
      `I love exploring responsible technology${longDetail}`,
      `I am looking for collaborators who can help with research${longDetail}`,
      `I offer mentoring and architecture reviews${longDetail}`,
      `I want to learn through a mentor and collaborate outside my network${longDetail}`,
    ].join("\n"));

    expect(result.headline.length).toBeLessThanOrEqual(160);
    expect(result.goals.every((value) => value.length <= 140)).toBe(true);
    expect(result.skills.every((value) => value.length <= 80)).toBe(true);
    expect(result.interests.every((value) => value.length <= 80)).toBe(true);
    expect(result.needs.every((value) => value.length <= 140)).toBe(true);
    expect(result.offers.every((value) => value.length <= 140)).toBe(true);
    expect(result.intents.every((value) => value.length <= 80)).toBe(true);
  });

  it("extracts an opportunity without an external provider", async () => {
    await expect(extractOpportunity("Remote contract role for a TypeScript and React product builder over six weeks.")).resolves.toMatchObject({
      type: "JOB",
      remote: true,
      skills: expect.arrayContaining(["TypeScript", "React"]),
    });
  });

  it("summarizes only supplied conversation records", async () => {
    const result = await summarizeConversation([
      { sender: "A", body: "We agreed to test the onboarding on Friday." },
      { sender: "B", body: "I'll prepare the interview guide. Who will recruit participants?" },
    ]);
    expect(result.decisions).toHaveLength(1);
    expect(result.actionItems[0]).toMatchObject({ owner: "B" });
    expect(result.unansweredQuestions[0]).toContain("?");
  });

  it("detects grounded Circle themes and unanswered questions", async () => {
    const result = await summarizeCircle([
      { title: "Kubernetes mentoring", body: "Who can review our Kubernetes deployment?", comments: 0 },
      { title: "Deployment notes", body: "Kubernetes reliability patterns from this week.", comments: 3 },
    ], ["Priya Raman"]);
    expect(result.themes).toContain("kubernetes");
    expect(result.unansweredQuestions).toHaveLength(1);
    expect(result.suggestedExperts).toEqual(["Priya Raman"]);
  });
});
