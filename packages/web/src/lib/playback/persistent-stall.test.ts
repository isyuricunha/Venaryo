/* eslint-disable lingui/no-unlocalized-strings -- synthetic test descriptors */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { recoveryQueryScope } from '../jellyfin/recovery-query.js';
import { candidateAfterDiscovery } from './venaryo-automatic.js';
import type { SourceInfo } from '../jellyfin/types.js';
import { captureRecovery, recoveredTrack } from './recovery-preferences.js';
import {
  browserRecoveryDescriptor,
  exactRecoverySource,
  rememberResumeEvidence,
  matchesResumeEvidence,
  nextLiveCandidate,
  persistentStallCandidate,
  scopedVersionLookup,
} from './persistent-stall.js';

const source = (id: string, extra: Partial<SourceInfo> = {}): SourceInfo => ({
  Id: id,
  Type: 'Default',
  Path: 'https://media.example.test/' + id + '.mp4',
  IsRemote: true,
  SupportsDirectPlay: true,
  SupportsTranscoding: false,
  RunTimeTicks: 400_000_000,
  VenaryoSourceRuntimeVerified: true,
  MediaStreams: [{ Type: 'Audio', Language: 'por', Codec: 'aac', Index: 1 }],
  ...extra,
});
test('a named handoff gets a new read, while its own rerenders share it and ordinary plays stay cached', () => {
  const earlier = {},
    later = {};
  assert.equal(recoveryQueryScope(undefined, 'named'), undefined);
  assert.equal(recoveryQueryScope(earlier, undefined), undefined);
  const key = recoveryQueryScope(earlier, 'named');
  assert.equal(recoveryQueryScope(earlier, 'named'), key);
  assert.notEqual(recoveryQueryScope(later, 'named'), key);
});
const prior = source('one');
const next = source('two');
test('a vanished, duplicated or changed recovery handoff cannot substitute the first named response', () => {
  assert.equal(
    exactRecoverySource([prior], 'two', 8000, 40000, false),
    undefined
  );
  assert.equal(
    exactRecoverySource([prior, next, next], 'two', 8000, 40000, false),
    undefined
  );
  assert.equal(
    exactRecoverySource(
      [prior, source('two', { RunTimeTicks: 110_000_000 })],
      'two',
      8000,
      40000,
      false
    ),
    undefined
  );
  assert.equal(
    exactRecoverySource(
      [prior, source('two', { VenaryoSourceRuntimeVerified: undefined })],
      'two',
      8000,
      40000,
      false
    ),
    undefined
  );
  assert.equal(
    exactRecoverySource([prior, next], 'two', 8000, 40000, false),
    next
  );
  assert.equal(
    exactRecoverySource([prior, next], 'two', 0, 0, true),
    undefined
  );
  const live = source('two', { IsInfiniteStream: true });
  assert.equal(exactRecoverySource([live], 'two', 0, 0, true), live);
  assert.equal(exactRecoverySource([live], 'two', 8000, 0, true), undefined);
});
test('persistent stall chooses only an ordered, compatible direct alternate', () => {
  assert.equal(
    persistentStallCandidate([prior, next], prior, 8000, 40000),
    next
  );
  assert.equal(
    persistentStallCandidate([next, prior], prior, 8000, 40000),
    undefined
  );
  assert.equal(persistentStallCandidate([next], prior, 8000, 40000), undefined);
  assert.equal(
    persistentStallCandidate([prior, prior, next], prior, 8000, 40000),
    undefined
  );
  assert.equal(
    persistentStallCandidate([prior, next, next], prior, 8000, 40000),
    undefined
  );
  assert.equal(
    persistentStallCandidate([prior, next], prior, 39500, 40000),
    undefined
  );
  assert.equal(
    persistentStallCandidate([prior, next], prior, 8000, Infinity),
    undefined
  );
});
test('preserves different durations, track semantics and restricted delivery instead of guessing', () => {
  for (const candidate of [
    source('two', { RunTimeTicks: undefined }),
    source('two', { RunTimeTicks: 500_000_000 }),
    source('two', { Path: prior.Path }),
    source('two', { Path: 'file:///private' }),
    source('two', { SupportsDirectPlay: false }),
    source('two', { Path: 'https://someone:secret@media.example.test/file' }),
    source('two', { VenaryoRequiresMediation: true }),
    source('two', { IsInfiniteStream: true }),
    source('two', { RequiredHttpHeaders: { Authorization: 'fixture' } }),
  ]) {
    assert.equal(
      persistentStallCandidate([prior, candidate], prior, 8000, 40000),
      undefined
    );
  }
});
test('chooses named plans without taking capabilities for delivered transports', () => {
  const direct = source('direct', { SupportsTranscoding: true });
  const converted = source('converted', {
    Path: undefined,
    SupportsDirectPlay: false,
    SupportsTranscoding: true,
    TranscodingUrl: '/jellyfin/Videos/fixture/master.m3u8',
  });
  const opaque = source('opaque', {
    VenaryoRequiresMediation: true,
    Path: '',
    SupportsDirectPlay: false,
    aiostreams: { id: 'opaque' } as NonNullable<SourceInfo['aiostreams']>,
  });
  for (const candidate of [direct, converted, opaque]) {
    assert.equal(browserRecoveryDescriptor(candidate), true);
    assert.equal(
      persistentStallCandidate([prior, candidate], prior, 5000, 40000),
      candidate
    );
  }
  for (const candidate of [
    { ...opaque, Id: 'other' },
    { ...opaque, Path: 'https://unexpected.example.test' },
    { ...opaque, RequiredHttpHeaders: { Cookie: 'fixture' } },
    { ...converted, TranscodingUrl: '//outside.example.test/transcode' },
    { ...converted, TranscodingUrl: 'https://outside.example.test/transcode' },
    { ...converted, TranscodingUrl: '/\\\\outside.example.test/transcode' },
    { ...direct, Path: 'file:///private' },
    { ...direct, IsInfiniteStream: true },
  ])
    assert.equal(browserRecoveryDescriptor(candidate), false);
});
test('startup may advance to an unknown duration; a nonzero resume cannot', () => {
  const candidate = source('two', { RunTimeTicks: undefined });
  assert.equal(
    persistentStallCandidate([prior, candidate], prior, 0, 0),
    candidate
  );
  assert.equal(
    persistentStallCandidate([prior, candidate], prior, 1000, 40000),
    undefined
  );
  assert.equal(
    persistentStallCandidate([prior, next], prior, 1000, 0),
    undefined
  );
});
test('a shared title estimate cannot prove that a different cut can resume the bookmark', () => {
  const titleOnly = { ...next, VenaryoSourceRuntimeVerified: undefined };
  const priorTitleOnly = { ...prior, VenaryoSourceRuntimeVerified: undefined };
  assert.equal(
    persistentStallCandidate([prior, titleOnly], prior, 11000, 40000),
    undefined
  );
  assert.equal(
    persistentStallCandidate(
      [priorTitleOnly, next],
      priorTitleOnly,
      11000,
      40000
    ),
    undefined
  );
  assert.equal(
    persistentStallCandidate([prior, titleOnly], prior, 0, 40000),
    titleOnly
  );
  // The active presentation may already have its own exact authenticated probe,
  // even when the newly listed title only repeats a catalog estimate.
  assert.equal(
    persistentStallCandidate([priorTitleOnly, next], prior, 11000, 40000),
    next
  );
  const differentPrior = { ...prior, RunTimeTicks: 700_000_000 };
  assert.equal(
    persistentStallCandidate([differentPrior, next], prior, 11000, 40000),
    undefined
  );
  assert.equal(
    persistentStallCandidate(
      [differentPrior, next],
      differentPrior,
      11000,
      40000
    ),
    undefined
  );
});
test('live candidates do not borrow VOD timelines or wrap after a missing channel', () => {
  const a = source('a', { IsInfiniteStream: true }),
    b = source('b', { IsInfiniteStream: true });
  const c = source('c', { IsInfiniteStream: true });
  assert.equal(nextLiveCandidate([a, next, b, c], 'a', ['a', 'b']), c);
  assert.equal(nextLiveCandidate([a, next, b], 'unlisted', []), undefined);
  assert.equal(nextLiveCandidate([a, b, a], 'a', []), undefined);
  assert.equal(nextLiveCandidate([a, b, b], 'a', []), undefined);
  assert.equal(nextLiveCandidate([a, next], 'a', []), undefined);
});
test('late shared lookup cannot replace a changed or cancelled playback action', async () => {
  for (const mode of ['cancel', 'owner', 'resume', 'valid'] as const) {
    let owns = true;
    let accepted = 0;
    const controller = new AbortController();
    let finish!: (value: string) => void;
    const held = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const pending = scopedVersionLookup(
      () => owns,
      () => held,
      () => {
        accepted++;
        return true;
      },
      controller.signal
    );
    if (mode === 'cancel') controller.abort();
    if (mode === 'owner' || mode === 'resume') owns = false;
    finish('two');
    assert.equal(await pending, mode === 'valid');
    assert.equal(accepted, mode === 'valid' ? 1 : 0);
  }
});
test('a stalled or cancelled shared lookup stops promptly and its late result cannot take over', async () => {
  for (const cancelled of [true, false]) {
    let settle!: (v: string) => void;
    const held = new Promise<string>((res) => {
      settle = res;
    });
    const controller = new AbortController();
    let dispatched = 0;
    const pending = scopedVersionLookup(
      () => true,
      () => held,
      () => {
        dispatched++;
        return true;
      },
      controller.signal,
      10
    );
    if (cancelled) controller.abort();
    assert.equal(await pending, false);
    settle('two');
    await Promise.resolve();
    assert.equal(dispatched, 0);
  }
});
test('track order and codec may change but available subtitle roles and audio selection must match', () => {
  const a = { Type: 'Audio' as const, Language: 'por', Codec: 'aac', Index: 1 };
  const b = {
    Type: 'Subtitle' as const,
    Language: 'por',
    IsForced: true,
    Index: 2,
  };
  const first = source('a', { MediaStreams: [a, b] });
  const second = source('b', {
    MediaStreams: [
      { ...b, Index: 1 },
      { ...a, Index: 2, Codec: 'opus' },
      { ...a, Codec: 'aac', Index: 3 },
    ],
  });
  assert.equal(
    persistentStallCandidate([first, second], first, 1000, 40000),
    second
  );
  const other = { ...second, MediaStreams: [{ ...b, IsForced: false }, a] };
  assert.equal(
    persistentStallCandidate([first, other], first, 1000, 40000),
    undefined
  );
});

