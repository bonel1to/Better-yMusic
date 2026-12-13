const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

test('fullscreen player can initialize and refresh while closed', () => {
  let notify;
  const context = {
    HTMLInputElement: class { set value(value) {} },
    Element: class {},
    document: {addEventListener() {}, querySelector: () => null},
    matchMedia: () => ({matches: false}),
    requestAnimationFrame: callback => callback(),
    betterYmusicLyrics() {},
    MutationObserver: class {
      constructor(callback) { notify = callback; }
      observe() {}
      disconnect() {}
    },
  };
  const path = require.resolve('../fullscreen-player.js');
  vm.runInNewContext(fs.readFileSync(path, 'utf8'), context, {filename: path});
  notify([{target: context.document}]);
});

test('Yandex intro finds upcoming text across delayed counter and placeholder mounts', () => {
  const assert = require('node:assert/strict');
  const source = fs.readFileSync(require.resolve('../fullscreen-player.js'), 'utf8');
  const preview = vm.runInNewContext('(' + source.slice(
    source.indexOf('function nativePreview('), source.indexOf('function trackLyrics(')
  ) + ')');
  const counter = {matches: () => true};
  const row = textContent => ({matches: () => false, querySelector: () => ({textContent})});
  const first = row('First line');
  const wrapper = {children: [counter, row(' ')]};
  const panel = {querySelector: () => wrapper};
  assert.equal(preview(panel, false), null);
  wrapper.children.push(first, row('Next line'));
  assert.equal(preview(panel, false).row, first);
  assert.equal(preview(panel, false).anchor, counter);
  wrapper.children.shift();
  assert.equal(preview(panel, false).row, first);
  assert.equal(preview(panel, true), null);
});
