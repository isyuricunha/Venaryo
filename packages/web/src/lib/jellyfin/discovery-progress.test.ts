/* eslint-disable lingui/no-unlocalized-strings -- protocol fixtures */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readDiscoveryResponse,
  readSearchResponse,
  type DiscoveryProgress,
} from './discovery-progress.js';

const result = {
  MediaSources: [{ Id: 'one', Name: 'Vídeo' }],
  PlaySessionId: 'session',
};
const frame = (value: object) => JSON.stringify(value) + '\n';
test('delivers progress before the full reply and handles split UTF-8 frames', async () => {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream({
      start(c) {
        controller = c;
      },
    })
  );
  const observed: DiscoveryProgress[] = [];
  let resolveFirst!: () => void;
  const first = new Promise<void>((r) => {
    resolveFirst = r;
  });
  let finished = false;
  const pending = readDiscoveryResponse(response, (p) => {
    observed.push(p);
    resolveFirst();
  }).then((r) => {
    finished = true;
    return r;
  });
  controller.enqueue(
    encoder.encode(
      frame({ type: 'progress', phase: 'fetching', completed: 0, total: 2 })
    )
  );
  await first;
  assert.equal(finished, false);
  const bytes = encoder.encode(
    frame({ type: 'progress', phase: 'processing', completed: 1, total: 2 }) +
      frame({ type: 'result', data: result })
  );
  for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
  controller.close();
  assert.deepEqual(await pending, result);
  assert.deepEqual(observed, [
    { phase: 'fetching', completed: 0, total: 2 },
    { phase: 'processing', completed: 1, total: 2 },
  ]);
});
test('rejects incomplete, invalid, duplicate and out-of-bounds replies', async () => {
  for (const raw of [
    frame({ type: 'progress', phase: 'fetching', completed: 1, total: 1 }),
    frame({ type: 'progress', phase: 'fetching', completed: 2, total: 1 }),
    frame({ type: 'result', data: { MediaSources: [] } }),
    frame({ type: 'result', data: result }).trimEnd(),
    frame({ type: 'result', data: result }) +
      frame({ type: 'result', data: result }),
    'x'.repeat(16 * 1024 * 1024 + 1),
  ])
    await assert.rejects(readDiscoveryResponse(new Response(raw), () => {}));
});

test('search previews pin surviving results and never complete a truncated stream', async () => {
  const preview = frame({
    type: 'progress',
    data: { Items: [{ Id: 'b' }, { Id: 'gone' }] },
  });
  const final = frame({
    type: 'result',
    data: { Items: [{ Id: 'a' }, { Id: 'b', Name: 'Final' }] },
  });
  const seen: unknown[] = [];
  const data = await readSearchResponse(new Response(preview + final), (p) =>
    seen.push(p)
  );
  assert.equal(seen.length, 1);
  assert.deepEqual(data, { Items: [{ Id: 'b', Name: 'Final' }, { Id: 'a' }] });
  await assert.rejects(readSearchResponse(new Response(preview), () => {}));
});

test('later frames remove superseded warm and duplicate cards before the final reply', async () => {
  const ids = (values: string[]) => ({ Items: values.map((Id) => ({ Id })) });
  const body =
    frame({ type: 'progress', data: ids(['warm', 'b']) }) +
    frame({ type: 'progress', data: ids(['a', 'b']) }) +
    frame({ type: 'result', data: ids(['a', 'b']) });
  const seen: string[][] = [];
  const result = await readSearchResponse<ReturnType<typeof ids>>(
    new Response(body),
    (p) => seen.push(p.Items.map((x) => x.Id))
  );
  assert.deepEqual(seen, [
    ['warm', 'b'],
    ['b', 'a'],
  ]);
  assert.deepEqual(result.Items, ids(['b', 'a']).Items);
});

test('a ranked final snapshot can promote a late exact match without rearranging previews', async () => {
  const reply = (values: string[]) => ({ Items: values.map((Id) => ({ Id })) });
  const preview =
    frame({ type: 'progress', data: reply(['weak-a', 'weak-b']) }) +
    frame({
      type: 'progress',
      relevanceOrder: true,
      data: reply(['exact', 'weak-b', 'weak-a']),
    });
  const final = reply(['exact', 'weak-b', 'weak-a']);
  const all: string[][] = [];
  const actual = await readSearchResponse<typeof final>(
    new Response(
      preview + frame({ type: 'result', relevanceOrder: true, data: final })
    ),
    (snapshot) => all.push(snapshot.Items.map((item) => item.Id))
  );
  assert.deepEqual(all, [
    ['weak-a', 'weak-b'],
    ['weak-a', 'weak-b', 'exact'],
  ]);
  assert.deepEqual(actual, final);
});
