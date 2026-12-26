import React from 'react';
import { useBlocker } from '@tanstack/react-router';
import { Modal } from '@aiostreams/ui/modal';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BiBroadcast, BiShow } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import { TextInput } from '@aiostreams/ui/text-input';
import { Textarea } from '@aiostreams/ui/textarea';
import { NativeSelect } from '@aiostreams/ui/native-select';
import {
  ConfirmationDialog,
  useConfirmationDialog,
} from '@aiostreams/ui/shared/confirmation-dialog';
import { APIError } from '@/lib/api';
import {
  initialForm,
  kindLabel,
  noticeInput,
  NOTICE_LIMITS,
  PROVIDERS,
  SEVERITY_LABELS,
  type FormState,
  type AdminNotice,
  type Severity,
} from './model';
import { noticesKey, saveNotice } from './queries';
import { TargetPicker } from './target-picker';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const previewStyle = {
  info: 'border-sky-500/45 bg-sky-500/5',
  warning: 'border-amber-500/60 bg-amber-500/5',
  critical: 'border-red-500/60 bg-red-500/5',
};

export function Editor({
  notice,
  onSaved,
  onCancel,
}: {
  notice: AdminNotice | null;
  onSaved: (item: AdminNotice) => void;
  onCancel: () => void;
}) {
  const cache = useQueryClient();
  const [initial] = React.useState(() => initialForm(notice));
  const [form, setForm] = React.useState(initial);
  const [error, setError] = React.useState('');
  const headlineRef = React.useRef<HTMLInputElement>(null);
  const errorRef = React.useRef<HTMLParagraphElement>(null);
  const changed = JSON.stringify(initial) !== JSON.stringify(form);
  const liveEdit = notice?.status === 'published';
  function patch<K extends keyof FormState>(k: K, v: FormState[K]) {
    setError('');
    setForm((current) => ({ ...current, [k]: v }));
  }
  React.useEffect(() => {
    headlineRef.current?.focus();
  }, []);
  const navigation = useBlocker({
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname,
    disabled: !changed,
    enableBeforeUnload: changed,
    withResolver: true,
  });
  const mutation = useMutation({
    mutationFn: (value: Parameters<typeof saveNotice>[1]) =>
      saveNotice(notice, value),
    onSuccess: ({ notice: saved }) => onSaved(saved),
    onError: (err) => {
      if (err instanceof APIError && err.status === 409) {
        // A later reopen must load the newer revision, not repeat the conflict.
        void cache.invalidateQueries({ queryKey: noticesKey });
      }
      setError(
        err instanceof APIError && err.status === 409
          ? 'Someone else changed this notice. Your text is still here. Copy the edits you need, then reopen the latest notice.'
          : err instanceof Error
            ? err.message
            : 'The notice could not be saved. Your draft is still here.'
      );
    },
  });
  React.useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  const cancelDialog = useConfirmationDialog({
    title: 'Discard unsaved changes?',
    description: 'The version stored on the server will not change.',
    actionText: 'Discard changes',
    onConfirm: onCancel,
  });
  function persist() {
    const result = noticeInput(form, notice);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    mutation.mutate(result.value);
  }
  const liveDialog = useConfirmationDialog({
    title: 'Update this published notice?',
    description:
      'The new text and placement will replace the current notice for viewers. Their inbox can show the updated message as unread.',
    actionText: 'Update notice',
    actionIntent: 'primary',
    onConfirm: persist,
  });
  return (
    <>
      <Modal
        open={navigation.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) navigation.reset?.();
        }}
        title="Leave the editor?"
        description="Your unsaved changes will be discarded."
        descriptionClass="text-[--muted-highlight]"
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button intent="gray-subtle" onClick={() => navigation.reset?.()}>
            Keep editing
          </Button>
          <Button intent="alert-outline" onClick={() => navigation.proceed?.()}>
            Discard and leave
          </Button>
        </div>
      </Modal>
      <ConfirmationDialog {...cancelDialog} />
      <ConfirmationDialog {...liveDialog} />
      <form
        className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]"
        onSubmit={(e) => {
          e.preventDefault();
          if (mutation.isPending) return;
          const result = noticeInput(form, notice);
          if ('error' in result) {
            setError(result.error);
            return;
          }
          if (liveEdit) liveDialog.open();
          else persist();
        }}
      >
        <div className="min-w-0 space-y-4">
          <Card className="space-y-4 p-4 sm:p-6">
            <header>
              <h2 className="text-lg font-semibold">
                {notice ? 'Edit notice' : 'New notice'}
              </h2>
              <p className="mt-1 text-sm text-[--muted-highlight]">
                {liveEdit
                  ? 'Changes affect the published notice.'
                  : 'Save a draft, then publish when it is ready.'}
              </p>
            </header>
            <TextInput
              ref={headlineRef}
              label="Headline"
              value={form.title}
              required
              maxLength={NOTICE_LIMITS.title}
              onValueChange={(v) => patch('title', v)}
            />
            <Textarea
              label="Message"
              value={form.body}
              required
              maxLength={NOTICE_LIMITS.body}
              onValueChange={(v) => patch('body', v)}
            />
            <NativeSelect
              label="Severity"
              value={form.severity}
              options={Object.entries(SEVERITY_LABELS).map(
                ([value, label]) => ({ value, label })
              )}
              onChange={(e) => patch('severity', e.target.value as Severity)}
            />
          </Card>
          <Card className="space-y-4 p-4 sm:p-6">
            <fieldset className="min-w-0 space-y-3">
              <legend className="text-base font-semibold">
                Where should it appear?
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(['everyone', 'title'] as const).map((scope) => (
                  <label
                    key={scope}
                    className={`flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border px-3 py-3 text-sm ${form.scope === scope ? 'border-brand-500/70 bg-brand-500/5' : 'border-[--border]'}`}
                  >
                    <input
                      name="notice-placement"
                      type="radio"
                      value={scope}
                      checked={form.scope === scope}
                      className="mt-1 accent-[--brand]"
                      onChange={() => {
                        setError('');
                        setForm((current) => ({
                          ...current,
                          scope,
                          target: null,
                          banner: false,
                          notifyDevice: false,
                        }));
                      }}
                    />
                    <span>
                      <span className="block font-semibold">
                        {scope === 'everyone' ? 'Everyone' : 'One title'}
                      </span>
                      <span className="text-xs text-[--muted-highlight]">
                        {scope === 'everyone'
                          ? 'All viewer inboxes'
                          : 'Only on its details page'}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {form.scope === 'title' ? (
              <TargetPicker
                target={form.target}
                onChange={(v) => patch('target', v)}
              />
            ) : (
              <>
                <label className="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    checked={form.banner}
                    onChange={(e) => patch('banner', e.target.checked)}
                    className="mt-1 size-4 shrink-0 accent-[--brand]"
                  />
                  <span>
                    <span className="block text-sm font-semibold">
                      Show a banner
                    </span>
                    <span className="text-xs text-[--muted-highlight]">
                      Highlight this notice above the catalog.
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    checked={!!form.notifyDevice}
                    onChange={(e) => patch('notifyDevice', e.target.checked)}
                    className="mt-1 size-4 shrink-0 accent-[--brand]"
                  />
                  <span>
                    <span className="block text-sm font-semibold">
                      Send device notifications
                    </span>
                    <span className="text-xs text-[--muted-highlight]">
                      Android and Desktop apps check periodically for unread
                      notices. Only devices with notifications enabled receive
                      them. Editing a live notice can notify viewers again.
                    </span>
                  </span>
                </label>
              </>
            )}
          </Card>
          <Card className="space-y-3 p-4 sm:p-6">
            <h2 className="text-base font-semibold">
              Schedule{' '}
              <span className="text-xs font-normal text-[--muted-highlight]">
                Optional
              </span>
            </h2>
            <p className="text-xs text-[--muted-highlight]">
              Times are local to this device ({zone}). Omit the start to show it
              on publication, or the end to keep it visible until withdrawn.
            </p>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <TextInput
                  label="Start time"
                  type="datetime-local"
                  value={form.start}
                  onValueChange={(v) => patch('start', v)}
                />
              </div>
              <div className="min-w-0">
                <TextInput
                  label="End time"
                  type="datetime-local"
                  value={form.end}
                  onValueChange={(v) => patch('end', v)}
                />
              </div>
            </div>
          </Card>
          {error && (
            <p
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm"
            >
              {error}
            </p>
          )}
        </div>
        <aside className="min-w-0 lg:sticky lg:top-4 lg:self-start">
          <Card className="space-y-3 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <BiShow aria-hidden /> Viewer preview
            </h2>
            <div
              className={`space-y-2 rounded-lg border-l-4 p-3 ${previewStyle[form.severity]}`}
            >
              <p className="text-xs font-semibold">
                {SEVERITY_LABELS[form.severity]}
              </p>
              <h3 className="break-words font-semibold">
                {form.title.trim() || 'Your headline'}
              </h3>
              <p className="whitespace-pre-wrap break-words text-sm">
                {form.body.trim() || 'Your message will appear here.'}
              </p>
            </div>
            <p className="flex items-start gap-2 text-xs text-[--muted-highlight]">
              <BiBroadcast className="mt-0.5 shrink-0" aria-hidden />
              <span className="break-words">
                {form.scope === 'everyone'
                  ? [
                      'Inbox',
                      form.banner && 'Catalog banner',
                      form.notifyDevice && 'Device notifications',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : form.target
                    ? `${form.target.label} · ${kindLabel(form.target.kind)} · ${PROVIDERS[form.target.provider]} ${form.target.id}`
                    : 'Choose a title to place this notice.'}
              </span>
            </p>
          </Card>
        </aside>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            intent="primary"
            loading={mutation.isPending}
            disabled={mutation.isPending || (!!notice && !changed)}
          >
            {notice ? 'Save changes' : 'Save draft'}
          </Button>
          <Button
            intent="gray-subtle"
            disabled={mutation.isPending}
            onClick={() => (changed ? cancelDialog.open() : onCancel())}
          >
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
