const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.resolve(__dirname, '../../main/assets/spelling-keyboard.js'), 'utf8');

function harness() {
  const listeners = new Map();
  const timers = new Map();
  const requests = [];
  let clock = 0, nextTimer = 0, input = null, cooldown = false, hidden = false, changed;
  const document = {
    body: {}, documentElement: {}, activeElement: null,
    get visibilityState() { return hidden ? 'hidden' : 'visible'; },
    querySelector() { return cooldown ? null : input; },
    addEventListener(name, callback) { listeners.set(name, callback); },
  };
  document.activeElement = document.body;
  const window = {
    AndroidKeyboard: { showSpellingKeyboard(id, requestIme) { requests.push({ id, requestIme }); } },
    addEventListener(name, callback) { listeners.set(name, callback); },
  };
  const h = {
    window, document, requests,
    card() {
      if (input) input.isConnected = false;
      document.activeElement = document.body;
      input = { isConnected: true, offsetWidth: 100, offsetHeight: 20, focus() {
        document.activeElement = this;
        h.emit('focusin');
      } };
      changed();
      return input;
    },
    cooldown(value) { cooldown = value; changed(); },
    hidden(value) { hidden = value; h.emit('visibilitychange'); changed(); },
    result(value, id = requests.at(-1)?.id) { window.__ebvSpellingKeyboardResult(id, value); },
    emit(name, type) { listeners.get(name)?.({ detail: { type } }); },
    native(type) { h.emit('ebv-native-lifecycle', type); },
    resume() { h.native('activity-on-resume'); },
    dropFocus() { document.activeElement = document.body; },
    control() { document.activeElement = { tagName: 'BUTTON' }; h.emit('focusin'); return document.activeElement; },
    // Route a mock physical key to the active DOM node, never the expected node by fiat.
    type() { const target = document.activeElement; target.keys = (target.keys || 0) + 1; },
    advance(ms) {
      const end = clock + ms;
      let budget = 100;
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        assert.ok(--budget > 0, 'timers must remain bounded');
        clock = next[1].at; timers.delete(next[0]); next[1].callback();
      }
      clock = end;
    },
    mutate() { changed(); },
  };
  vm.runInNewContext(script, {
    document, window, MutationObserver: class { constructor(callback) { changed = callback; } observe() {} },
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: clock + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  return h;
}

for (const result of ['shown', 'hardware-ready']) {
  test(`${result}: initial, consecutive, and fresh-lesson cards receive typing focus`, () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      const input = h.card(); h.result(result); h.type();
      assert.equal(input.keys, 1);
      assert.equal(h.requests.length, i + 1);
    }
  });
  test(`${result}: recovery restores typing without reopening a dismissed IME`, () => {
    const h = harness(); const input = h.card(); h.result(result);
    h.native('activity-on-pause'); h.dropFocus(); h.resume(); h.result('focus-ready'); h.type();
    assert.equal(input.keys, 1);
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].requestIme, false);
    h.mutate(); h.emit('focusin'); assert.equal(h.requests.length, 2);
  });
}

test('resume before window focus defers, then recovers when native focus arrives', () => {
  const h = harness(); const input = h.card(); h.result('deferred');
  h.resume(); h.result('deferred'); h.dropFocus();
  h.native('window-focus-gained'); h.result('hardware-ready'); h.type();
  assert.equal(input.keys, 1); assert.equal(h.requests.length, 3);
});

test('keyboard reconnect restores focus without treating connection as DOM focus', () => {
  const h = harness(); const input = h.card(); h.result('hardware-ready'); h.dropFocus();
  h.native('keyboard-configuration-changed'); h.result('hardware-ready'); h.type();
  assert.equal(input.keys, 1); assert.equal(h.requests.at(-1).requestIme, false);
});

test('IME failures get one retry; a later episode can recover typing', () => {
  const h = harness(); const input = h.card(); h.result('not-shown'); h.advance(350);
  h.result('not-shown'); h.advance(10000); h.mutate();
  assert.equal(h.requests.length, 2);
  h.dropFocus(); h.resume(); h.result('hardware-ready'); h.type();
  assert.equal(input.keys, 1); assert.equal(h.requests.length, 3);
});

