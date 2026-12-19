import { AuthConfigurationError } from './jwt';

const REGISTRATION_MODES = ['open', 'invite', 'closed'] as const;

/** Who can create an organization: anyone, people with an invite code, or nobody. */
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];

/** REGISTRATION_MODE, which is "invite" in production and "open" elsewhere unless it is set. */
export function registrationMode(): RegistrationMode {
  const configured = process.env.REGISTRATION_MODE?.trim();
  if (!configured) return process.env.NODE_ENV === 'production' ? 'invite' : 'open';

  const mode = REGISTRATION_MODES.find((candidate) => candidate === configured);
  if (!mode) {
    throw new AuthConfigurationError(
      `REGISTRATION_MODE must be open, invite or closed, not "${configured}"`
    );
  }
  return mode;
}
