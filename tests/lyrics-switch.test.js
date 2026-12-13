const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const code = fs.readFileSync(require.resolve('../lyrics.js'), 'utf8');
const lyrics = {data: {synced: false, lines: [{text: 'Song'}]}};

function player() {
  let track, timer, click, input, visibility;
  const timers = new Map();
  const requests = [];
  class Node {
    dataset = {};
    style = {};
    attrs = {};
    isConnected = true;
    textContent = '';
    children = [];
    setAttribute(k,v) { this.attrs[k] = v; }
    hasAttribute(k) { return k === 'data-better-ymusic-switch' ? 'betterYmusicSwitch' in this.dataset : k in this.attrs; }
    getAttribute(k) { return this.attrs[k]; }
    removeAttribute(k) { delete this.attrs[k]; }
    toggleAttribute(k, enabled) { if (enabled) this.setAttribute(k, ''); else this.removeAttribute(k); }
    classList = {add: k => this.attrs[k] = true, remove: k => delete this.attrs[k]};
    addEventListener(type, fn) { this[type] = fn; }
    append(...nodes) { this.children.push(...nodes); }
    remove() { this.isConnected = false; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  const document = {
    addEventListener(type, fn) { if (type === 'click') click = fn; if (type === 'input') input = fn;
      if (type === 'visibilitychange') visibility = fn; },
    createElement: () => new Node(), createElementNS: () => new Node(),
    querySelector: () => null, querySelectorAll: () => [],
  };
  const sync = vm.runInNewContext(code + '\nbetterYmusicLyrics', {
    getComputedStyle: node => node.style,
    performance, matchMedia: () => ({matches: false}),
    document, window: {addEventListener() {}},
    setTimeout(fn, delay) {
      if (delay === 350) timer = fn;
      timers.set(fn, delay);
      return fn;
    },
    clearTimeout(id) { timers.delete(id); },
    chrome: {runtime: {sendMessage: () => new Promise(resolve => requests.push(resolve))}},
  });
  const dialog = new Node();
  dialog.querySelector = () => track?.root;
  function next(title, yandex, open = false) {
    const root = new Node(), controls = new Node(), native = new Node();
    const meta = {querySelector: sel => sel.includes('Meta_title')
      ? {textContent: track.title, closest: () => null} : {textContent: 'Artist', querySelector: () => null}};
    track = {title, root, controls, native, yandex, panel: open ? new Node() : null};
    track.slider = {valueAsNumber: 0, max: 120};
    controls.querySelector = sel => sel.includes('syncLyricsButton') && track.yandex ? native : null;
    native.click = () => {
      click({target: {closest: () => native}});
      track.panel = track.panel ? null : new Node();
    };
    root.querySelector = sel => {
      if (sel.includes('sliderContainer')) return track.slider;
      if (sel.includes('Controls_root')) return controls;
      if (sel.includes('Content_meta')) return meta;
      if (sel.includes('additionalContent')) return track.panel;
      return null;
    };
    sync(dialog);
    timer();
  }
  return {
    changeTitle(title) {
      track.title = title;
      sync.invalidate([{target: track.root}]);
    },
    settle: () => timer(),
    timeout() {
      for (const [fn, delay] of [...timers]) {
        if (delay === 5000) { timers.delete(fn); fn(); }
      }
    },
    hide(hidden) { document.hidden = hidden; visibility(); },
    nextDelay() { return timers.get(sync(dialog).tick); },
    manualSeek(time) {
      track.slider.valueAsNumber = time;
      input({target: track.slider});
      assert.equal(this.nextDelay(), 0);
      sync(dialog).tick();
    },
    dialog, session: () => sync(dialog), next, seek(time) { track.slider.valueAsNumber = time; sync(dialog).tick(); }, sync: () => sync(dialog), clear() { track = null; sync(dialog); },
    get track() { return track; },
    external: () => track.root.children.some(node => node.isConnected),
    async respond(i, result = lyrics) { requests[i](result); await new Promise(setImmediate); },
  };
}

test('open Yandex lyrics survive removal of old panel and player content', async () => {
  const p = player();
  p.next('A', true, true);
  p.track.panel = null;
  p.sync();
  p.clear();
  p.next('B', false);
  await p.respond(1);
  assert.ok(p.external());
  p.next('C', true);
  assert.ok(p.track.panel);
  await p.respond(2);
  assert.ok(!p.external());
});

test('closing either source disables auto-open and a normal click prefers Yandex', async () => {
  const p = player();
  p.next('A', true, true);
  p.track.native.click();
  p.next('B', false);
  await p.respond(1);
  assert.ok(!p.external());
  const toggle = p.track.controls.children[0];
  toggle.click({stopPropagation() {}});
  assert.ok(p.external());
  toggle.click({stopPropagation() {}});
  p.next('C', true);
  await p.respond(2);
  assert.ok(!p.track.panel);
  p.track.native.click();
  assert.ok(p.track.panel);
  assert.ok(!p.external());
});

test('ignore stale responses and switch back if Yandex arrives late', async () => {
  const p = player();
  p.next('A', true, true);
  p.next('B', false);
  p.next('C', false);
  await p.respond(1);
  assert.ok(!p.external());
  await p.respond(2);
  assert.ok(p.external());
  p.track.yandex = true;
  p.sync();
  assert.ok(p.track.panel);
  assert.ok(!p.external());
});

test('missing lyrics skip one track without disabling lyrics', async () => {
  const p = player();
  p.next('A', true, true);
  p.next('B', false);
  await p.respond(1, {data: null});
  assert.ok(!p.external());
  p.next('C', false);
  await p.respond(2);
  assert.ok(p.external());
});

test('reserve the lyrics column during lookup and show upcoming lines during the intro', async () => {
  const p = player();
  p.next('A', true, true);
  p.next('B', false);
  assert.ok(p.track.root.hasAttribute('data-better-ymusic-lyrics-open'));
  await p.respond(1, {data: {synced: true, lines: [{time: 5, text: 'First'}, {time: 10, text: 'Next'}]}});
  const wrapper = p.track.root.children[0].children[0].children[0];
  const [intro, first] = wrapper.children;
  const active = 'SyncLyricsScroller_line_active__better-ymusic';
  assert.match(intro.children[0].className, /SyncLyricsLine_root__/);
  assert.equal(intro.children[0].children[0].children.length, 4);
  assert.ok(intro.hasAttribute(active) && !wrapper.hidden);
  p.seek(5);
  assert.ok(!intro.hasAttribute(active) && first.hasAttribute(active));
  p.seek(0);
  assert.ok(intro.hasAttribute(active) && !first.hasAttribute(active) && !wrapper.hidden);
  p.next('C', false);
  await p.respond(2, {data: null});
  assert.ok(!p.track.root.hasAttribute('data-better-ymusic-lyrics-open'));
});

test('both providers use the same four-dot counter before the lookup resolves', async () => {
  const p = player();
  p.next('A', true, true);
  const a = p.session();
  p.next('B', false);
  const b = p.session();
  assert.notEqual(a, b);
  assert.equal(a.makeDots, b.makeDots);
  assert.equal(b.makeDots().children.length, 4);
  await p.respond(1);
  assert.equal(p.session(), b);
});

test('closing LRCLIB overrides a restored Yandex panel until explicit reopen', async () => {
  const p = player();
  p.next('A', true, true);
  p.next('B', false);
  await p.respond(1);
  assert.ok(p.external());
  p.track.controls.children[0].click({stopPropagation() {}});
  assert.ok(!p.external());
  assert.ok(p.dialog.hasAttribute('data-better-ymusic-lyrics-off'));
  p.next('C', true, true);
  assert.ok(p.dialog.hasAttribute('data-better-ymusic-lyrics-off'));
  assert.ok(!p.track.panel);
  p.sync();
  await p.respond(2);
  assert.ok(!p.track.panel && !p.external());
  p.next('D', false);
  await p.respond(3);
  assert.ok(!p.external());
  p.next('E', true);
  p.track.native.click();
  assert.ok(!p.dialog.hasAttribute('data-better-ymusic-lyrics-off'));
  p.sync();
  assert.ok(p.track.panel);
});

test('native timing updates the visible counter and carries over to LRCLIB', () => {
  const p = player();
  p.next('A', true, true);
  const a = p.session();
  const dots = a.makeDots();
  const query = a.root.querySelector;
  a.root.querySelector = sel => sel.includes('.better-ymusic-counter') ? dots : query(sel);
  const children = Array.from({length: 4}, (_, i) => ({
    style: {animationDuration: '0.8s, 0.4s', animationDelay: i * 120 + 'ms, ' + i * 120 + 'ms'},
  }));
  p.track.panel.querySelector = selector => selector.includes('SyncLyricsLoader_root') ? {children} : null;
  p.sync();
  assert.deepEqual(dots.children.map(d => d.style), children.map(d => d.style));
  p.next('B', false);
  assert.deepEqual(p.session().makeDots().children.map(d => d.style), children.map(d => d.style));
});

test('mask the old native panel before paint and ignore it until LRCLIB arrives', async () => {
  const p = player();
  p.next('A', true, true);
  const old = p.track.panel;
  old.textContent = 'Previous lyrics';
  assert.equal(p.session().displayPanel, old);
  p.changeTitle('B');
  assert.ok(p.dialog.hasAttribute('data-better-ymusic-changing'));
  assert.equal(p.session().displayPanel, null);
  p.track.yandex = false;
  p.sync();
  p.settle();
  assert.equal(p.session().displayPanel, null);
  await p.respond(1);
  assert.ok(p.external());
  assert.equal(p.session().displayPanel, p.track.root.children.at(-1));
  assert.ok(!p.dialog.hasAttribute('data-better-ymusic-changing'));
});

test('accept fresh native lyrics in the same panel without waiting for lookup', () => {
  const p = player();
  p.next('A', true, true);
  p.track.panel.textContent = 'Previous lyrics';
  p.sync();
  p.changeTitle('B');
  assert.equal(p.session().displayPanel, null);
  p.track.panel.textContent = 'Current lyrics';
  assert.equal(p.session().displayPanel, p.track.panel);
});


test('end reset holds the last line, manual rewind and repeat restore intro', async () => {
  const p = player();
  p.next('A', true, true);
  p.next('B', false);
  await p.respond(1, {data: {synced: true, lines: [{time: 5, text: 'First'}, {time: 105, text: 'Last'}]}});
  const [intro, , last] = p.session().panel.children[0].children[0].children;
  const active = 'SyncLyricsScroller_line_active__better-ymusic';
  p.seek(119);
  p.seek(0);
  p.seek(0);
  assert.ok(last.hasAttribute(active) && !intro.hasAttribute(active));
  p.seek(1);
  assert.ok(intro.hasAttribute(active));
  p.seek(120);
  p.manualSeek(0);
  assert.ok(intro.hasAttribute(active));
});

test('reject old Yandex rows even after settling and a panel remount', async () => {
  const p = player();
  p.next('A', true, true);
  p.track.panel.textContent = 'Old';
  p.sync();
  p.changeTitle('B');
  p.sync();
  p.settle();
  assert.equal(p.session().displayPanel, null);
  p.track.panel = new p.track.panel.constructor();
  p.track.panel.textContent = 'Old';
  assert.equal(p.session().displayPanel, null);
  await p.respond(1);
  p.timeout();
  assert.ok(p.external());
});

test('empty native panel falls back even if LRCLIB resolves after timeout', async () => {
  const p = player();
  p.next('A', true, true);
  p.sync();
  p.timeout();
  await p.respond(0);
  assert.ok(p.external());
  assert.ok(!p.track.panel);
});

test('native text or a manual close cancels pending fallback', async () => {
  for (const close of [true, false]) {
    const p = player();
    p.next('A', true, true);
    await p.respond(0);
    if (close) p.track.native.click();
    else p.track.panel.textContent = 'Ready';
    p.sync();
    p.timeout();
    assert.ok(!p.external());
    assert.equal(!!p.track.panel, !close);
  }
});
test('native button with no mounted panel falls back to cached LRCLIB', async () => {
  const p = player();
  p.next('A', true);
  p.track.native.click();
  p.track.panel = null;
  await p.respond(0);
  assert.ok(!p.external());
  p.timeout();
  assert.ok(p.external());
});

test('native timeout cannot open old lyrics on the next track', async () => {
  const p = player();
  p.next('A', true, true);
  await p.respond(0);
  p.next('B', true, true);
  p.track.panel.textContent = 'New';
  p.sync();
  p.timeout();
  assert.equal(p.session().displayPanel, p.track.panel);
  assert.ok(!p.external());
});

test('LRCLIB sleeps between lines and schedules the next close timestamp', async () => {
  const p = player();
  p.next('A', true, true);
  p.next('B', false);
  await p.respond(1, {data: {synced: true, lines: [{time: 5, text: 'First'}, {time: 10, text: 'Next'}]}});
  assert.equal(p.nextDelay(), 200);
  p.seek(4.95);
  assert.equal(Math.round(p.nextDelay()), 50);
  p.hide(true);
  assert.equal(p.nextDelay(), undefined);
  p.hide(false);
  assert.equal(Math.round(p.nextDelay()), 50);
  p.seek(5);
  assert.equal(p.nextDelay(), 200);
});