test('lost acknowledgement expires without polling and a later recovery works', () => {
  const h = harness(); const input = h.card(); const oldId = h.requests[0].id;
  h.advance(2000); h.advance(10000); h.mutate(); assert.equal(h.requests.length, 1);
  h.dropFocus(); h.native('window-focus-gained');
  h.result('shown', oldId);
  assert.equal(h.window.__ebvSpellingKeyboardRequestCurrent(h.requests[1].id), true);
  h.result('hardware-ready'); h.type(); assert.equal(input.keys, 1);
});

test('replacement card cancels outstanding work immediately and ignores stale results', () => {
  const h = harness(); h.card(); const oldId = h.requests[0].id;
  const input = h.card(); assert.equal(h.requests.length, 2);
  assert.equal(h.window.__ebvSpellingKeyboardRequestCurrent(oldId), false);
  h.result('shown', oldId);
  assert.equal(h.window.__ebvSpellingKeyboardRequestCurrent(h.requests[1].id), true);
  h.result('hardware-ready'); h.type(); assert.equal(input.keys, 1);
});

test('cooldown, hidden document, disabled and disconnected inputs suppress focus requests', () => {
  const h = harness(); h.cooldown(true); const input = h.card();
  assert.equal(h.requests.length, 0);
  h.cooldown(false); h.result('shown');
  h.hidden(true); const replacement = h.card(); h.resume();
  assert.equal(h.requests.length, 1);
  h.hidden(false); assert.equal(h.requests.length, 2); h.result('hardware-ready');
  for (const property of ['disabled', 'isConnected']) {
    replacement[property] = property === 'disabled'; h.dropFocus(); h.resume();
    assert.equal(h.document.activeElement, h.document.body);
    replacement[property] = property !== 'disabled';
  }
  assert.equal(input.isConnected, false);
});

test('real controls retain focus across mutations, callbacks, and recovery', () => {
  const h = harness(); h.card(); const button = h.control();
  assert.equal(h.window.__ebvSpellingKeyboardRequestCurrent(h.requests[0].id), false);
  h.result('shown'); h.resume(); h.native('keyboard-configuration-changed'); h.mutate();
  assert.equal(h.document.activeElement, button); assert.equal(h.requests.length, 1);
});

test('explicit speaker/card refocus restores typing without repeating native requests', () => {
  const h = harness(); const input = h.card(); h.result('hardware-ready'); h.control();
  input.focus(); h.type(); assert.equal(input.keys, 1); assert.equal(h.requests.length, 1);
});

test('background cancels pending work and suppresses configuration recovery', () => {
  const h = harness(); h.card(); const oldId = h.requests[0].id;
  h.native('activity-on-pause'); h.dropFocus(); h.native('keyboard-configuration-changed'); h.mutate();
  assert.equal(h.requests.length, 1);
  assert.equal(h.window.__ebvSpellingKeyboardRequestCurrent(oldId), false);
  h.resume(); assert.equal(h.requests.length, 2);
});

test('rejected native requests do not loop or treat rejection as readiness', () => {
  const h = harness(); h.card(); h.result('rejected'); h.mutate(); h.advance(10000);
  assert.equal(h.requests.length, 1);
});


test('window focus arriving before a deferred acknowledgement is not lost', () => {
  const h = harness(); const input = h.card();
  h.native('window-focus-gained'); h.result('deferred');
  assert.equal(h.requests.length, 2);
  h.result('hardware-ready'); h.type(); assert.equal(input.keys, 1);
});

test('recovery cancels the old episode retry timer', () => {
  const h = harness(); h.card(); h.result('not-shown'); h.resume(); h.result('focus-ready');
  h.advance(350); assert.equal(h.requests.length, 2);
});


test('recovery during cooldown is applied when the same input unlocks', () => {
  const h = harness(); const input = h.card(); h.result('hardware-ready');
  h.cooldown(true); h.dropFocus(); h.native('window-focus-gained');
  assert.equal(h.requests.length, 1);
  h.cooldown(false); h.result('focus-ready'); h.type();
  assert.equal(h.requests.length, 2); assert.equal(input.keys, 1);
  assert.equal(h.requests.at(-1).requestIme, false);
});
