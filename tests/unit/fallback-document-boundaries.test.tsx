// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import Loading from "@/app/loading";
import NotFound from "@/app/not-found";

afterEach(cleanup);

describe("script-independent root document fallbacks", () => {
  it("announces loading without needing a client component", () => {
    render(<Loading />);
    expect(screen.getByRole("status").textContent).toBe("Kinlume is connecting the dots…");
    expect(screen.getByRole("main").id).toBe("main-content");
  });

  it("offers a native, styled route home when a page is missing", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This connection doesn't exist.");
    const link = screen.getByRole("link", { name: "Return to Kinlume" });
    expect(link.getAttribute("href")).toBe("/home");
    expect(link.classList.contains("button-primary")).toBe(true);
    expect(screen.getByRole("main").id).toBe("main-content");
  });

  it.each(["loading.tsx", "not-found.tsx"])("keeps %s free of client import graphs and scripts", (filename) => {
    const source = readFileSync(resolve(process.cwd(), "src/app", filename), "utf8");
    const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const imports: string[] = [];
    function inspect(node: ts.Node): void {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
        expect(ts.isStringLiteral(node.moduleSpecifier)).toBe(true);
        if (ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
      }
      if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression)) {
        expect(node.expression.text).not.toBe("use client");
      }
      if (ts.isCallExpression(node)) {
        expect(node.expression.kind).not.toBe(ts.SyntaxKind.ImportKeyword);
        expect(ts.isIdentifier(node.expression) && node.expression.text === "require").toBe(false);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        expect(node.tagName.getText(tree)).not.toMatch(/^(?:script|Script)$/);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(tree);
    // A shared UI barrel can transitively import next/link even when its used
    // export is server-only. Permit only the audited server SVG dependency.
    expect(imports).toEqual(["lucide-react"]);
  });
});
