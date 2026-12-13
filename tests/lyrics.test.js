const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const code = fs.readFileSync(require.resolve('../lyrics-worker.js'), 'utf8');

function worker(fetch) {
  const env = {fetch, URLSearchParams, AbortSignal,
    chrome: {runtime: {onMessage: {addListener(fn) { env.listener = fn; }}}}};
  vm.runInNewContext(code, env);
  return env;
}

const track = {artist: 'Band', title: 'Test', duration: 180, source: 'lrc'};
const match = {artistName: 'Band', trackName: 'Test', duration: 179, syncedLyrics: '[00:01]One\n[00:04]Two'};
const ok = data => ({ok: true, json: () => data});

test('LRC offsets, repeated stamps, empty lines and enhanced timing', () => {
  const lines = worker().parseLrc('[offset:100]\n[00:02.30][00:01.100]<00:01.100>Hello\n[00:05]\n[00:01.10]Hello');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, 'Hello');
  assert.equal(lines[0].time, 1);
  assert.ok(Math.abs(lines[1].time - 2.2) < 1e-6);
});

test('prefer sync and reject unrelated tracks or substring artists', async () => {
  const {lookup} = worker(async () => ok([
    {...match, artistName: 'Bandits'}, {...match, syncedLyrics: '', plainLyrics: 'Text'}, match,
  ]));
  assert.equal((await lookup(track)).synced, true);
  assert.equal(await lookup({...track, artist:'Ban'}), null);
  assert.equal(await lookup({...track, title:'Missing'}), null);
});

test('incompatible duration falls back to readable static text', async () => {
  const data = await worker(async () => ok([match])).lookup({...track, duration: 140});
  assert.equal(data.synced, false);
  assert.equal(data.lines[1].text, 'Two');
});

test('missing lyrics are cached, network errors are retryable', async () => {
  let calls = 0;
  const {cachedLookup} = worker(async () => ({status: ++calls === 1 ? 503 : 404}));
  await assert.rejects(cachedLookup(track));
  assert.deepEqual(await Promise.all([cachedLookup(track), cachedLookup(track)]), [null,null]);
  assert.equal(calls, 2);
});

test('static lyrics keep verse spacing', async () => {
  const {lookup} = worker(async () => ok([{...match, syncedLyrics: '', plainLyrics: 'One\r\n\r\nTwo'}]));
  const data = await lookup(track);
  assert.equal(data.lines[1].text, '');
  assert.equal(data.lines.length, 3);
});

test('translation preserves repeats when service combines lines', async () => {
  const {translate} = worker(async url => ok([[[new URL(url).searchParams.get('q').split('\n')[0].toUpperCase()]]]));
  assert.deepEqual(await translate(['one', 'two', 'one\ntwo', 'one']), ['ONE','TWO','ONE\nTWO','ONE']);
});

test('reject unrelated origins and unsupported providers', async () => {
  const env = worker();
  assert.equal(env.listener({type:'better-ymusic.lookup'}, {origin:'https://example.org'}), undefined);
  await assert.rejects(env.cachedLookup({...track, source:'other'}));
});

test('known close duration outranks unknown duration without dropping the only match', async () => {
  const unknown = {...match, duration: null, syncedLyrics: '[00:01]Other\n[00:04]Version'};
  const data = [unknown, match];
  const w = worker(async () => ok(data));
  assert.equal((await w.lookup(track)).lines[0].text, 'One');
  data.pop();
  assert.equal((await w.lookup(track)).lines[0].text, 'Other');
});
