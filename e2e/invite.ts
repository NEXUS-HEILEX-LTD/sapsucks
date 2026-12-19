/**
 * A production site signs up only people with an invite code, and each code works once. CI puts one
 * for every test that signs up into E2E_INVITE_CODES, separated by commas (`pnpm invite:create`
 * makes them). Give each test its own number. Without codes the page is opened as it is, which
 * works while sign-up is open.
 */
export function signUpPath(testNumber: number): string {
  const codes = (process.env.E2E_INVITE_CODES ?? '').split(',').filter(Boolean);
  if (codes.length === 0) return '/register';
  if (!codes[testNumber]) throw new Error(`E2E_INVITE_CODES has ${codes.length} codes, but this test needs number ${testNumber + 1}`);
  // The link fills the code in.
  return `/register#invite=${codes[testNumber]}`;
}
