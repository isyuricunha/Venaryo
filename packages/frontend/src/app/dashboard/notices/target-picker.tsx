import React from 'react';
import { BiCheckCircle, BiSearchAlt } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { TextInput } from '@aiostreams/ui/text-input';
import { NativeSelect } from '@aiostreams/ui/native-select';
import { useTargets } from './queries';
import {
  kindLabel,
  NOTICE_LIMITS,
  pickTarget,
  PROVIDERS,
  targetKey,
  targetValid,
  type NoticeTarget,
  type SearchHit,
} from './model';

function TargetDescription({ target }: { target: SearchHit }) {
  return (
    <>
      <span className="block break-words text-sm font-semibold">
        {target.label}
      </span>
      <span className="block break-words text-xs text-[--muted-highlight]">
        {[
          kindLabel(target.kind),
          target.year,
          PROVIDERS[target.provider] + ' ' + target.id,
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </>
  );
}

export function TargetPicker({
  target,
  onChange,
}: {
  target: NoticeTarget | null;
  onChange: (value: NoticeTarget | null) => void;
}) {
  const [query, setQuery] = React.useState('');
  const [settled, setSettled] = React.useState('');
  const [manual, setManual] = React.useState<NoticeTarget>({
    kind: 'series',
    provider: 'imdb',
    id: '',
    label: '',
  });
  const inputRef = React.useRef<HTMLInputElement>(null);
  const selectedRef = React.useRef<HTMLButtonElement>(null);
  const hitList = React.useRef<HTMLUListElement>(null);
  const typed = query.trim();
  // An explicitly namespaced ID belongs in the exact-ID form, not the
  // title index. Bare numbers must still search titles such as 1917 or 300.
  const prefixedId =
    /^(?:tt|imdb|tmdb|tvdb|kitsu|anilist|mal|anidb_id|anidbid|anidb|simkl|trakt)[:-]?\s*(?:tt)?[0-9]+$/i.test(
      typed
    );
  const numeric = /^[0-9]+$/.test(typed);
  React.useEffect(() => {
    const handle = setTimeout(() => setSettled(typed), 250);
    return () => clearTimeout(handle);
  }, [typed]);
  const showResults =
    !target && !prefixedId && typed.length >= 2 && typed === settled;
  const lookup = useTargets(settled, showResults);
  function choose(hit: SearchHit) {
    onChange(pickTarget(hit));
    setQuery('');
    requestAnimationFrame(() => selectedRef.current?.focus());
  }
  if (target)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[--border] p-3">
        <div className="flex min-w-0 items-start gap-2">
          <BiCheckCircle
            aria-hidden
            className="mt-0.5 shrink-0 text-[--brand]"
            size={19}
          />
          <div className="min-w-0">
            <TargetDescription target={target} />
          </div>
        </div>
        <Button
          ref={selectedRef}
          intent="gray-subtle"
          size="sm"
          onClick={() => {
            onChange(null);
            setQuery('');
            setSettled('');
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
        >
          Change title
        </Button>
      </div>
    );
  return (
    <div className="space-y-3">
      <TextInput
        ref={inputRef}
        type="search"
        label="Search the catalog"
        placeholder="Search by title"
        value={query}
        maxLength={100}
        onValueChange={setQuery}
        leftIcon={<BiSearchAlt aria-hidden />}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && showResults) {
            const first = hitList.current?.querySelector('button');
            if (first) {
              e.preventDefault();
              first.focus();
            }
          }
          if (e.key === 'Enter') e.preventDefault();
        }}
      />
      <div aria-live="polite" className="text-xs text-[--muted-highlight]">
        {prefixedId
          ? 'Provider IDs are entered below, not searched by title.'
          : typed.length < 2
            ? 'Enter at least two title characters. Compare the year (when listed) and provider ID. To enter an ID directly, use the form below.'
            : !showResults || lookup.isPending
              ? 'Looking up titles…'
              : lookup.isError
                ? 'Catalog search is unavailable.'
                : lookup.data.items.length
                  ? `${lookup.data.items.length} matching titles. Choose one below.`
                  : 'No matching title in the local catalog. You can enter its exact Venaryo catalog ID instead.'}
        {numeric && (
          <span className="mt-1 block">
            This number may be a title or release year. If it is a provider ID,
            use the exact catalog ID form below.
          </span>
        )}
      </div>
      {showResults && lookup.isError && (
        <Button
          intent="gray-subtle"
          size="sm"
          onClick={() => void lookup.refetch()}
        >
          Retry search
        </Button>
      )}
      {showResults && lookup.data && lookup.data.items.length > 0 && (
        <ul
          aria-label="Matching titles"
          ref={hitList}
          className="max-h-64 overflow-auto divide-y divide-[--border] rounded-lg border border-[--border]"
        >
          {lookup.data.items.map((hit) => (
            <li key={targetKey(hit)}>
              <button
                type="button"
                onClick={() => choose(hit)}
                className="block w-full px-3 py-2 text-left hover:bg-brand-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[--brand]"
              >
                <TargetDescription target={hit} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <details className="rounded-lg border border-[--border] px-3 py-2">
        <summary className="cursor-pointer py-1 text-sm font-medium">
          Enter an exact catalog ID
        </summary>
        <div className="mt-2 space-y-3 pb-2">
          <p className="text-xs text-[--muted-highlight]">
            To select by ID instead of title search, use the media type,
            provider, and ID of the exact Venaryo catalog entry. A copied ID
            from another provider for the same title will not match. The display
            name is only a label.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <NativeSelect
              label="Media type"
              value={manual.kind}
              options={[
                { value: 'movie', label: 'Movie (including anime films)' },
                { value: 'series', label: 'Series (including anime series)' },
              ]}
              onChange={(e) =>
                setManual({
                  ...manual,
                  kind: e.target.value as NoticeTarget['kind'],
                  id: '',
                })
              }
            />
            <NativeSelect
              label="Catalog provider"
              value={manual.provider}
              options={Object.entries(PROVIDERS).map(([value, label]) => ({
                value,
                label,
              }))}
              onChange={(e) =>
                setManual({
                  ...manual,
                  provider: e.target.value as NoticeTarget['provider'],
                  id: '',
                })
              }
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput
              label="Provider ID"
              maxLength={24}
              placeholder={manual.provider === 'imdb' ? 'tt1234567' : '12345'}
              value={manual.id}
              onValueChange={(id) => setManual({ ...manual, id: id.trim() })}
            />
            <TextInput
              label="Title for your records"
              maxLength={NOTICE_LIMITS.label}
              value={manual.label}
              onValueChange={(label) => setManual({ ...manual, label })}
            />
          </div>
          <Button
            intent="gray-subtle"
            disabled={!targetValid(manual)}
            onClick={() => choose({ ...manual, label: manual.label.trim() })}
          >
            Use this title
          </Button>
        </div>
      </details>
    </div>
  );
}
