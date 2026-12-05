import { describe, expect, it } from "vitest";
import { upsertCatalogItem } from "@/server/services/catalog-service";
import { identityGraphPatchSchema, profilePatchSchema } from "@/lib/validation/profile";

describe("identity catalog names", () => {
  it("preserves distinct punctuation-based skill names while reusing existing catalog keys", async () => {
    const rows = new Map<string, { id: string; name: string }>();
    const save = async (slug: string, name: string) => {
      if (!rows.has(slug)) rows.set(slug, { id: slug, name });
      return rows.get(slug)!;
    };
    const cpp = await upsertCatalogItem("C++", "skill", save);
    const csharp = await upsertCatalogItem("C#", "skill", save);
    const c = await upsertCatalogItem("C", "skill", save);
    expect(new Set([cpp.id, csharp.id, c.id]).size).toBe(3);
    expect(cpp.id).toBe("c");
    expect((await upsertCatalogItem(" c++ ", "skill", save)).id).toBe(cpp.id);
    expect((await upsertCatalogItem("C#", "skill", save)).id).toBe(csharp.id);
    expect(csharp.name).toBe("C#");
  });

  it("rejects sanitized-empty names before persisting a catalog row", async () => {
    let calls = 0;
    await expect(upsertCatalogItem("<br>", "goal", async () => { calls += 1; return { id: "unused", name: "" }; })).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(0);
    expect(identityGraphPatchSchema.safeParse({ goals: [{ name: "<br>", visibility: "PRIVATE" }] }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ firstName: "<br>" }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ lastName: "<br>" }).success).toBe(false);
  });

  it("deduplicates formatted and Unicode-normalized versions of the same name", () => {
    expect(identityGraphPatchSchema.safeParse({ skills: [{ name: "<b>C++</b>", visibility: "PUBLIC" }, { name: "Ｃ＋＋", visibility: "PUBLIC" }] }).success).toBe(false);
    expect(identityGraphPatchSchema.safeParse({ skills: [{ name: "C++", visibility: "PUBLIC" }, { name: "C#", visibility: "PUBLIC" }] }).success).toBe(true);
  });

  it("allows explicit graph status while leaving omitted status unspecified", () => {
    expect(identityGraphPatchSchema.parse({ goals: [{ name: "Ship product", visibility: "PRIVATE", status: "COMPLETED" }] }).goals?.[0]?.status).toBe("COMPLETED");
    expect(identityGraphPatchSchema.parse({ goals: [{ name: "Ship product", visibility: "PRIVATE" }] }).goals?.[0]).not.toHaveProperty("status");
  });
});
