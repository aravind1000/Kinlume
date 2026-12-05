import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import type { identityGraphPatchSchema } from "@/lib/validation/profile";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { upsertCatalogItem } from "./catalog-service";

/** Supplied lists replace only this member's links; omitted lists are untouched. */
export async function updateIdentityGraph(tx: Prisma.TransactionClient, userId: string, graph: z.infer<typeof identityGraphPatchSchema>) {
  if (graph.goals) {
    const ids: string[] = [];
    for (const item of graph.goals) {
      const entity = await upsertCatalogItem(item.name, "goal", (slug, name) => tx.goal.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      ids.push(entity.id);
      const data = { visibility: item.visibility, description: sanitizePlainText(item.description ?? "", 500), ...(item.status ? { status: item.status } : {}) };
      await tx.userGoal.upsert({ where: { userId_goalId: { userId, goalId: entity.id } }, create: { userId, goalId: entity.id, status: "ACTIVE", ...data }, update: data });
    }
    await tx.userGoal.deleteMany({ where: { userId, goalId: { notIn: ids } } });
  }
  if (graph.skills) {
    const ids: string[] = [];
    for (const item of graph.skills) {
      const entity = await upsertCatalogItem(item.name, "skill", (slug, name) => tx.skill.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      ids.push(entity.id);
      const data = { visibility: item.visibility, proficiency: item.proficiency ?? "INTERMEDIATE" as const };
      await tx.userSkill.upsert({ where: { userId_skillId: { userId, skillId: entity.id } }, create: { userId, skillId: entity.id, ...data }, update: data });
    }
    await tx.userSkill.deleteMany({ where: { userId, skillId: { notIn: ids } } });
  }
  if (graph.interests) {
    const ids: string[] = [];
    for (const item of graph.interests) {
      const entity = await upsertCatalogItem(item.name, "interest", (slug, name) => tx.interest.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      ids.push(entity.id);
      await tx.userInterest.upsert({ where: { userId_interestId: { userId, interestId: entity.id } }, create: { userId, interestId: entity.id, visibility: item.visibility }, update: { visibility: item.visibility } });
    }
    await tx.userInterest.deleteMany({ where: { userId, interestId: { notIn: ids } } });
  }
  if (graph.needs) {
    const ids: string[] = [];
    for (const item of graph.needs) {
      const entity = await upsertCatalogItem(item.name, "need", (slug, name) => tx.need.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      ids.push(entity.id);
      const data = { visibility: item.visibility, description: sanitizePlainText(item.description ?? "", 500), ...(item.status ? { status: item.status } : {}) };
      await tx.userNeed.upsert({ where: { userId_needId: { userId, needId: entity.id } }, create: { userId, needId: entity.id, status: "ACTIVE", ...data }, update: data });
    }
    await tx.userNeed.deleteMany({ where: { userId, needId: { notIn: ids } } });
  }
  if (graph.offers) {
    const ids: string[] = [];
    for (const item of graph.offers) {
      const entity = await upsertCatalogItem(item.name, "offer", (slug, name) => tx.offer.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      ids.push(entity.id);
      const data = { visibility: item.visibility, description: sanitizePlainText(item.description ?? "", 500), ...(item.status ? { status: item.status } : {}) };
      await tx.userOffer.upsert({ where: { userId_offerId: { userId, offerId: entity.id } }, create: { userId, offerId: entity.id, status: "ACTIVE", ...data }, update: data });
    }
    await tx.userOffer.deleteMany({ where: { userId, offerId: { notIn: ids } } });
  }
}
