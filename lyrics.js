// Content script, shared with fullscreen-player.js in Chrome's isolated world.
const betterYmusicLyrics = (() => {
  const nativeSelector = 'button[class*="FullscreenPlayerDesktopControls_syncLyricsButton__"]:not(.better-ymusic-text-button)';
  const panelSelector = '[class*="FullscreenPlayerDesktopContent_additionalContent__"]';
  const lineSelector = '[class*="SyncLyricsLine_root__"]';
  const names = {yandex: 'Яндекс Музыка', lrc: 'LRCLIB'};
  const buttonSelector = nativeSelector + ', .better-ymusic-text-button';
  let current;
  let lastNativeText;
  // React can remove both the old lyrics and the controls before the track
  // metadata changes. Keep the listener's choice outside that DOM lifecycle.
  // null adopts the initial native state. false is an explicit user close.
  let lyricsEnabled = null;
  // Keep the native pulse and opacity clocks for both providers, including
  // a counter mounted before Yandex finishes loading its first intro.
  let timing;
  const measured = new WeakSet();
  function applyTiming(dots) {
    if (!dots || !timing) return;
    Array.from(dots.children).forEach((dot, i) => {
      dot.style.animationDuration = timing[i].duration;
      dot.style.animationDelay = timing[i].delay;
    });
  }

  function rememberTiming(panel, root) {
    const loader = panel?.querySelector('[class*="SyncLyricsLoader_root__"]');
    if (!loader || measured.has(loader) || loader.children.length !== 4) return;
    const values = Array.from(loader.children, dot => {
      const style = getComputedStyle(dot);
      return {duration: style.animationDuration, delay: style.animationDelay};
    });
    if (!values.every(t => parseFloat(t.duration) > 0)) return;
    measured.add(loader);
    timing = values;
    applyTiming(root.querySelector('.better-ymusic-counter > .better-ymusic-dots'));
  }

  function makeDots() {
    const dots = element('span', 'better-ymusic-dots');
    dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 4; i++) dots.append(element('i', 'better-ymusic-dot'));
    applyTiming(dots);
    return dots;
  }

  let template;
  let lastNative;
  const iconKey = 'better-ymusic.lyricsIcon.v1';

  function rememberButton(source) {
    const svg = source?.querySelector('svg');
    if (!svg || source === lastNative || source.disabled) return;
    lastNative = source;
    template = source.cloneNode(true);
    // Keep only styling and icon geometry across reloads. Never insert stored HTML.
    const use = svg.querySelector('use');
    const href = use?.getAttribute('href') || use?.getAttribute('xlink:href');
    try {
      sessionStorage.setItem(iconKey, JSON.stringify({
        classes: source.className, iconClasses: svg.getAttribute('class'),
        viewBox: svg.getAttribute('viewBox'), href,
        paths: Array.from(svg.querySelectorAll('path'), path => path.getAttribute('d')),
      }));
    } catch { /* The in-memory template still works without storage. */ }
  }

  function makeToggle(controls) {
    if (template) {
      const copy = template.cloneNode(true);
      copy.removeAttribute('id');
      copy.removeAttribute('data-test-id');
      copy.removeAttribute('aria-disabled');
      copy.removeAttribute('aria-describedby');
      copy.classList.add('better-ymusic-text-button');
      return copy;
    }
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(iconKey)); } catch {}
    const sibling = controls.querySelector('button[aria-label="Контекстное меню"]');
    const node = element('button', 'better-ymusic-text-button');
    if (typeof saved?.classes === 'string') node.className += ' ' + saved.classes;
    else if (sibling) {
      for (const cls of sibling.classList) if (/^Button_/.test(cls)) node.classList.add(cls);
    }
    node.dataset.fallback = '';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', saved?.viewBox || '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'currentColor');
    if (saved?.iconClasses) svg.setAttribute('class', saved.iconClasses);
    const symbol = document.querySelector('symbol[id*="lyrics" i]');
    const href = /^#[\w.-]+$/.test(saved?.href) ? saved.href : symbol && '#' + symbol.id;
    if (href && document.getElementById(href.slice(1))) {
      const use = document.createElementNS(ns, 'use');
      use.setAttribute('href', href);
      svg.append(use);
    } else {
      const paths = Array.isArray(saved?.paths) && saved.paths.length ? saved.paths :
        ['M2 3Q10 5 18 3V5.3Q14.5 6 11 6V18H9V6Q5.5 6 2 5.3ZM13 9H22V11H13ZM13 14H22V16H13ZM9 19H22V21H9Z'];
      for (const d of paths) {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', d);
        svg.append(path);
      }
    }
    node.append(svg);
    return node;
  }

  function element(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  function button(cls, label, action) {
    const node = element('button', cls, label);
    node.type = 'button';
    node.addEventListener('click', event => {
      event.stopPropagation();
      action();
    });
    return node;
  }

  function nativePanel(s) {
    return s.root.querySelector(panelSelector + ':not(.better-ymusic-panel):has([class*="lyrics" i])');
  }

  function slider(s) {
    return s.root.querySelector('[class*="FullscreenPlayerDesktopContent_sliderContainer__"] input[type=range]');
  }

  function cleanup(s) {
    if (!s) return;
    clearTimeout(s.start);
    clearTimeout(s.nativeTimer);
    clearTimeout(s.clock);
    s.tick = null;
    removeMenu(s);
    s.toggle?.remove();
    s.panel?.remove();
    s.native?.removeAttribute('data-better-ymusic-replaced');
    restore(s);
  }

  async function load(s, source) {
    s.sources[source] = 'pending';
    refresh(s);
    try {
      const result = await chrome.runtime.sendMessage({type: 'better-ymusic.lookup', source, ...s.track});
      s.sources[source] = result?.error ? 'error' : result.data;
    } catch {
      s.sources[source] = 'error';
    }
    if (current !== s) return;
    refresh(s);
    if (s.waiting && lyricsEnabled) openBest(s);
  }

  function available(s, id) {
    return id === 'yandex' ? s.yandex : !!s.sources[id]?.lines;
  }

  function staleNative(s, panel) {
    return panel && lastNativeText && lastNativeText.key !== s.key &&
      panel.textContent === lastNativeText.text;
  }

  // A native control or a loader alone does not mean the lyrics arrived.
  function watchNative(s) {
    const panel = nativePanel(s);
    const ready = panel && !staleNative(s, panel) && panel.textContent.trim();
    if (!lyricsEnabled || !s.yandex || s.panel || s.closing || ready) {
      clearTimeout(s.nativeTimer);
      s.nativeTimer = null;
      if (ready) s.nativeFailed = false;
      return;
    }
    if (s.nativeTimer || s.nativeFailed) return;
    s.nativeTimer = setTimeout(() => {
      s.nativeTimer = null;
      if (current !== s || !lyricsEnabled || s.panel || !s.yandex || s.closing ||
          readTrack(s.root).key !== s.key) return;
      const native = nativePanel(s);
      if (native && !staleNative(s, native) && native.textContent.trim()) return;
      s.nativeFailed = true;
      s.opening = false;
      openBest(s);
    }, 5000);
  }

  function openBest(s) {
    s.waiting = false;
    if (s.yandex && !s.nativeFailed) {
      watchNative(s);
      if (!nativePanel(s) && !s.opening) choose(s, 'yandex');
      return;
    }
    if (available(s, 'lrc')) return choose(s, 'lrc');
    s.waiting = Object.values(s.sources).includes('pending');
    refresh(s);
    if (s.nativeFailed && !s.waiting && nativePanel(s) && !s.closing) closeNative(s);
    if (!s.menu && s.sources.lrc === 'error' && !s.automatic) showMenu(s, s.native || s.toggle);
  }

  function removeMenu(s, animate = false) {
    const menu = s.menu;
    if (!menu) return;
    s.menu = null;
    s.menuObserver.disconnect();
    s.menuObserver = null;
    s.menuEvents.abort();
    s.menuEvents = null;
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      menu.remove();
      return;
    }
    menu.inert = true;
    menu.classList.add('better-ymusic-menu-exit');
    Promise.allSettled(menu.getAnimations().map(animation => animation.finished))
      .then(() => menu.remove());
  }

  function dismiss(s) {
    removeMenu(s, true);
    s.waiting = false;
  }

  function showMenu(s, anchor) {
    removeMenu(s);
    const menu = element('div', 'better-ymusic-source-menu');
    s.menuObserver = new ResizeObserver(position);
    s.menuEvents = new AbortController();
    s.menu = menu;
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Источник текста');
    for (const [id, label] of Object.entries(names)) {
      const item = button('better-ymusic-source', label, () => {
        s.manualSource = id;
        choose(s, id);
      });
      item.dataset.source = id;
      item.append(element('small', 'better-ymusic-state'));
      menu.append(item);
    }
    menu.append(button('better-ymusic-retry', 'Повторить поиск', () => {
      for (const id of Object.keys(s.sources)) if (s.sources[id] === 'error') load(s, id);
    }));
    menu.append(button('better-ymusic-translate-item', '', () => { dismiss(s); translate(s); }));
    s.dialog.append(menu);
    refresh(s);
    if (s.menu !== menu) return;
    // The translate and retry rows can appear after the lookup completes.
    // Keep the edge nearest the button fixed when the menu changes height.
    function position() {
      if (s.menu !== menu) return;
      const target = s.yandex ? s.native : s.toggle;
      const box = (target || anchor).getBoundingClientRect();
      const gap = 10;
      const edge = 12;
      const center = box.left + box.width / 2;
      const left = Math.max(edge, Math.min(center - menu.offsetWidth / 2, innerWidth - menu.offsetWidth - edge));
      const above = box.top - gap;
      const below = innerHeight - box.bottom - gap;
      const flip = above < menu.offsetHeight + edge && below > above;
      menu.toggleAttribute('data-below', flip);
      menu.style.left = left + 'px';
      menu.style.top = flip ? Math.min(box.bottom + gap, innerHeight - menu.offsetHeight - edge) + 'px' : 'auto';
      menu.style.bottom = flip ? 'auto' : Math.min(innerHeight - above, innerHeight - menu.offsetHeight - edge) + 'px';
      menu.style.setProperty('--menu-origin', (center - left) + 'px');
    }
    position();
    s.menuObserver.observe(menu);
    s.menuObserver.observe(s.root);
    const {signal} = s.menuEvents;
    window.addEventListener('resize', position, {signal});
    s.root.addEventListener('scroll', position, {signal});
  }

  function refresh(s) {
    if (current !== s) return;
    // Set on the persistent dialog before React can mount a new track's panel.
    s.dialog.toggleAttribute('data-better-ymusic-lyrics-off', lyricsEnabled === false);
    // Keep the second column through React unmounts and the next lookup.
    s.root.toggleAttribute('data-better-ymusic-lyrics-open', lyricsEnabled &&
      !!(s.panel || (s.yandex && !s.nativeFailed) || s.sources.lrc === 'pending'));
    const missing = !s.yandex && Object.values(s.sources).every(value => value === null);
    s.native?.toggleAttribute('data-better-ymusic-replaced', !s.yandex);
    if (s.toggle) {
      s.toggle.hidden = s.yandex || missing;
      if (s.toggle.getAttribute('aria-pressed') !== String(!!s.panel)) s.toggle.setAttribute('aria-pressed', String(!!s.panel));
    }
    if (missing) dismiss(s);
    if (!s.menu) return;
    const label = s.busy ? 'Перевожу…' : s.translated ? 'Оригинал' : s.failed ? 'Повторить перевод' : 'Перевести на русский';
    const selected = s.panel ? s.chosen : nativePanel(s) ? 'yandex' : '';
    for (const item of s.menu.querySelectorAll('[data-source]')) {
      const id = item.dataset.source;
      const data = s.sources[id];
      item.toggleAttribute('data-selected', id === selected && available(s, id));
      if (item.disabled === available(s, id)) item.disabled = !available(s, id);
      const status = data === 'pending' ? 'Поиск…' : data === 'error' ? 'Нет связи' :
        item.disabled ? 'Нет текста' : id === selected ? 'Выбран' :
        id === 'yandex' || data.synced ? 'Синхронный' : 'Статичный';
      if (item.lastChild.textContent !== status) item.lastChild.textContent = status;
    }
    s.menu.querySelector('.better-ymusic-retry').hidden = !Object.values(s.sources).includes('error');
    const translateItem = s.menu.querySelector('.better-ymusic-translate-item');
    translateItem.hidden = !s.english;
    if (translateItem.disabled !== !!s.busy) translateItem.disabled = !!s.busy;
    if (translateItem.textContent !== label) translateItem.textContent = label;
  }

  function closePanel(s) {
    clearTimeout(s.clock);
    s.tick = null;
    s.panel?.remove();
    s.panel = null;
    s.seek = null;
    s.chosen = null;
    resetTranslation(s);
    refresh(s);
  }

  function closeNative(s) {
    const button = s.native;
    s.closing = true;
    button.dataset.betterYmusicSwitch = '';
    try { button.click(); } finally { delete button.dataset.betterYmusicSwitch; }
  }

  function choose(s, id) {
    dismiss(s);
    if (!available(s, id) || s.chosen === id) return;
    lyricsEnabled = true;
    closePanel(s);
    if (id === 'yandex') {
      s.nativeFailed = false;
      watchNative(s);
      if (!nativePanel(s)) {
        s.opening = true;
        s.native.click();
      }
      return;
    }
    if (nativePanel(s) && s.yandex) {
      closeNative(s);
    }
    s.chosen = id;
    const data = s.sources[id];
    const panel = element('section', 'FullscreenPlayerDesktopContent_additionalContent__better-ymusic better-ymusic-panel');
    s.panel = panel;
    panel.setAttribute('aria-label', 'Текст песни · ' + names[id]);
    const scroller = element('div', data.synced ? 'SyncLyricsScroller_root__better-ymusic' : 'better-ymusic-static-lyrics');
    panel.append(scroller);
    if (data.synced) renderSynced(s, scroller, data.lines);
    else {
      scroller.tabIndex = 0;
      for (const {text} of data.lines) scroller.append(element('p', 'better-ymusic-verse', text));
    }
    s.root.append(panel);
    refresh(s);
  }

  function renderSynced(s, scroller, lines) {
    const wrapper = element('div', 'swiper-wrapper');
    scroller.append(wrapper);
    // Treat the intro as a timed row so the first lyric follows the same
    // alignment, dimming and adjacent-row animation as every other lyric.
    const loader = element('div', 'better-ymusic-intro');
    // firstTextRect measures the contents of the line inside the active row.
    // Keep a stable box around the animated dots, outside the bottom padding.
    const line = element('div', 'SyncLyricsLine_root__better-ymusic');
    loader.setAttribute('aria-hidden', 'true');
    line.append(makeDots());
    loader.append(line);
    wrapper.append(loader);
    const rows = lines.map(({text, time}) => {
      const row = element('button', 'SyncLyricsScroller_line__better-ymusic');
      row.type = 'button';
      row.dataset.time = time;
      row.append(element('span', 'SyncLyricsLine_root__better-ymusic', text));
      wrapper.append(row);
      return row;
    });
    let selection;
    let audio;
    let sample;
    const play = '.better-ymusic-fullscreen-transport button:nth-child(2)';
    let nextAudioCheck = 0;
    function playbackTime(input) {
      const value = input.valueAsNumber;
      const now = performance.now();
      if (now >= nextAudioCheck && (!audio || audio.paused || !audio.isConnected)) {
        nextAudioCheck = now + 1000;
        audio = Array.from(document.querySelectorAll('audio')).find(a =>
          !a.paused && Math.abs(a.duration - input.max) < 2 && Math.abs(a.currentTime - value) < 1.5);
      }
      if (selection && value !== selection.value) selection = null;
      const playing = s.root.querySelector(play)?.getAttribute('aria-label') === 'Пауза';
      if (audio?.isConnected && !audio.paused && Math.abs(audio.currentTime - value) < 1.5 &&
          (!selection || Math.abs(audio.currentTime - selection.time) < .1)) {
        selection = null;
        sample = {value, base: audio.currentTime, time: audio.currentTime, at: now, playing};
        return audio.currentTime;
      }
      // Yandex can use a detached audio element. Interpolate between whole
      // seconds, freeze on pause/stall and reset on an explicit seek.
      if (!sample || sample.value !== value || sample.playing !== playing) {
        let base = value;
        if (sample?.value === value) base = sample.time;
        if (sample?.value + 1 === value) base = Math.max(value, sample.time);
        if (selection && !sample) base = selection.time;
        sample = {value, base, time: base, at: now, playing};
      }
      if (playing) sample.time = Math.min(value + .999, sample.base + (now - sample.at) / 1000);
      return sample.time;
    }
    s.seek = time => {
      const input = slider(s);
      if (!input) return;
      // The player commits a range adjustment on release.
      const rect = input.getBoundingClientRect();
      const point = {bubbles: true, clientX: rect.left + rect.width * time / input.max,
        clientY: rect.top + rect.height / 2, pointerType: 'mouse', isPrimary: true};
      input.dispatchEvent(new PointerEvent('pointerdown', {...point, buttons: 1}));
      input.dispatchEvent(new MouseEvent('mousedown', {...point, buttons: 1}));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(time));
      for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, {bubbles: true}));
      input.dispatchEvent(new PointerEvent('pointerup', point));
      input.dispatchEvent(new MouseEvent('mouseup', point));
      // Keep subsecond LRC precision while the native range rounds to seconds.
      selection = {time, value: input.valueAsNumber};
      sample = null;
      tick();
    };
    let active;
    let previous = -2;
    let atEnd = false;
    s.resetEnd = () => { atEnd = false; };
    function tick() {
      clearTimeout(s.clock);
      if (s.tick !== tick || document.hidden) return;
      const input = slider(s);
      if (!input) {
        s.clock = setTimeout(tick, 200);
        return;
      }
      const time = playbackTime(input);
      // The native range can reset before React commits the next track.
      // Keep the final line until actual playback resumes or the user seeks.
      if (atEnd && input.valueAsNumber === 0 && !selection) {
        s.clock = setTimeout(tick, 150);
        return;
      }
      const duration = Number(input.max) || s.track.duration;
      atEnd = duration > 0 && time >= duration - 1.5 && time >= lines.at(-1).time;
      let index = previous;
      if (index < 0 || lines[index].time > time) index = -1;
      while (index + 1 < lines.length && lines[index + 1].time <= time) index++;
      // Poll less between lines, but wake in time for the next timestamp.
      const remaining = ((lines[index + 1]?.time ?? Infinity) - time) * 1000;
      s.clock = setTimeout(tick, Math.max(20, Math.min(200, remaining)));
      if (previous === index) return;
      active?.classList.remove('SyncLyricsScroller_line_active__better-ymusic');
      active = rows[index] ?? loader;
      active.classList.add('SyncLyricsScroller_line_active__better-ymusic');
      previous = index;
      if (matchMedia('(max-width: 640px)').matches) {
        scroller.scrollTop = index < 0 ? 0 : active.offsetTop;
      }
    }
    s.tick = tick;
    tick();
  }

  function restore(s) {
    for (const [node, original, translated] of s.edits || []) {
      if (node.data === translated) node.data = original;
    }
    s.edits = [];
    s.translated = false;
  }

  function resetTranslation(s) {
    restore(s);
    s.version++;
    s.busy = s.failed = s.english = false;
    s.signature = '';
  }

  function textNodes(panel) {
    const nodes = [];
    for (const line of panel.querySelectorAll(lineSelector + ', .better-ymusic-verse')) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.data.trim() && !node.parentElement.closest('svg,[class*="LyricsLoader"]')) nodes.push(node);
      }
    }
    return nodes;
  }

  async function checkLanguage(s, panel) {
    if (!panel) {
      if (s.signature) { resetTranslation(s); refresh(s); }
      return;
    }
    if (s.translated || s.busy) return;
    const text = textNodes(panel).map(node => node.data).join(' ')
      // Some providers substitute a Cyrillic lookalike within an English word.
      .replace(/(?<=[a-z])[аеорсху]|[аеорсху](?=[a-z])/gi, c => 'aeopcxy'['аеорсху'.indexOf(c.toLowerCase())]);
    if (text === s.signature) return;
    s.signature = text;
    const version = ++s.version;
    s.english = false;
    refresh(s);
    if (!/[a-z]/i.test(text) || /[^\p{Script=Latin}\P{L}]/u.test(text)) return;
    try {
      const result = await chrome.i18n.detectLanguage(text);
      if (current === s && s.version === version) {
        s.english = result.languages.some(lang => lang.language === 'en' && lang.percentage >= 90 && result.languages.every(l => ['en', 'und'].includes(l.language)));
        refresh(s);
      }
    } catch { /* Language detection is unavailable in an invalidated extension context. */ }
  }

  async function translate(s) {
    if (!s.english || s.busy) return;
    if (s.translated) { restore(s); refresh(s); return; }
    const panel = s.panel || nativePanel(s);
    if (!panel) return;
    const nodes = textNodes(panel);
    const lines = nodes.map(node => node.data);
    const version = s.version;
    s.busy = true;
    refresh(s);
    try {
      const response = await chrome.runtime.sendMessage({type: 'better-ymusic.translate', lines});
      if (current !== s || version !== s.version || !panel.isConnected) return;
      if (!response?.data || nodes.some((node, i) => !node.isConnected || node.data !== lines[i])) throw Error();
      s.edits = nodes.map((node, i) => [node, lines[i], response.data[i]]);
      for (const [node, , value] of s.edits) node.data = value;
      s.translated = true;
      s.failed = false;
    } catch {
      if (s.version === version) s.failed = true;
    } finally {
      if (s.version === version) { s.busy = false; refresh(s); }
    }
  }

  function readTrack(root) {
    const meta = root?.querySelector('[class*="FullscreenPlayerDesktopContent_meta__"]');
    const titleNode = meta?.querySelector('[class*="Meta_title__"]');
    const title = titleNode?.textContent.trim();
    const artists = meta?.querySelector('[class*="FullscreenPlayerDesktopContent_artists__"]');
    const artist = (artists?.querySelector('a') || artists)?.textContent.split(',')[0].trim();
    const key = [titleNode?.closest('a')?.href, artist, title].join('|');
    return {key, title, artist, meta};
  }

  function sync(dialog) {
    const root = dialog?.querySelector('[class*="FullscreenPlayerDesktopContent_root__"]');
    const controls = root?.querySelector('[class*="FullscreenPlayerDesktopControls_root__"]');
    const {key, title, artist, meta} = readTrack(root);
    if (!dialog) {
      lyricsEnabled = null;
      lastNativeText = null;
    }
    if (current && (current.root !== root || current.key !== key || !controls)) {
      cleanup(current);
      current = null;
    }
    if (!controls || !title || !artist) return;
    if (!current) {
      const s = current = {root, dialog, key, makeDots, track: {artist, title},
        sources: {lrc: 'pending'}, version: 0};
      s.start = setTimeout(() => {
        s.ready = true;
        if (lyricsEnabled && !s.panel) {
          s.automatic = true;
          openBest(s);
        }
        s.track.duration = Number(slider(s)?.max) || 0;
        load(s, 'lrc');
      }, 350);
    }
    const s = current;
    s.meta = meta;
    const wasAvailable = s.yandex;
    s.native = controls.querySelector(nativeSelector);
    rememberButton(s.native);
    s.yandex = !!s.native && !s.native.disabled && s.native.getAttribute('aria-disabled') !== 'true';
    if (!s.toggle?.isConnected && !s.yandex) {
      s.toggle = makeToggle(controls);
      s.toggle.type = 'button';
      s.toggle.addEventListener('click', event => {
        event.stopPropagation();
        s.manualSource = null;
        s.automatic = false;
        lyricsEnabled = !s.panel && !s.waiting;
        if (lyricsEnabled) openBest(s);
        else {
          dismiss(s);
          closePanel(s);
        }
      });
      s.toggle.setAttribute('aria-label', 'Текст песни');
      s.toggle.title = 'Текст песни · Правая кнопка — источники';
      controls.append(s.toggle);
    }
    const detached = s.panel && !s.panel.isConnected;
    if (detached) closePanel(s);
    const native = nativePanel(s);
    if (lyricsEnabled !== false) rememberTiming(native, root);
    const nativeRemoved = s.hadNative && !native;
    s.hadNative = !!native;
    if (!native) s.closing = false;
    if (native && s.yandex && !s.closing && !native.hasAttribute('data-better-ymusic-closing')) {
      // Yandex may restore its previous panel after a track without native lyrics.
      if (lyricsEnabled === false) closeNative(s);
      else lyricsEnabled = true;
      s.opening = false;
    }
    // A native button may appear late or disappear after metadata settles.
    if (s.ready && lyricsEnabled && (detached || wasAvailable !== s.yandex || (nativeRemoved && !s.panel))) {
      s.opening = false;
      s.automatic = true;
      if (s.manualSource === 'lrc' && available(s, 'lrc')) choose(s, 'lrc');
      else openBest(s);
    }
    refresh(s);
    // React can publish the new title before replacing the old Yandex rows
    // or disabling the native control. Never feed those rows to the animator.
    const candidate = s.yandex ? nativePanel(s) : null;
    const stale = staleNative(s, candidate);
    if (candidate && !stale && !s.panel && !s.translated && candidate.textContent.trim()) {
      lastNativeText = {key, text: candidate.textContent};
    }
    if (s.ready) watchNative(s);
    root.toggleAttribute('data-better-ymusic-settling', !!stale);
    const panel = s.panel || (stale ? null : candidate);
    s.displayPanel = panel;
    dialog.removeAttribute('data-better-ymusic-changing');
    if (s.languagePanel !== panel || s.languageText !== panel?.textContent) {
      if (s.languagePanel !== panel && s.signature) resetTranslation(s);
      s.languagePanel = panel;
      s.languageText = panel?.textContent;
      checkLanguage(s, panel);
    }
    return s;
  }

  document.addEventListener('input', event => {
    if (current?.tick && event.target === slider(current)) {
      current.resetEnd();
      // Let the player finish committing the seek before sampling the range.
      clearTimeout(current.clock);
      current.clock = setTimeout(current.tick, 0);
    }
  }, true);
  document.addEventListener('visibilitychange', () => current?.tick?.());
  window.addEventListener('click', event => {
    const row = event.target.closest?.('.better-ymusic-panel button[data-time]');
    if (row && current?.panel?.contains(row)) current.seek(Number(row.dataset.time));
  }, true);
  document.addEventListener('contextmenu', event => {
    const anchor = event.target.closest?.(buttonSelector);
    if (!current || !anchor || !current.root.contains(anchor)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    showMenu(current, anchor);
  }, true);
  document.addEventListener('click', event => {
    const s = current;
    if (!s || !event.target.closest?.(nativeSelector)) return;
    if (event.target.closest(nativeSelector) !== s.native || s.native.hasAttribute('data-better-ymusic-switch')) return;
    s.manualSource = null;
    s.waiting = false;
    if (s.panel) {
      // The native button also acts as the toggle for a manually chosen LRCLIB panel.
      event.preventDefault();
      event.stopImmediatePropagation();
      lyricsEnabled = false;
      s.opening = false;
      closePanel(s);
      if (nativePanel(s) && !s.closing) closeNative(s);
      return;
    }
    s.closing = !!nativePanel(s);
    s.opening = !s.closing;
    lyricsEnabled = !s.closing;
    s.nativeFailed = false;
    watchNative(s);
    refresh(s);
  }, true);
  document.addEventListener('pointerdown', event => {
    if (current?.menu && !current.menu.contains(event.target)) dismiss(current);
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && current?.menu) {
      event.stopImmediatePropagation();
      dismiss(current);
    }
  }, true);
  // A metadata change may land after this frame's rAF. Mask the old panel
  // immediately, before paint, and reconcile it in the normal update pass.
  sync.invalidate = changes => {
    const s = current;
    if (!s?.displayPanel || !lyricsEnabled) return;
    if (s.meta?.isConnected && !changes.some(({target}) => s.meta.contains(target))) return;
    if (readTrack(s.root).key !== s.key) s.dialog.setAttribute('data-better-ymusic-changing', '');
  };
  return sync;
})();
