// @vitest-environment jsdom
import React from "react";
import { createHash } from "node:crypto";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));

import PrivacyPage from "@/app/privacy/page";
import TermsPage from "@/app/terms/page";
import {
  CURRENT_LEGAL_DOCUMENTS,
  CURRENT_PRIVACY,
  CURRENT_TERMS,
  findCurrentLegalDocument,
  hasCurrentLegalDocumentIdentity,
  type LegalDocument,
} from "@/lib/legal";

afterEach(cleanup);

function independentlyHashContent(document: LegalDocument): string {
  const canonicalContent = JSON.stringify({
    title: document.title,
    summary: document.summary,
    sections: document.sections,
  });

  return createHash("sha256").update(canonicalContent, "utf8").digest("hex");
}

function expectDocumentPage(document: LegalDocument): void {
  const article = screen.getByRole("article");
  expect(within(article).getByRole("heading", { level: 1, name: document.title })).toBeTruthy();
  expect(within(article).getByText(document.summary)).toBeTruthy();
  expect(within(article).getByText(`Version ${document.version}`)).toBeTruthy();
  expect(within(article).getByText("Counsel approval pending")).toBeTruthy();
  expect(article.querySelector("time")?.getAttribute("datetime")).toBe(document.effectiveAt);

  for (const section of document.sections) {
    expect(within(article).getByRole("heading", { level: 2, name: section.heading })).toBeTruthy();
    for (const paragraph of section.paragraphs) expect(within(article).getByText(paragraph)).toBeTruthy();
    for (const item of section.bullets ?? []) expect(within(article).getByText(item)).toBeTruthy();
  }
}

describe("versioned legal catalog", () => {
  it("contains only the current Terms and Privacy documents with immutable structured content", () => {
    expect(Object.keys(CURRENT_LEGAL_DOCUMENTS)).toEqual(["TERMS", "PRIVACY"]);
    expect(CURRENT_LEGAL_DOCUMENTS.TERMS).toBe(CURRENT_TERMS);
    expect(CURRENT_LEGAL_DOCUMENTS.PRIVACY).toBe(CURRENT_PRIVACY);

    for (const document of Object.values(CURRENT_LEGAL_DOCUMENTS) as LegalDocument[]) {
      expect(document.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(document.effectiveAt).toISOString()).toBe(document.effectiveAt);
      expect(document.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(Object.isFrozen(document)).toBe(true);
      expect(Object.isFrozen(document.sections)).toBe(true);
      for (const section of document.sections) {
        expect(Object.isFrozen(section)).toBe(true);
        expect(Object.isFrozen(section.paragraphs)).toBe(true);
        if (section.bullets) expect(Object.isFrozen(section.bullets)).toBe(true);
      }
    }
  });

  it("keeps each checked-in SHA-256 hash synchronized with its canonical page content", () => {
    for (const document of Object.values(CURRENT_LEGAL_DOCUMENTS) as LegalDocument[]) {
      expect(independentlyHashContent(document)).toBe(document.contentHash);
    }
  });

  it("looks up only exact current versions and validates the complete catalog identity", () => {
    expect(findCurrentLegalDocument("TERMS", CURRENT_TERMS.version)).toBe(CURRENT_TERMS);
    expect(findCurrentLegalDocument("PRIVACY", CURRENT_PRIVACY.version)).toBe(CURRENT_PRIVACY);
    expect(findCurrentLegalDocument("TERMS", "2026-09-28")).toBeNull();
    expect(findCurrentLegalDocument("UNKNOWN", CURRENT_TERMS.version)).toBeNull();

    expect(hasCurrentLegalDocumentIdentity({
      kind: CURRENT_TERMS.kind,
      version: CURRENT_TERMS.version,
      contentHash: CURRENT_TERMS.contentHash,
      effectiveAt: new Date(CURRENT_TERMS.effectiveAt),
    })).toBe(true);
    expect(hasCurrentLegalDocumentIdentity({
      kind: CURRENT_TERMS.kind,
      version: CURRENT_TERMS.version,
      contentHash: "0".repeat(64),
      effectiveAt: CURRENT_TERMS.effectiveAt,
    })).toBe(false);
    expect(hasCurrentLegalDocumentIdentity({
      kind: CURRENT_TERMS.kind,
      version: CURRENT_TERMS.version,
      contentHash: CURRENT_TERMS.contentHash,
      effectiveAt: "2026-09-30T00:00:00.000Z",
    })).toBe(false);
    expect(hasCurrentLegalDocumentIdentity({
      kind: CURRENT_TERMS.kind,
      version: CURRENT_TERMS.version,
      contentHash: CURRENT_TERMS.contentHash,
      effectiveAt: new Date(Number.NaN),
    })).toBe(false);
  });
});

describe("public legal pages", () => {
  it("renders the complete current Terms source with its version and effective date", () => {
    render(<TermsPage />);
    expectDocumentPage(CURRENT_TERMS);
  });

  it("renders the complete current Privacy source with its version and effective date", () => {
    render(<PrivacyPage />);
    expectDocumentPage(CURRENT_PRIVACY);
  });
});
