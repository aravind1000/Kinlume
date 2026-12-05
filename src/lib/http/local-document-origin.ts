export const LOCAL_DOCUMENT_REDIRECT_HEADER = "x-nexion-local-document-redirect";

export function localDocumentDestination(value: string | null, canonicalOrigin: string): string | null {
  if (!value) return null;
  try {
    const canonical = new URL(canonicalOrigin);
    const destination = new URL(value);
    if (!new Set(["localhost", "127.0.0.1", "[::1]"]).has(canonical.hostname)
      || destination.origin !== canonical.origin || destination.username || destination.password) return null;
    return destination.toString();
  } catch {
    return null;
  }
}
