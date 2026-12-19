/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const trpcCalls = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('@/lib/trpc/client', async () => ({
  trpc: (await import('@/test/trpc-mock')).createTrpcProxy(trpcCalls),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ setAuth: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

import LoginPage from './(auth)/login/page';
import RegisterPage from './(auth)/register/page';
import HomePage from './page';

const registerLinks = () => screen.queryAllByRole('link').filter((link) => link.getAttribute('href') === '/register');

describe('sign-up on the public pages', () => {
  beforeEach(() => {
    trpcCalls.mutate.mockReset().mockResolvedValue({ recoveryCode: 'recovery-code' });
    window.location.hash = '';
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['open', 'Create your workspace', 'New to SAPSucks?'],
    ['invite', 'Use an invite code', 'Have an invite code?'],
  ])('offers to create an organization when sign-up is %s', (mode, landing, login) => {
    vi.stubEnv('REGISTRATION_MODE', mode);

    render(<HomePage />);
    expect(registerLinks().map((link) => link.textContent)).toContain(landing);
    if (mode === 'invite') expect(registerLinks().every((link) => /invite/i.test(link.textContent!))).toBe(true);
    cleanup();

    render(<LoginPage />);
    expect(registerLinks()).toHaveLength(1);
    expect(screen.getByText(login)).toBeDefined();
  });

  it('offers nothing that closed sign-up refuses, and says what to do instead', () => {
    vi.stubEnv('REGISTRATION_MODE', 'closed');

    render(<HomePage />);
    expect(registerLinks()).toEqual([]);
    cleanup();
    render(<LoginPage />);
    expect(registerLinks()).toEqual([]);
    cleanup();

    const { container } = render(<RegisterPage />);
    expect(screen.getByRole('heading', { name: 'Sign-up is closed' })).toBeDefined();
    expect(screen.getByText(/ask its administrator to add you/)).toBeDefined();
    expect(container.querySelector('form')).toBeNull();
  });

  function fillAndSubmit(container: HTMLElement) {
    const enter = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    enter(/Your name/, 'Jordan Lee');
    enter(/Work email/, 'jordan@example.com');
    enter(/Organization name/, 'Example Org');
    enter(/^Password/, 'StrongPassword123!');
    enter(/Confirm password/, 'StrongPassword123!');
    fireEvent.submit(container.querySelector('form')!);
  }

  it('takes the invite code from the link, and lets it be replaced', async () => {
    vi.stubEnv('REGISTRATION_MODE', 'invite');
    window.location.hash = '#invite=code-from-link';
    const { container } = render(<RegisterPage />);
    const code = () => screen.getByLabelText(/Invite code/) as HTMLInputElement;
    expect(code().value).toBe('code-from-link');

    fillAndSubmit(container);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith(
      'auth.register',
      expect.objectContaining({ email: 'jordan@example.com', inviteCode: 'code-from-link' })
    ));
    cleanup();

    const again = render(<RegisterPage />);
    fireEvent.change(code(), { target: { value: ' typed-code ' } });
    fillAndSubmit(again.container);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenLastCalledWith(
      'auth.register',
      expect.objectContaining({ inviteCode: 'typed-code' })
    ));
  });

  it("sends the browser's time zone", async () => {
    vi.stubEnv('REGISTRATION_MODE', 'open');
    vi.spyOn(Intl, 'DateTimeFormat').mockReturnValue({ resolvedOptions: () => ({ timeZone: 'Asia/Kathmandu' }) } as Intl.DateTimeFormat);
    try {
      fillAndSubmit(render(<RegisterPage />).container);
      await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalledWith('auth.register', expect.objectContaining({ timezone: 'Asia/Kathmandu' })));
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('asks for no code while sign-up is open', async () => {
    vi.stubEnv('REGISTRATION_MODE', 'open');
    const { container } = render(<RegisterPage />);
    expect(screen.queryByLabelText(/Invite code/)).toBeNull();

    fillAndSubmit(container);
    await waitFor(() => expect(trpcCalls.mutate).toHaveBeenCalled());
    expect(trpcCalls.mutate.mock.calls[0][1]).not.toHaveProperty('inviteCode');
  });
});
