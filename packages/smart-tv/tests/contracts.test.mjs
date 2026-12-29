import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const get = (path) => readFileSync(new URL('../' + path, import.meta.url));
const json = (path) => JSON.parse(get(path));
const app = json('webos/appinfo.json');
const service = json('webos-service/services.json');

test('webOS app, service and browser agree on the packaged Luna identity', () => {
  assert.equal(app.title, 'Venaryo');
  assert.equal(app.id, 'io.github.isyuricunha.venaryo');
  assert.equal(app.main, 'index.html');
  assert.equal(service.id, app.id + '.service');
  assert.equal(service.services[0].name, service.id);
  assert.equal(json('webos-service/package.json').name, service.id);
  const client = get('../web/src/lib/hosts/webos/service.ts').toString();
  assert.ok(client.includes('luna://' + service.id + '/fetch'));
});

test('Tizen declares a distinct stable identity, target and local entry point', () => {
  const config = get('tizen/config.xml').toString();
  assert.match(
    config,
    /id="VenaryoTV1\.Venaryo" package="VenaryoTV1" required_version="7\.0"/
  );
  assert.match(config, /<name>Venaryo<\/name>/);
  assert.match(config, /<content src="index\.html"/);
  assert.doesNotMatch(config, /AIOStreams|viren070/i);
});

test('launcher icons have the platform dimensions and a real PNG header', () => {
  for (const [path, size] of [
    ['webos/icon.png', 80],
    ['webos/largeIcon.png', 130],
    ['tizen/icon.png', 117],
  ]) {
    const bytes = get(path);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
});

function boot(userAgent = 'Chrome/94', language = 'pt-BR') {
  const listeners = {};
  const pending = [];
  const document = {
    activeElement: null,
    getElementById() {
      return null;
    },
    addEventListener(name, handler) {
      listeners[name] = handler;
    },
    createElement(tag) {
      return {
        tag,
        style: {},
        attrs: {},
        children: [],
        setAttribute(key, value) {
          this.attrs[key] = value;
        },
        appendChild(child) {
          this.children.push(child);
          this.firstChild = this.children[0];
          child.parentNode = this;
        },
        removeChild(child) {
          this.children = this.children.filter((item) => item !== child);
        },
        getElementsByTagName(name) {
          return this.children.flatMap((item) =>
            item.tag === name ? [item] : item.getElementsByTagName(name)
          );
        },
        focus() {
          document.activeElement?.onblur?.();
          document.activeElement = this;
          this.onfocus?.();
        },
        click() {
          this.onclick();
        },
      };
    },
  };
  document.body = document.createElement('body');
  const state = { exits: 0, retries: 0 };
  const window = {
    addEventListener(name, fn) {
      listeners[name] = fn;
    },
    webOSSystem: {
      platformBack() {
        state.exits++;
      },
    },
  };
  vm.runInNewContext(get('boot.js').toString(), {
    window,
    document,
    navigator: { userAgent, language },
    setTimeout(fn) {
      pending.push(fn);
    },
    location: {
      reload() {
        state.retries++;
      },
    },
  });
  const key = (keyCode) =>
    listeners.keydown({
      keyCode,
      preventDefault() {},
      stopImmediatePropagation() {},
    });
  return { listeners, pending, document, state, key };
}

test('normal launcher boot does not block focus with an overlay', () => {
  const { document } = boot();
  assert.equal(document.body.children.length, 0);
});

test('old engine can try the app or exit with the remote', () => {
  const { listeners, document, key, state } = boot('Chrome/87');
  listeners.DOMContentLoaded();
  const dialog = document.body.children[0];
  assert.equal(dialog.attrs.role, 'alertdialog');
  assert.equal(document.activeElement.textContent, 'Abrir mesmo assim');
  key(39);
  key(13);
  assert.equal(state.exits, 1);
  key(37);
  key(13);
  assert.equal(document.body.children.length, 0);
});

test('startup failure is localized, retryable and does not disclose diagnostics', () => {
  const { listeners, pending, document, key, state } = boot();
  listeners.error({
    message: 'PRIVATE MARKER',
    filename: 'PRIVATE MARKER',
    target: {},
  });
  pending.shift()();
  const dialog = document.body.children[0];
  assert.ok(
    dialog.children.some(
      (item) => item.textContent === 'O Venaryo não conseguiu abrir'
    )
  );
  assert.ok(
    dialog.children.every(
      (item) => !item.textContent?.includes('PRIVATE MARKER')
    )
  );
  key(13);
  assert.equal(state.retries, 1);
  key(461);
  assert.equal(state.exits, 1);
});
