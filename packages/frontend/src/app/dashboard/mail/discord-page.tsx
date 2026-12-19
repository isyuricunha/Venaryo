import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { DashboardPage } from '@/app/dashboard/dashboard-page';
import { Card } from '@aiostreams/ui/card';
import { Button } from '@aiostreams/ui/button';
import { TextInput } from '@aiostreams/ui/text-input';
import { NumberInput } from '@aiostreams/ui/number-input';
import { PasswordInput } from '@aiostreams/ui/password-input';
import { Checkbox } from '@aiostreams/ui/checkbox';
import { api } from '@/lib/api';

interface DiscordSettings {
  enabled: boolean;
  clientId: string;
  hasSecret: boolean;
  guildId: string;
  allowedRoleIds: string;
  maxAccounts: number;
}

export function DiscordSettingsPage() {
  const query = useQuery({
    queryKey: ['dashboard', 'discord'],
    queryFn: () => api<DiscordSettings>('/dashboard/discord'),
  });
  const mail = useQuery({
    queryKey: ['dashboard', 'mail'],
    queryFn: () => api<{ inheritFromUuid: string | null }>('/dashboard/mail'),
  });
  return (
    <DashboardPage
      className="space-y-4"
      description="Discord sign-in for the player"
    >
      {query.data ? (
        <DiscordForm
          initial={query.data}
          source={!!mail.data?.inheritFromUuid}
        />
      ) : (
        <Card className="p-5">
          {query.isError ? 'Could not load Discord settings.' : 'Loading…'}
        </Card>
      )}
    </DashboardPage>
  );
}

function DiscordForm({
  initial,
  source,
}: {
  initial: DiscordSettings;
  source: boolean;
}) {
  const qc = useQueryClient();
  const [form, setForm] = React.useState(initial);
  const [secret, setSecret] = React.useState('');
  const patch = (change: Partial<DiscordSettings>) =>
    setForm((prev) => ({ ...prev, ...change }));
  const validId = (s: string) => /^\d{17,20}$/.test(s.trim());
  const roles = form.allowedRoleIds.trim();
  const validRoles = !roles || roles.split(',').every(validId);
  const valid =
    validRoles &&
    (!form.enabled ||
      (validId(form.clientId) &&
        validId(form.guildId) &&
        (!!secret.trim() ||
          (initial.hasSecret && initial.clientId === form.clientId))));
  const save = useMutation({
    mutationFn: () =>
      api('PUT /dashboard/discord', {
        body: {
          enabled: form.enabled,
          clientId: form.clientId.trim(),
          guildId: form.guildId.trim(),
          allowedRoleIds: roles,
          maxAccounts: form.maxAccounts,
          ...(secret.trim() && { clientSecret: secret.trim() }),
        },
      }),
    onSuccess: async () => {
      setSecret('');
      await qc.invalidateQueries({ queryKey: ['dashboard', 'discord'] });
      toast.success('Discord settings saved');
    },
    onError: () =>
      toast.error(
        'Could not save Discord settings. Check the IDs and client secret.'
      ),
  });
  return (
    <div className="flex flex-col gap-4 max-w-2xl">
      <Card className="p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Discord sign-in</h2>
          <Checkbox
            label="Enabled"
            value={form.enabled}
            onValueChange={(v) => patch({ enabled: v === true })}
          />
        </div>
        <p className="text-sm">
          Register this exact redirect URL in your Discord application's OAuth2
          settings.
        </p>
        <code className="break-all text-sm">
          {window.location.origin}/api/v1/auth/discord/callback
        </code>
        <TextInput
          label="Client ID"
          value={form.clientId}
          onValueChange={(clientId) => patch({ clientId })}
        />
        <PasswordInput
          label={initial.hasSecret ? 'Client secret (saved)' : 'Client secret'}
          value={secret}
          onValueChange={setSecret}
          placeholder={
            initial.hasSecret
              ? 'Leave empty to keep the current secret'
              : 'Discord application secret'
          }
        />
        <TextInput
          label="Discord server ID"
          value={form.guildId}
          onValueChange={(guildId) => patch({ guildId })}
        />
        <TextInput
          label="Allowed role IDs"
          value={form.allowedRoleIds}
          onValueChange={(allowedRoleIds) => patch({ allowedRoleIds })}
          placeholder="Comma-separated role IDs"
        />
        <p className="text-sm" aria-live="polite">
          {!validRoles
            ? 'Enter numeric role IDs separated by commas.'
            : roles
              ? 'A member needs at least one listed role.'
              : 'All verified members of this server can sign in.'}
        </p>
        <NumberInput
          label="Maximum Discord profiles (0 for unlimited)"
          min={0}
          max={10000}
          value={form.maxAccounts}
          onValueChange={(maxAccounts) => patch({ maxAccounts })}
        />
        {!source && (
          <p className="text-sm">
            New accounts require a source profile.{' '}
            <a className="underline" href="/dashboard/mail">
              Set profile inheritance in Mail
            </a>
            .
          </p>
        )}
        {!valid && (
          <p role="alert" className="text-sm">
            Check the application and server IDs, role list and secret. Changing
            the client ID requires a new secret.
          </p>
        )}
        <div>
          <Button
            intent="primary"
            disabled={!valid || save.isPending}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Save settings
          </Button>
        </div>
      </Card>
    </div>
  );
}