test('owned ranked recovery can keep a measured bookmark even when the old version vanished', () => {
  assert.equal(persistentStallCandidate([next], prior, 8000, 40000), undefined);
  assert.equal(
    persistentStallCandidate([next], prior, 8000, 40000, [next]),
    next
  );
  const changed = source('two', { RunTimeTicks: 500_000_000 });
  assert.equal(
    persistentStallCandidate([changed], prior, 8000, 40000, [changed]),
    undefined
  );
  assert.equal(
    persistentStallCandidate([next, next], prior, 8000, 40000, [next]),
    undefined
  );
  assert.equal(
    persistentStallCandidate([], prior, 8000, 40000, [next]),
    undefined
  );
});
test('remembered recovery checks verified runtime and track roles without storing private locators', () => {
  const audio = {
    Type: 'Audio' as const,
    Language: 'por',
    Title: 'Portuguese',
    Index: 1,
  };
  const pt = source('a', {
    MediaStreams: [audio],
    Path: 'https://example.test/hidden?token=secret',
  });
  const proof = rememberResumeEvidence(pt)!;
  assert.ok(proof.roles[0].match(/^[a-f0-9]{64}$/));
  assert.ok(
    !JSON.stringify(proof).includes('Portuguese') &&
      !JSON.stringify(proof).includes('secret')
  );
  const compatible = source('b', { MediaStreams: [{ ...audio, Index: 4 }] });
  assert.equal(matchesResumeEvidence(compatible, proof, 8000), true);
  assert.equal(
    matchesResumeEvidence(
      { ...compatible, VenaryoSourceRuntimeVerified: undefined },
      proof,
      8000
    ),
    false
  );
  assert.equal(
    matchesResumeEvidence(
      { ...compatible, RunTimeTicks: 800_000_000 },
      proof,
      8000
    ),
    false
  );
  assert.equal(
    matchesResumeEvidence(
      { ...compatible, MediaStreams: [{ ...audio, Language: 'eng' }] },
      proof,
      8000
    ),
    false
  );
  assert.equal(
    matchesResumeEvidence(compatible, { ...proof, roles: ['bogus'] }, 8000),
    false
  );
  assert.equal(rememberResumeEvidence({ ...pt, MediaStreams: [] }), undefined);
});

