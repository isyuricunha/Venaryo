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

interface MailSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  hasPassword: boolean;
  fromAddress: string;
  inviteTtlHours: number;
  resetTtlHours: number;
  inheritFromUuid: string | null;
  hasInheritSnapshot: boolean;
}

const empty: MailSettings = {
  enabled: false,
  host: '',
  port: 587,
  secure: false,
  username: '',
  hasPassword: false,
  fromAddress: '',
  inviteTtlHours: 48,
  resetTtlHours: 24,
  inheritFromUuid: null,
  hasInheritSnapshot: false,
};

export function MailSettingsPage() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['dashboard', 'mail'],
    queryFn: () => api<MailSettings>('/dashboard/mail'),
  });

  const [form, setForm] = React.useState<MailSettings>(empty);
  const [smtpPassword, setSmtpPassword] = React.useState('');
  const [testTo, setTestTo] = React.useState('');
  const [inheritUuid, setInheritUuid] = React.useState('');
  const [inheritPassword, setInheritPassword] = React.useState('');

  React.useEffect(() => {
    if (list.data) {
      setForm({ ...list.data });
      setInheritUuid(list.data.inheritFromUuid ?? '');
    }
  }, [list.data]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['dashboard', 'mail'] });

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        enabled: form.enabled,
        host: form.host,
        port: form.port,
        secure: form.secure,
        username: form.username,
        fromAddress: form.fromAddress,
        inviteTtlHours: form.inviteTtlHours,
        resetTtlHours: form.resetTtlHours,
      };
      if (smtpPassword !== '') body.password = smtpPassword;
      return api('PUT /dashboard/mail', { body });
    },
    onSuccess: () => {
      toast.success('Mail settings saved');
      setSmtpPassword('');
      invalidate();
    },
  });

  const test = useMutation({
    mutationFn: () => api('POST /dashboard/mail/test', { body: { to: testTo || undefined } }),
    onSuccess: () => toast.success('Test email sent'),
  });

  const inherit = useMutation({
    mutationFn: () =>
      api('PUT /dashboard/mail/inheritance', {
        body: { uuid: inheritUuid, password: inheritPassword },
      }),
    onSuccess: () => {
      toast.success('Source profile snapshot captured');
      setInheritPassword('');
      invalidate();
    },
  });

  const set = <K extends keyof MailSettings>(key: K, value: MailSettings[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  if (list.isLoading) {
    return (
      <DashboardPage className="space-y-4" description="SMTP relay, profile invites and password resets">
        <Card className="p-6">Loading…</Card>
      </DashboardPage>
    );
  }

  return (
    <DashboardPage className="space-y-4" description="SMTP relay, profile invites and password resets">
      <div className="flex flex-col gap-4 max-w-2xl">
        <Card className="p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">SMTP relay</h2>
            <Checkbox
              label="Enabled"
              value={form.enabled}
              onValueChange={(v) => set('enabled', v === true)}
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <TextInput
              label="Host"
              value={form.host}
              onValueChange={(v) => set('host', v)}
              placeholder="smtp.example.com"
            />
            <NumberInput
              label="Port"
              value={form.port}
              onValueChange={(v) => set('port', v)}
              min={1}
              max={65535}
            />
            <div className="flex items-end pb-2">
              <Checkbox
                label="Implicit TLS (465)"
                value={form.secure}
                onValueChange={(v) => set('secure', v === true)}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextInput
              label="Username"
              value={form.username}
              onValueChange={(v) => set('username', v)}
              placeholder="relay login (optional)"
            />
            <PasswordInput
              label={form.hasPassword ? 'Password (saved)' : 'Password'}
              value={smtpPassword}
              onValueChange={setSmtpPassword}
              placeholder={form.hasPassword ? 'Leave empty to keep' : 'SMTP password'}
            />
          </div>
          <TextInput
            label="From address"
            value={form.fromAddress}
            onValueChange={(v) => set('fromAddress', v)}
            placeholder="Venaryo <noreply@example.com>"
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberInput
              label="Invite link expiry (hours)"
              value={form.inviteTtlHours}
              onValueChange={(v) => set('inviteTtlHours', v)}
              min={1}
              max={720}
            />
            <NumberInput
              label="Reset link expiry (hours)"
              value={form.resetTtlHours}
              onValueChange={(v) => set('resetTtlHours', v)}
              min={1}
              max={24}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button
              intent="primary"
              onClick={() => save.mutate()}
              loading={save.isPending}
              disabled={save.isPending}
            >
              Save settings
            </Button>
          </div>
          <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-end">
            <div className="flex-1">
              <TextInput
                label="Send a test email to"
                value={testTo}
                onValueChange={setTestTo}
                type="email"
                placeholder="you@example.com (optional)"
              />
            </div>
            <Button onClick={() => test.mutate()} loading={test.isPending} disabled={test.isPending}>
              Send test email
            </Button>
          </div>
        </Card>

        <Card className="p-5 flex flex-col gap-4">
          <div>
            <h2 className="text-base font-semibold">Profile inheritance</h2>
            <p className="text-sm text-[--muted] mt-1">
              Invited profiles receive a copy of this configuration's sources.
              Update the snapshot here whenever the sources change.
            </p>
          </div>
          <div className="text-sm text-[--muted]">
            {form.hasInheritSnapshot
              ? `Snapshot captured for ${form.inheritFromUuid ?? '(unknown)'}`
              : 'No snapshot captured yet.'}
          </div>
          <TextInput
            label="Source configuration UUID"
            value={inheritUuid}
            onValueChange={setInheritUuid}
            placeholder="uuid of the profile whose sources are inherited"
          />
          <PasswordInput
            label="Source configuration password"
            value={inheritPassword}
            onValueChange={setInheritPassword}
            placeholder="Password of that configuration"
          />
          <div>
            <Button
              intent="primary"
              onClick={() => inherit.mutate()}
              loading={inherit.isPending}
              disabled={inherit.isPending || !inheritUuid || !inheritPassword}
            >
              Capture snapshot
            </Button>
          </div>
        </Card>
      </div>
    </DashboardPage>
  );
}
