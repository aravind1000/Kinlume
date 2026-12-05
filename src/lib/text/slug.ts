import { createHash } from "node:crypto";

function normalizedValue(value: string): string {
  return value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

function shortStableHash(value: string): string {
  return createHash("sha256").update(normalizedValue(value)).digest("hex").slice(0, 12);
}

/**
 * Produces a deterministic catalog key. Latin labels retain readable slugs;
 * labels that transliterate to no ASCII characters receive a stable hash
 * instead of an empty or random key.
 */
export function stableSlug(value: string, fallbackPrefix = "item", maxLength = 70): string {
  const readable = normalizedValue(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, maxLength)
    .replace(/-$/g, "");

  return readable || `${fallbackPrefix}-${shortStableHash(value)}`;
}

/** Produces a readable unique resource slug without using user text as entropy. */
export function uniqueSlug(value: string, fallbackPrefix: string): string {
  return `${stableSlug(value, fallbackPrefix, 70)}-${crypto.randomUUID().slice(0, 8)}`;
}