test('unknown audio or subtitle-only metadata cannot authorize a cross-source bookmark', () => {
  for (const streams of [
    [{ Type: 'Audio' as const, Index: 1 }],
    [{ Type: 'Audio' as const, Index: 1, Language: 'und' }],
    [{ Type: 'Subtitle' as const, Index: 2, Language: 'por' }],
    [],
  ]) {
    const old = source('old', { MediaStreams: streams });
    const alternate = source('candidate', { MediaStreams: streams });
    assert.equal(rememberResumeEvidence(old), undefined);
    assert.equal(
      persistentStallCandidate([old, alternate], old, 2000, 40000),
      undefined
    );
    assert.equal(
      persistentStallCandidate([old, alternate], old, 0, 40000),
      alternate
    );
    assert.equal(exactRecoverySource([old], old.Id!, 2000, 40000, false), old);
  }
  const evidence = rememberResumeEvidence(source('prior'))!;
  const noKnown = source('candidate', {
    MediaStreams: [{ Type: 'Audio', Index: 1, Language: 'und' }],
  });
  assert.equal(matchesResumeEvidence(noKnown, evidence, 2000), false);
  assert.equal(
    matchesResumeEvidence(
      source('candidate'),
      { ...evidence, audioRoles: [] },
      2000
    ),
    false
  );
});

