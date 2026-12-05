import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("legal catalog in Node commands", () => {
  it("loads and validates legal identities without the Next.js stylesheet loader", () => {
    const program = `
      const { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } = require("./src/lib/legal/index.ts");
      console.log(JSON.stringify(Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({
        kind: document.kind,
        valid: hasCurrentLegalDocumentIdentity(document),
      }))));
    `;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--eval", program], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
    });

    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout.trim())).toEqual([
      { kind: "TERMS", valid: true },
      { kind: "PRIVACY", valid: true },
    ]);
  });
});
