const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const HTML_TAG = /<[^>]*>/g;

export function sanitizePlainText(value: string, maxLength = 5_000): string {
  return value
    .replace(CONTROL_CHARACTERS, "")
    .replace(HTML_TAG, "")
    .trim()
    .slice(0, maxLength);
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}