test('a present Portuguese secondary track cannot prove the effective audio selection', () => {
  const pt = { Type: 'Audio' as const, Language: 'por', Index: 1 };
  const en = { Type: 'Audio' as const, Language: 'eng', Index: 2 };
  const old = source('old', { MediaStreams: [pt], DefaultAudioStreamIndex: 1 });
  const proof = rememberResumeEvidence(old)!;
  for (const candidate of [
    source('candidate', {
      MediaStreams: [{ ...en, IsDefault: true }, pt],
      DefaultAudioStreamIndex: 2,
    }),
    source('candidate', {
      MediaStreams: [pt, { ...en, IsDefault: true }],
      DefaultAudioStreamIndex: 2,
    }),
    source('candidate', {
      MediaStreams: [{ ...pt, IsDefault: true }, en],
      DefaultAudioStreamIndex: 1,
    }),
    source('candidate', {
      MediaStreams: [pt, { Type: 'Audio', Index: 2 }],
      DefaultAudioStreamIndex: 1,
    }),
  ]) {
    assert.equal(matchesResumeEvidence(candidate, proof, 2000), false);
    assert.equal(
      persistentStallCandidate([old, candidate], old, 2000, 40000),
      undefined
    );
    assert.equal(
      persistentStallCandidate([old, candidate], old, 0, 40000),
      candidate
    );
    assert.equal(
      exactRecoverySource([candidate], candidate.Id!, 2000, 40000, false),
      candidate
    );
  }
  const reordered = source('reordered', {
    MediaStreams: [
      { ...pt, Index: 3 },
      { ...pt, Index: 2, IsDefault: true },
    ],
    DefaultAudioStreamIndex: 2,
  });
  assert.equal(matchesResumeEvidence(reordered, proof, 2000), true);
  assert.equal(
    persistentStallCandidate([old, reordered], old, 2000, 40000),
    reordered
  );
});

test('a known actual selection can recover from multilingual audio to an equivalent unambiguous role', () => {
  const pt = { Type: 'Audio' as const, Language: 'por', Index: 1 };
  const en = { Type: 'Audio' as const, Language: 'eng', Index: 2 };
  const old = source('old', {
    MediaStreams: [{ ...en, IsDefault: true }, pt],
    DefaultAudioStreamIndex: 2,
  });
  const actual = JSON.stringify(['por', '', false, false, false]);
  assert.equal(rememberResumeEvidence(old), undefined);
  assert.equal(
    rememberResumeEvidence(
      old,
      JSON.stringify(['spa', '', false, false, false])
    ),
    undefined
  );
  const proof = rememberResumeEvidence(old, actual)!;
  assert.ok(proof.selectedAudioRole?.match(/^[a-f0-9]{64}$/));
  assert.ok(!JSON.stringify(proof).includes('por'));
  const ptOnly = source('pt', { MediaStreams: [{ ...pt, Index: 3 }] });
  const enOnly = source('en', { MediaStreams: [en] });
  const dual = source('dual', { MediaStreams: [pt, en] });
  assert.equal(matchesResumeEvidence(ptOnly, proof, 2000), true);
  assert.equal(matchesResumeEvidence(enOnly, proof, 2000), false);
  assert.equal(matchesResumeEvidence(dual, proof, 2000), false);
  const legacy = { ...proof, selectedAudioRole: undefined };
  assert.equal(matchesResumeEvidence(ptOnly, legacy, 2000), false);
  assert.equal(
    persistentStallCandidate(
      [old, enOnly, ptOnly],
      old,
      2000,
      40000,
      undefined,
      proof
    ),
    ptOnly
  );
  // A newly verified duration cannot supply a selected role which was not
  // positively established by the actual opened descriptor.
  assert.equal(
    rememberResumeEvidence(
      { ...old, VenaryoSourceRuntimeVerified: undefined },
      actual,
      { ...old, MediaStreams: [en] }
    ),
    undefined
  );
});

