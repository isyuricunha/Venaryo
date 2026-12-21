import React from 'react';
import { useParams } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PasswordInput } from '@aiostreams/ui/password-input';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import { api, APIError } from '@/lib/api';

export function ResetPage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [done, setDone] = React.useState(false);

  const reset = useMutation({
    mutationFn: () =>
      api(`POST /user/reset-password`, {
        body: { token, password },
      }),
    onSuccess: () => {
      setDone(true);
      toast.success('Password updated. You can sign in now.');
      setTimeout(() => {
        window.location.replace('/jellyfin/web/index.html');
      }, 1500);
    },
    onError: (err) => {
      if (err instanceof APIError && err.is('INVALID_TOKEN')) {
        toast.error('This reset link is invalid, expired, or already used');
      } else if (err instanceof APIError && err.is('RATE_LIMIT_EXCEEDED')) {
        toast.error('Too many attempts. Please try again later.');
      } else {
        toast.error(
          err instanceof Error ? err.message : 'Could not reset the password'
        );
      }
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!password || reset.isPending || reset.isSuccess) return;
    if (password !== confirm) {
      toast.error('Passwords do not match');
      return;
    }
    reset.mutate();
  };

  if (done) {
    return (
      <main
        translate="no"
        className="min-h-screen flex items-center justify-center px-6"
      >
        <Card className="w-full max-w-sm p-6">
          <h1 className="text-lg font-semibold mb-2">Password updated</h1>
          <p className="text-sm text-[--muted]">
            You can sign in with the new password. Redirecting…
          </p>
        </Card>
      </main>
    );
  }

  const error =
    reset.error instanceof APIError
      ? reset.error.message
      : reset.error
        ? 'Could not reset the password. Try again.'
        : null;

  return (
    <main
      translate="no"
      className="min-h-screen flex items-center justify-center px-6"
    >
      <Card className="w-full max-w-sm p-6">
        <div className="flex flex-col items-center gap-2 mb-6">
          <img
            src="/logo.png?v=venaryo-b"
            alt="Venaryo"
            className="max-h-[60px] object-contain"
          />
          <h1 className="text-xl font-semibold">Choose a new password</h1>
          <p className="text-sm text-[--muted] text-center">
            Enter the new password for your profile.
          </p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <PasswordInput
            label="New password"
            id="password"
            name="password"
            minLength={6}
            maxLength={255}
            autoComplete="new-password"
            value={password}
            required
            placeholder="At least 6 characters"
            onValueChange={setPassword}
          />
          <PasswordInput
            label="Confirm password"
            id="confirm"
            name="confirm"
            autoComplete="new-password"
            value={confirm}
            required
            placeholder="Repeat the new password"
            onValueChange={setConfirm}
          />
          {error ? <p className="text-sm text-red-400">{error}</p> : null}
          <Button
            type="submit"
            intent="primary"
            loading={reset.isPending}
            disabled={reset.isPending}
            className="w-full"
          >
            <span>Reset password</span>
          </Button>
        </form>
      </Card>
    </main>
  );
}
