import { createHash } from "node:crypto";
import { badRequest, conflict } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { stableSlug } from "@/lib/text/slug";

type CatalogIdentity = { id: string; name: string };

function normalizedName(name: string): string {
  return name.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

/** Keep existing catalog keys while distinguishing labels such as C++ and C#. */
export async function upsertCatalogItem<T extends CatalogIdentity>(
  rawName: string,
  prefix: string,
  save: (slug: string, name: string) => Promise<T>,
): Promise<T> {
  const name = sanitizePlainText(rawName, 120);
  if (!name) throw badRequest("An identity entry must contain a name after formatting is removed");
  const normalized = normalizedName(name);
  const base = stableSlug(name, prefix);
  const existing = await save(base, name);
  if (normalizedName(existing.name) === normalized) return existing;

  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 16);
  const distinct = await save(`${base}-${digest}`, name);
  // An upsert may have reused a row created by another member concurrently.
  // Verify its actual name before linking to it, including the fallback key.
  if (normalizedName(distinct.name) !== normalized) throw conflict("This identity entry conflicts with an existing catalog key");
  return distinct;
}
