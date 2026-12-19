import { registrationMode } from '@/core/auth/registration-mode';
import { RegisterForm } from './register-form';
import { SignUpClosed } from './sign-up-closed';

// REGISTRATION_MODE is read for every request; the build does not know it.
export const dynamic = 'force-dynamic';

export default function RegisterPage() {
  const mode = registrationMode();
  return mode === 'closed' ? <SignUpClosed /> : <RegisterForm inviteRequired={mode === 'invite'} />;
}
