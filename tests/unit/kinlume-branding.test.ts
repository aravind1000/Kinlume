import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CURRENT_PRIVACY, CURRENT_TERMS } from "@/lib/legal";
import { PRIVACY_2026_09_29 } from "@/lib/legal/privacy-2026-09-29";
import { TERMS_2026_09_29 } from "@/lib/legal/terms-2026-09-29";
import { THEME_STORAGE_KEY } from "@/lib/ui/theme";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:tsx?|mjs|css|svg|webmanifest)$/.test(path) ? [path] : [];
  });
}

describe("Kinlume brand identity", () => {
  it.each([
    ["icon-192.png", 192, 192],
    ["icon-512.png", 512, 512],
    ["icon-maskable-512.png", 512, 512],
    ["apple-touch-icon.png", 180, 180],
    ["kinlume-social.png", 1200, 630],
  ] as const)("ships %s at the advertised raster dimensions", (asset, width, height) => {
    const png = readFileSync(join("public", asset));
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(width);
    expect(png.readUInt32BE(20)).toBe(height);
  });

  it("uses the same public name in the installable app, package and document metadata", () => {
    const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as { name: string; short_name: string };
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { name: string; description: string };
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as { name: string; packages: Record<string, { name?: string }> };
    expect(manifest.name).toContain("Kinlume");
    expect(manifest.short_name).toBe("Kinlume");
    expect(pkg.name).toBe("kinlume-ai-social-network");
    expect(pkg.description).toContain("Kinlume");
    expect(lock.name).toBe(pkg.name);
    expect(lock.packages[""]?.name).toBe(pkg.name);
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain('applicationName: "Kinlume"');
    expect(layout).toContain('template: "%s · Kinlume"');
  });

  it("has no previous product name in active public-facing source copy", () => {
    const immutableHistory = new Set([
      "src/lib/legal/privacy-2026-09-29.ts",
      "src/lib/legal/terms-2026-09-29.ts",
    ]);
    const staleFiles = [...sourceFiles("src"), ...sourceFiles("public"), ...sourceFiles("scripts")].filter((path) => {
      const localPath = relative(process.cwd(), path).replaceAll("\\", "/");
      if (immutableHistory.has(localPath)) return false;
      let source = readFileSync(path, "utf8");
      if (localPath === "src/domain/notification-branding.ts") {
        // Exact old system templates identify stored records, not new copy.
        // Do not allow any other legacy text through this compatibility module.
        for (const literal of ["Anonymous NEXION introduction", "Your NEXION introduction is ready.", "Your NEXION introduction"]) {
          source = source.replaceAll(JSON.stringify(literal), '"legacy-system-template"');
        }
      }
      // Keep persisted cookies, event identifiers, directories, referral codes,
      // demo logins and other compatibility contracts outside the copy audit.
      return /\b(?:NEXION|NEXUS|Nexion|Nexus)\b(?!-[A-Z0-9]|\.[A-Za-z])/.test(source);
    });
    expect(staleFiles).toEqual([]);
  });

  it("preserves existing sessions and browser preferences through the rebrand", () => {
    expect(THEME_STORAGE_KEY).toBe("nexus-theme");
    expect(readFileSync("src/lib/auth/session.ts", "utf8")).toContain('SESSION_COOKIE = "nexus_session"');
  });

  it("publishes new branded legal identities without rewriting accepted historical content", () => {
    for (const document of [CURRENT_TERMS, CURRENT_PRIVACY]) {
      expect(document.version).toBe("2026-10-02");
      expect(document.title).toMatch(/^Kinlume /);
      expect(JSON.stringify(document)).not.toMatch(/\b(?:NEXION|NEXUS)\b/);
    }
    for (const [document, hash] of [
      [TERMS_2026_09_29, "12fb93a25302c7b56cff69ec0cf9f71d9d399e0a8d34f8fe23bffe48a215c552"],
      [PRIVACY_2026_09_29, "02fb911cb8699f6e5b52cc4f82df9e4745432f0174a8c432120a18c2723a3317"],
    ] as const) {
      const canonical = JSON.stringify({ title: document.title, summary: document.summary, sections: document.sections });
      expect(document.contentHash).toBe(hash);
      expect(createHash("sha256").update(canonical, "utf8").digest("hex")).toBe(hash);
    }
  });

  it("adds only the new legal versions without fabricating user acceptance", () => {
    const sql = readFileSync("prisma/migrations/20261002170000_kinlume_legal_brand/migration.sql", "utf8");
    expect(sql).toContain('INSERT INTO "LegalDocumentVersion"');
    for (const document of [CURRENT_TERMS, CURRENT_PRIVACY]) {
      expect(sql).toContain(`'${document.kind}'`);
      expect(sql).toContain(`'${document.version}'`);
      expect(sql).toContain(`'${document.contentHash}'`);
    }
    expect(sql).not.toMatch(/\b(?:UPDATE|DELETE|DROP|TRUNCATE)\b/i);
    expect(sql).not.toMatch(/INSERT\s+INTO\s+"(?:User|LegalAcceptance)"/i);
  });
});
