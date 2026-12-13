// Network access stays in the MV3 worker. Never accept arbitrary URLs from tabs.
const cache = new Map();

async function request(url, timeout = 10000) {
  const response = await fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(timeout),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function normalize(text) {
  return text.toLowerCase().normalize('NFKC').replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]/gu, '');
}

function parseLrc(text) {
  const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0);
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const words = line.slice(stamps.at(-1).index + stamps.at(-1)[0].length)
      .replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    if (!words) continue;
    for (const [, min, sec, fraction] of stamps) {
      const time = Math.max(0, 60 * Number(min) + Number(sec) + Number('0.' + (fraction || 0)) - offset / 1000);
      rows.push({time, text: words});
    }
  }
  const lines = [];
  for (const row of rows.sort((a, b) => a.time - b.time)) {
    const prev = lines.at(-1);
    if (prev?.time !== row.time) lines.push(row);
    else if (prev.text !== row.text) prev.text += '\n' + row.text;
  }
  return lines;
}

function plain(text) {
  const lines = text?.trim().split(/\r?\n/).map(s => s.trim());
  return lines?.some(Boolean) ? {lines: lines.map(text => ({text})), synced: false} : null;
}

async function lookup({artist, title, duration}) {
  const params = new URLSearchParams({artist_name: artist, track_name: title});
  const data = await request('https://lrclib.net/api/search?' + params);
  const candidates = [];
  for (const item of data || []) {
    if (normalize(item.trackName || item.name) !== normalize(title) ||
        !(normalize(item.artistName || '') === normalize(artist) || (item.artistName || '').split(/,| & | feat\.? | x |;/i).some(name => normalize(name) === normalize(artist))) || item.instrumental) continue;
    const diff = duration > 0 && Number(item.duration) > 0
      ? Math.abs(item.duration - duration) : null;
    const lines = parseLrc(item.syncedLyrics || '');
    const synced = lines.length > 1 && (diff === null || diff <= 4) && (!duration || lines.at(-1).time <= duration + 2);
    const result = synced ? {lines, synced} : plain(item.plainLyrics || lines.map(r => r.text).join('\n'));
    if (result) candidates.push({result, diff});
  }
  candidates.sort((a, b) => Number(b.result.synced) - Number(a.result.synced) || (a.diff ?? Infinity) - (b.diff ?? Infinity));
  return candidates[0]?.result || null;
}

async function cachedLookup(message) {
  const {source, artist, title, duration} = message;
  if (source !== 'lrc' || ![artist, title].every(s => typeof s === 'string' && s.length && s.length < 300)) throw Error();
  const key = JSON.stringify([source, artist, title, duration]);
  const hit = cache.get(key);
  if (hit && Date.now() < hit.expiry) return hit.value;
  const value = lookup(message).catch(error => { cache.delete(key); throw error; });
  if (cache.size >= 60) cache.delete(cache.keys().next().value);
  cache.set(key, {value, expiry: Date.now() + 900000});
  return value;
}

// Keep the line count intact even if the translator joins sentences.
async function translateBatch(lines) {
  const params = new URLSearchParams({client: 'gtx', sl: 'en', tl: 'ru', dt: 't', q: lines.join('\n')});
  const result = await request('https://translate.googleapis.com/translate_a/single?' + params);
  const translated = result[0].map(part => part[0]).join('').trim().split(/\r?\n/);
  if (translated.length === lines.length && translated.every(s => s.trim())) return translated;
  if (lines.length < 2) throw Error();
  const mid = Math.floor(lines.length / 2);
  return [...await translateBatch(lines.slice(0, mid)), ...await translateBatch(lines.slice(mid))];
}

async function translate(lines) {
  if (!Array.isArray(lines) || lines.length > 1000 || lines.join('').length > 40000) throw Error();
  const parts = lines.map(line => line.split(/\r?\n/));
  const unique = [...new Set(parts.flat().filter(s => s.trim()))];
  const map = new Map();
  while (unique.length) {
    const batch = [unique.shift()];
    while (unique.length && batch.join('\n').length + unique[0].length < 950) batch.push(unique.shift());
    const results = await translateBatch(batch);
    batch.forEach((s, i) => map.set(s, results[i]));
  }
  return parts.map(row => row.map(s => map.get(s) || '').join('\n'));
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.origin !== 'https://music.yandex.ru' || !['better-ymusic.lookup', 'better-ymusic.translate'].includes(message?.type)) return;
  const task = message.type === 'better-ymusic.lookup' ? cachedLookup(message) : translate(message.lines);
  task.then(data => respond({data}), () => respond({error: true}));
  return true;
});
