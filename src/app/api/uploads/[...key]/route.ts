import { apiRoute } from "@/lib/http/route";
import { notFound } from "@/lib/http/errors";

// Legacy object-key URLs are deliberately fail-closed. Sanitized media is
// addressed only by its opaque inventory row ID at /api/media/:id.
export const GET = apiRoute<{ key: string[] }>(async () => {
  throw notFound("Upload");
});
