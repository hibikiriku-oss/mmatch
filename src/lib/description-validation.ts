/**
 * Free-text descriptions allow letters, numbers, whitespace, and Japanese punctuation only.
 * Normalize compatibility characters first so full-width ASCII symbols are also rejected.
 */
export function isAllowedDescription(value: unknown): boolean {
  if (value == null || value === "") return true;
  if (typeof value !== "string") return false;
  return /^[\p{L}\p{N}\p{M}\s、。・ー]*$/u.test(value.normalize("NFKC"));
}
