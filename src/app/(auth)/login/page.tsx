import { registrationMode } from '@/core/auth/registration-mode';
import { LoginForm } from './login-form';

// REGISTRATION_MODE is read for every request; the build does not know it.
export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return <LoginForm registration={registrationMode()} />;
}
