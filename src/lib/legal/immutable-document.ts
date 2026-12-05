import type { LegalDocument } from "./types";

export function immutableLegalDocument<const T extends LegalDocument>(document: T): T {
  for (const section of document.sections) {
    Object.freeze(section.paragraphs);
    if (section.bullets) Object.freeze(section.bullets);
    Object.freeze(section);
  }

  Object.freeze(document.sections);
  return Object.freeze(document);
}
