'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');
const supported = { 'http:': http, 'https:': https };
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const invalidHeaders = new Set([
  'host',
  'connection',
  'proxy-connection',
  'keep-alive',
  'upgrade',
  'expect',
  'transfer-encoding',
  'content-length',
  'trailer',
  'te',
  'proxy-authorization',
]);

function location(value, base) {
  if (typeof value !== 'string' || value.length > 8192) throw new Error();
  const target = new URL(value, base);
  if (!supported[target.protocol] || target.username || target.password)
    throw new Error();
  target.hash = '';
  return target;
}

function input(payload) {
  const url = location(payload.url);
  const method = payload.method || 'GET';
  const body = payload.body;
  if (method !== 'GET' && method !== 'POST') throw new Error();
  if (
    body !== undefined &&
    (method !== 'POST' ||
      typeof body !== 'string' ||
      Buffer.byteLength(body) > 65536)
  )
    throw new Error();
  const headers = Object.create(null);
  const entries = Object.entries(payload.headers || {});
  if (entries.length > 40) throw new Error();
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    if (
      invalidHeaders.has(key) ||
      typeof value !== 'string' ||
      value.length > 8192
    )
      throw new Error();
    // webOS 23 runs Node 12.22.2, before the exported http.validateHeader*
    // functions. Node also validates these when constructing the request.
    if (
      !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) ||
      /[^\t\x20-\x7e\x80-\xff]/.test(value)
    )
      throw new Error();
    headers[key] = value;
  }
  if (body !== undefined)
    headers['content-length'] = String(Buffer.byteLength(body));
  return { url, method, body, headers, sharedOrigin: true, hops: 0 };
}

function redirect(previous, address, status) {
  const url = location(address, previous.url);
  const sameOrigin = previous.url.origin === url.origin;
  if (
    previous.hops >= 6 ||
    (previous.url.protocol === 'https:' && url.protocol !== 'https:')
  ) {
    throw new Error();
  }
  const keepMethod = status === 307 || status === 308;
  if (!sameOrigin && keepMethod && previous.method !== 'GET') throw new Error();
  const headers = Object.create(null);
  for (const key of Object.keys(previous.headers)) {
    if (
      (!sameOrigin && key !== 'range') ||
      (!keepMethod &&
        ['content-length', 'content-type', 'content-encoding'].includes(key))
    )
      continue;
    headers[key] = previous.headers[key];
  }
  return {
    url,
    method: keepMethod ? previous.method : 'GET',
    body: keepMethod ? previous.body : undefined,
    headers,
    sharedOrigin: previous.sharedOrigin && sameOrigin,
    hops: previous.hops + 1,
  };
}

// This is a bounded companion for the TV's native player (subtitle ranges and
// trailer metadata), not a media proxy or a general-purpose Luna service.
function register(service, appId) {
  const active = new Map();
  const agents = {
    'http:': new http.Agent({
      keepAlive: true,
      maxSockets: 4,
      maxFreeSockets: 2,
    }),
    'https:': new https.Agent({
      keepAlive: true,
      maxSockets: 4,
      maxFreeSockets: 2,
    }),
  };
  service.register(
    'fetch',
    (message) => {
      const token = message.uniqueToken;
      const error = (text) => ({
        returnValue: false,
        fetchFailed: true,
        errorText: text,
      });
      if (
        message.sender !== appId ||
        !message.isSubscription ||
        typeof token !== 'string'
      ) {
        message.respond(error('This call requires the Venaryo TV app'));
        return;
      }
      if (active.size >= 4 || active.has(token)) {
        message.respond(error('The TV service is busy'));
        return;
      }
      let initial;
      try {
        initial = input(message.payload || {});
      } catch (_) {
        message.respond(error('Unsupported TV media request'));
        return;
      }

      let n = 0;
      let current;
      let finished = false;
      const timer = setTimeout(
        () => finish(error('The TV media read timed out')),
        90000
      );
      const send = (data) => {
        try {
          message.respond(Object.assign({ n: n++ }, data));
        } catch (_) {
          finish();
        }
      };
      function finish(data) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        active.delete(token);
        if (current && !(data && data.done)) current.destroy();
        if (data) send(data);
      }
      active.set(token, () => finish());

      function visit(next) {
        if (finished) return;
        const { url, method, headers, body } = next;
        let req;
        try {
          req = supported[url.protocol].request(
            url,
            { method, headers, agent: agents[url.protocol] },
            (res) => {
              if (finished || current !== req) {
                res.destroy();
                return;
              }
              if (
                redirectStatuses.has(res.statusCode) &&
                res.headers.location
              ) {
                res.destroy();
                try {
                  visit(redirect(next, res.headers.location, res.statusCode));
                } catch (_) {
                  finish(error('Unsupported media redirect'));
                }
                return;
              }
              // Consumers reuse landed URLs for later byte ranges. Never return
              // a redirected cross-origin destination to reuse original headers on.
              send({
                returnValue: true,
                status: res.statusCode,
                url: next.sharedOrigin ? url.href : initial.url.href,
                redirected: next.hops > 0 && next.sharedOrigin,
                retryAfter: res.headers['retry-after'] || null,
                contentRange: res.headers['content-range'] || null,
              });
              let held = [];
              let size = 0;
              let total = 0;
              const flush = () => {
                if (!size || finished) return;
                send({
                  returnValue: true,
                  data: Buffer.concat(held, size).toString('base64'),
                });
                held = [];
                size = 0;
              };
              res.on('data', (chunk) => {
                if (finished) return;
                total += chunk.length;
                if (total > 32 * 1024 * 1024) {
                  finish(error('TV media read is too large'));
                  return;
                }
                held.push(chunk);
                size += chunk.length;
                if (size >= 128 * 1024) flush();
              });
              res.on('end', () => {
                if (!res.complete) {
                  finish(error('Incomplete TV media response'));
                  return;
                }
                flush();
                finish({ returnValue: true, done: true });
              });
              res.on('aborted', () =>
                finish(error('Incomplete TV media response'))
              );
              res.on('error', () =>
                finish(error('The TV could not read this source'))
              );
            }
          );
          current = req;
          req.setTimeout(20000, () => {
            if (current === req) finish(error('The TV media read timed out'));
          });
          req.on('error', () => {
            if (current === req)
              finish(error('The TV could not reach this source'));
          });
          req.end(body);
        } catch (_) {
          finish(error('The TV could not open this source'));
        }
      }
      visit(initial);
    },
    (message) => {
      const cancel = active.get(message.uniqueToken);
      if (cancel) cancel();
    }
  );
}

module.exports = { register, input, redirect };
