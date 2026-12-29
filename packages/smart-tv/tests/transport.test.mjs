import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import transport from '../webos-service/transport.js';

const app = 'io.github.isyuricunha.venaryo';
const simple = (options) =>
  transport.input({ url: 'https://source.invalid/media', ...options });

test('same-origin redirects retain authorized range headers; other origins keep only Range', () => {
  const request = simple({
    headers: { Range: 'bytes=0-99', 'X-Venaryo': 'fixture' },
  });
  const path = transport.redirect(request, '/asset', 302);
  assert.equal(path.headers['x-venaryo'], 'fixture');
  const other = transport.redirect(path, 'https://cdn.invalid/part', 302);
  assert.deepEqual(Object.keys(other.headers), ['range']);
  assert.equal(other.sharedOrigin, false);
  assert.equal(
    transport.redirect(other, 'https://source.invalid/again', 301).sharedOrigin,
    false
  );
});

test('bounded redirect and body policy', () => {
  let req = simple();
  for (let i = 0; i < 6; i++) req = transport.redirect(req, '/' + i, 302);
  assert.throws(() => transport.redirect(req, '/next', 302));
  const post = simple({ method: 'POST', body: 'fixture' });
  assert.equal(transport.redirect(post, '/new', 307).body, 'fixture');
  assert.equal(
    transport.redirect(post, 'https://cdn.invalid/file', 303).body,
    undefined
  );
  assert.throws(() =>
    transport.redirect(post, 'https://cdn.invalid/other', 307)
  );
  assert.throws(() =>
    transport.redirect(simple(), 'http://source.invalid/file', 301)
  );
});

function bridge() {
  const handlers = {};
  transport.register(
    {
      register(name, start, cancel) {
        assert.equal(name, 'fetch');
        Object.assign(handlers, { start, cancel });
      },
    },
    app
  );
  return handlers;
}
let sequence = 0;
function call(handlers, url, options = {}) {
  let finish;
  const records = [];
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const message = {
    uniqueToken: String(++sequence),
    sender: app,
    isSubscription: true,
    payload: { url, subscribe: true },
    respond(answer) {
      records.push(answer);
      if (answer.done || !answer.returnValue) finish(records);
    },
    ...options,
  };
  handlers.start(message);
  return { message, records, done };
}
async function fixture(t, receive) {
  const server = createServer(receive);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      })
  );
  return 'http://127.0.0.1:' + server.address().port;
}

test(
  'device bridge streams an actual 206 response and masks cross-origin landing URLs',
  { timeout: 3000 },
  async (t) => {
    let seen;
    const body = Buffer.from('Venaryo fixture bytes');
    const cdn = await fixture(t, (req, res) => {
      seen = req.headers;
      res.writeHead(206, {
        'content-range': 'bytes 0-20/21',
        'content-length': body.length,
      });
      res.end(body);
    });
    const origin = await fixture(t, (_req, res) => {
      res.writeHead(302, { location: cdn + '/file' });
      res.end();
    });
    const url = origin + '/alias';
    const req = call(bridge(), url, {
      payload: {
        url,
        headers: { Range: 'bytes=0-20', 'X-Venaryo': 'fixture' },
      },
    });
    const records = await req.done;
    assert.equal(records[0].status, 206);
    assert.equal(records[0].url, url);
    assert.equal(records[0].redirected, false);
    assert.equal(records[0].contentRange, 'bytes 0-20/21');
    assert.equal(seen.range, 'bytes=0-20');
    assert.equal(seen['x-venaryo'], undefined);
    assert.deepEqual(Buffer.from(records[1].data, 'base64'), body);
    assert.deepEqual(
      records.map((item) => item.n),
      [0, 1, 2]
    );
    assert.equal(records.at(-1).done, true);
  }
);

test(
  'a partial response is a failure, never a complete subtitle',
  { timeout: 3000 },
  async (t) => {
    const url = await fixture(t, (_req, res) => {
      res.writeHead(200, { 'content-length': 1024 });
      res.write('partial');
      setImmediate(() => res.destroy());
    });
    const records = await call(bridge(), url).done;
    assert.equal(
      records.some((item) => item.done),
      false
    );
    assert.equal(records.at(-1).fetchFailed, true);
  }
);

test(
  'cancelling before headers releases the socket and does not signal success',
  { timeout: 3000 },
  async (t) => {
    let accept, closeSocket;
    const accepted = new Promise((resolve) => {
      accept = resolve;
    });
    const closed = new Promise((resolve) => {
      closeSocket = resolve;
    });
    const url = await fixture(t, (req) => {
      req.once('close', closeSocket);
      accept();
    });
    const handlers = bridge();
    const req = call(handlers, url);
    await accepted;
    handlers.cancel(req.message);
    await closed;
    assert.deepEqual(req.records, []);
  }
);

test('only subscribed calls from the packaged app are served', async () => {
  for (const options of [
    { sender: 'another.app' },
    { isSubscription: false },
  ]) {
    const [answer] = await call(
      bridge(),
      'https://unreachable.invalid/',
      options
    ).done;
    assert.equal(answer.fetchFailed, true);
  }
});
