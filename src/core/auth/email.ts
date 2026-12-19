/** Email addresses are stored, compared and rate-limited in this form. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