test('canonical source role agrees with actual recovery for equivalent language and empty title spellings', () => {
  const audio = { Type: 'Audio' as const, Language: 'pt-BR', Index: 1 };
  const old = source('old', { MediaStreams: [audio] });
  const next = source('next', {
    MediaStreams: [{ ...audio, Language: 'pt_BR', Title: '', Index: 4 }],
  });
  const before = {
    type: 'audio' as const,
    id: '1',
    label: 'PT',
    lang: 'pt-BR',
  };
  const after = { ...before, id: '4', lang: 'pt_BR', title: '' };
  const actual = captureRecovery(1, before.id, null, [before], []);
  assert.equal(recoveredTrack(actual.audio, 'audio', [after], [], true), '4');
  const proof = rememberResumeEvidence(old, actual.audio?.meaning)!;
  assert.equal(proof.roleVersion, 2);
  assert.equal(matchesResumeEvidence(next, proof, 2000), true);
  assert.equal(persistentStallCandidate([old, next], old, 2000, 40000), next);
  assert.equal(
    matchesResumeEvidence(old, rememberResumeEvidence(next)!, 2000),
    true
  );
  for (const changed of [
    { ...audio, Language: 'pt-PT' },
    { ...audio, Language: 'und' },
    { ...audio, Title: 'Commentary' },
    { ...audio, IsHearingImpaired: true },
  ]) {
    const candidate = source('candidate', { MediaStreams: [changed] });
    assert.equal(matchesResumeEvidence(candidate, proof, 2000), false);
    assert.equal(
      persistentStallCandidate([old, candidate], old, 0, 40000),
      candidate
    );
    assert.equal(
      exactRecoverySource([candidate], candidate.Id!, 2000, 40000, false),
      candidate
    );
  }
  const dual = source('dual', {
    MediaStreams: [{ ...audio, Language: 'eng', IsDefault: true }, audio],
  });
  assert.equal(matchesResumeEvidence(dual, proof, 2000), false);
});

test('legacy exact-spelling evidence remains safe and an unknown schema never authorizes replacement', () => {
  const role = createHash('sha256')
    .update(JSON.stringify(['Audio', 'pt-br', null, false, false]))
    .digest('hex');
  const legacy = { durationMs: 40000, roles: [role], audioRoles: [role] };
  const old = source('old', {
    MediaStreams: [{ Type: 'Audio', Language: 'pt-BR', Index: 1 }],
  });
  const exact = source('exact', { MediaStreams: old.MediaStreams });
  const alias = source('alias', {
    MediaStreams: [{ Type: 'Audio', Language: 'pt_BR', Title: '', Index: 1 }],
  });
  assert.equal(matchesResumeEvidence(exact, legacy, 2000), true);
  assert.equal(matchesResumeEvidence(alias, legacy, 2000), false);
  assert.equal(
    persistentStallCandidate([old, exact], old, 2000, 40000, undefined, legacy),
    exact
  );
  const malformed = { ...legacy, roleVersion: 3 } as unknown as ReturnType<
    typeof rememberResumeEvidence
  >;
  assert.equal(matchesResumeEvidence(exact, malformed!, 2000), false);
});

test('a lookup exhausted after timeout cannot start a second discovery', async () => {
  let settle!: (v: string[]) => void;
  const held = new Promise<string[]>((resolve) => {
    settle = resolve;
  });
  const reads: boolean[] = [];
  const result = scopedVersionLookup(
    () => true,
    (current) =>
      candidateAfterDiscovery(
        current,
        (refresh) => {
          reads.push(refresh);
          return held;
        },
        (sources) => sources[0]
      ),
    () => assert.fail('late result must not navigate'),
    undefined,
    10
  );
  assert.equal(await result, false);
  settle([]);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(reads, [false]);
});
