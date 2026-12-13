(() => {
  const dialogSelector = '[role="dialog"][class*="FullscreenPlayerDesktop_root__"]';
  const infoSelector = '[class*="FullscreenPlayerDesktopContent_info__"]';
  const overlaySelector = '[class*="FullscreenPlayerDesktopControls_root__"]';
  const volumeSelector = 'input[type="range"][aria-label="Управление громкостью"]';
  const playerSelector = '[class*="PlayerBarDesktopWithBackgroundProgressBar_root__"], [class*="VibePlayerBar_root__"]';
  const inputValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  let info;
  let syncControls;
  let updateQueued = false;

  const posterSelector = '[class*="FullscreenPlayerDesktopPoster_root__"]';

  // Release the hover latch only on a fresh entry, including after a layout shift.
  document.addEventListener('pointerover', (event) => {
    const poster = event.target.closest?.(posterSelector);
    if (poster && !poster.contains(event.relatedTarget)) delete poster.dataset.betterYmusicCoverDismissed;
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      document.querySelectorAll('[data-better-ymusic-cover-dismissed]').forEach(poster => {
        delete poster.dataset.betterYmusicCoverDismissed;
      });
    }
  }, true);

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button');
    const poster = button?.closest(overlaySelector)?.closest(posterSelector);
    if (poster && poster.closest(dialogSelector)) poster.dataset.betterYmusicCoverDismissed = '';
  }, true);

  // Let the native lyrics button finish the fade before the site unmounts the panel.
  const resumedClicks = new WeakSet();
  document.addEventListener('click', (event) => {
    const source = event.target.closest?.('button[class*="FullscreenPlayerDesktopControls_syncLyricsButton__"]:not(.better-ymusic-text-button)');
    if (!source || source.hasAttribute('data-better-ymusic-switch') || resumedClicks.has(source) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const panel = source.closest(dialogSelector)?.querySelector('[class*="FullscreenPlayerDesktopContent_additionalContent__"]');
    if (!panel || !(source.getAttribute('aria-pressed') === 'true' || panel.querySelector('[class*="lyrics" i]'))) return;

    event.stopImmediatePropagation();
    event.preventDefault();
    if (panel.dataset.betterYmusicClosing) return;
    panel.dataset.betterYmusicClosing = 'true';
    const fade = panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: 'ease-in-out', fill: 'forwards' });
    fade.onfinish = () => {
      if (!source.isConnected || !panel.isConnected) return;
      resumedClicks.add(source);
      try { source.click(); } finally { resumedClicks.delete(source); }
    };
  }, true);

  function makeButton(sourceFor, placement) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'better-ymusic-fullscreen-button';
    let iconMarkup;

    // Keep pointer clicks from moving keyboard focus to the transport button.
    button.addEventListener('mousedown', event => {
      if (event.button === 0) event.preventDefault();
    });
    button.addEventListener('click', () => {
      const source = sourceFor();
      if (!source) return;
      source.click();
      scheduleUpdate();
    });

    return {
      button,
      sync() {
        const source = sourceFor();
        button.hidden = !source;
        if (!source) return;

        if (placement && source.dataset.betterYmusicSource !== placement) {
          source.dataset.betterYmusicSource = placement;
        }

        const label = source.getAttribute('aria-label');
        button.setAttribute('aria-label', label);
        button.title = label;
        button.disabled = source.disabled || source.getAttribute('aria-disabled') === 'true';
        const pressed = source.getAttribute('aria-pressed');
        if (pressed === null) button.removeAttribute('aria-pressed');
        else button.setAttribute('aria-pressed', pressed);

        const icon = source.querySelector('svg');
        if (icon?.outerHTML !== iconMarkup) {
          iconMarkup = icon?.outerHTML;
          button.replaceChildren(...(icon ? [icon.cloneNode(true)] : []));
        }
      },
    };
  }

  function controlRow(className, ...children) {
    const row = document.createElement('div');
    row.className = 'better-ymusic-fullscreen-' + className;
    row.append(...children);
    return row;
  }

  function buildControls(dialog, info) {
    const onCover = (selector) => () => dialog.querySelector(overlaySelector)?.querySelector(selector);
    const previous = makeButton(onCover('button[aria-label="Предыдущая песня"]'), 'transport');
    const play = makeButton(onCover('button[aria-label="Воспроизведение"], button[aria-label="Пауза"]'), 'transport');
    const next = makeButton(onCover('button[aria-label="Следующая песня"]'), 'transport');
    const volumeControls = () => document.querySelector(playerSelector)?.querySelector('[class*="ChangeVolume_root__"]');
    const mainVolume = () => volumeControls()?.querySelector(volumeSelector);
    const volume = document.createElement('input');
    volume.type = 'range';
    volume.setAttribute('aria-label', 'Громкость');

    const level = document.createElement('span');
    level.className = 'better-ymusic-fullscreen-level';
    level.setAttribute('aria-hidden', 'true');
    const volumeRow = controlRow('volume', volume, level);
    let hideLevel;
    function showLevel() {
      volumeRow.dataset.showLevel = '';
      clearTimeout(hideLevel);
      hideLevel = setTimeout(() => delete volumeRow.dataset.showLevel, 650);
    }

    function paintVolume() {
      const min = Number(volume.min || 0);
      const span = Number(volume.max || 1) - min;
      const position = span > 0 ? (volume.valueAsNumber - min) / span : 0;
      volumeRow.style.setProperty('--better-ymusic-position', position);
      const label = String(Math.round(position * 100));
      if (level.textContent !== label) {
        if (level.textContent) showLevel();
        level.textContent = label;
      }
    }

    volume.addEventListener('change', showLevel);
    volume.addEventListener('input', () => {
      paintVolume();
      const source = mainVolume();
      if (!source) return;
      inputValueSetter.call(source, volume.value);
      source.dispatchEvent(new Event('input', { bubbles: true }));
      scheduleUpdate();
    });

    const seekContainer = info.querySelector('[class*="FullscreenPlayerDesktopContent_sliderContainer__"]');
    const times = controlRow('times');
    times.setAttribute('aria-hidden', 'true');
    seekContainer?.append(times);
    function formatTime(seconds) {
      const total = Math.max(0, Math.floor(seconds));
      const minutes = Math.floor(total / 60);
      const prefix = minutes >= 60 ? Math.floor(minutes / 60) + ':' : '';
      return prefix + String(minutes % 60).padStart(prefix ? 2 : 1, '0') + ':' + String(total % 60).padStart(2, '0');
    }

    function syncSeek() {
      const seek = seekContainer?.querySelector('input[type="range"]');
      if (!seek) return;
      const min = Number(seek.min || 0);
      const span = Number(seek.max || 100) - min;
      const position = span > 0 ? (seek.valueAsNumber - min) / span : 0;
      seekContainer.style.setProperty('--better-ymusic-position', position);
      times.dataset.elapsed = formatTime(seek.valueAsNumber - min);
      times.dataset.duration = formatTime(Number(seek.max || 0) - min);
    }
    seekContainer?.addEventListener('input', syncSeek);

    info.append(
      controlRow('transport', previous.button, play.button, next.button),
      volumeRow,
    );

    return () => {
      syncSeek();
      for (const control of [previous, play, next]) control.sync();
      const source = mainVolume();
      volume.hidden = !source;
      volumeRow.hidden = !source;
      if (!source) return;

      volume.min = source.min || '0';
      volume.max = source.max || '1';
      volume.step = source.step || 'any';
      if (volume.value !== source.value) volume.value = source.value;
      paintVolume();
    };
  }

  const coverRequests = new WeakMap();

  function updateCover(dialog) {
    const image = dialog.querySelector('img[class*="FullscreenPlayerDesktopPoster_cover__"]');
    if (!image) return;

    const source = Array.from(image.closest('picture')?.querySelectorAll('source[srcset]') || [])
      .find(el => (!el.media || matchMedia(el.media).matches) && image.currentSrc &&
        el.srcset.split(',').some(entry => new URL(entry.trim().split(/\s+/)[0], document.baseURI).href === image.currentSrc)) || image;
    const highRes = image.clientWidth * devicePixelRatio > 1000;
    const previous = coverRequests.get(source);
    if (previous?.src === image.src && previous.selected === source.srcset &&
        (!highRes || previous.highRes)) return;

    const request = { highRes, src: image.src, selected: source.srcset };
    coverRequests.set(source, request);
    const candidates = source.srcset.split(',').map(entry => entry.trim().split(/\s+/)[0]);
    const address = [image.src, ...candidates, image.currentSrc].filter(Boolean)
      .map(value => new URL(value, document.baseURI))
      .find(url => url.protocol === 'https:' && (url.hostname === 'music-avatars.music.yandex.net' || /^avatars\.(?:mds\.)?yandex\.(?:net|ru)$/u.test(url.hostname))
        && /^\/get-music-content\/.+\/(?:\d+x\d+|orig)\/?$/u.test(url.pathname));
    if (!address) return;

    // Originals can exceed 5000px. Prefer a detailed rendition for normal displays.
    const variants = highRes
      ? ['orig', '1000x1000', '800x800', '600x600']
      : ['1000x1000', '800x800', 'orig', '600x600'];
    function tryVariant() {
      if (!image.isConnected || coverRequests.get(source) !== request ||
          image.src !== request.src || source.srcset !== request.selected || !variants.length) return;
      const url = new URL(address);
      url.pathname = url.pathname.replace(/[^/]+\/?$/u, variants.shift());
      const probe = new Image();
      probe.onerror = tryVariant;
      probe.onload = () => {
        if (!image.isConnected || coverRequests.get(source) !== request ||
            image.src !== request.src || source.srcset !== request.selected) return;
        if (probe.naturalWidth < image.naturalWidth || probe.naturalHeight < image.naturalHeight) {
          tryVariant();
          return;
        }
        request.selected = url.href;
        source.srcset = url.href;
      };
      probe.src = url.href;
    }
    tryVariant();
  }

  let backdrop;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function updateBackdrop(dialog) {
    if (backdrop?.dialog !== dialog) {
      backdrop?.stop();
      backdrop = dialog && createBackdrop(dialog);
    }
    const cover = dialog?.querySelector('img[class*="FullscreenPlayerDesktopPoster_cover__"]');
    backdrop?.sync(cover);
  }

  // Bake the shade and its dither together at screen resolution, after all blur.
  function shadeBackdrop(canvas, width, height) {
    if (!width || !height || (canvas.width === width && canvas.height === height)) return;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    let pixels;
    const slope = .268;
    const span = height + slope * width;
    // Fixed seed keeps the grain still. Subtract nearby samples to avoid clumps
    // without introducing a repeating screen pattern.
    let seed = 0x9e3779b9;
    const above = new Float32Array(width);
    // Show the same diagonal shade immediately. Finish its fixed grain in
    // small slices so opening or resizing cannot block a whole song frame.
    const length = span / (1 + slope * slope);
    const gradient = ctx.createLinearGradient(0, 0, length * slope, length);
    gradient.addColorStop(.1, 'rgb(10 10 10 / 8%)');
    gradient.addColorStop(1, 'rgb(10 10 10 / 42%)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    let y = 0, i = 0;
    function slice() {
      pixels ??= ctx.createImageData(width, height);
      const until = performance.now() + 2.5;
      do {
        let left = 0;
        for (let x = 0; x < width; x++, i += 4) {
          const position = (y + slope * x) / span;
          const alpha = .08 + .34 * Math.max(0, (position - .1) / .9);
          seed ^= seed << 13;
          seed ^= seed >>> 17;
          seed ^= seed << 5;
          const sample = seed / 0x80000000;
          const noise = sample - .5 * (left + above[x]);
          left = above[x] = sample;

          // Work in premultiplied levels so grain survives the lighter shade at the top.
          const opacity = Math.round(255 * alpha - noise * 2);
          const amplitude = Math.min(1.8, 6 * alpha);
          const tone = Math.max(0, 10 * alpha + noise * amplitude) * 255 / opacity;
          pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = tone;
          pixels.data[i + 3] = opacity;
        }
        y++;
      } while (y < height && performance.now() < until);
      if (y < height) frame = requestAnimationFrame(slice);
      else ctx.putImageData(pixels, 0, 0);
    }
    let frame = requestAnimationFrame(slice);
    return () => cancelAnimationFrame(frame);
  }

  function createBackdrop(dialog) {
    const field = document.createElement('div');
    field.className = 'better-ymusic-artwork-field';
    field.setAttribute('aria-hidden', 'true');
    const canvas = field.appendChild(document.createElement('canvas'));
    const ctx = canvas.getContext('2d');
    const shade = field.appendChild(document.createElement('canvas'));
    shade.className = 'better-ymusic-backdrop-shade';
    dialog.prepend(field);
    let key, artwork, feathered, previous, timer;
    let phase = 0, last = 0, fade = 1;
    let nextPaint = 0;
    const coverSize = new ResizeObserver(scheduleUpdate);
    let observedCover;

    // Independent drift and rotation keep the highlights from circling in lockstep.
    // Each layer has a resting center, scale and angular speed.
    const layers = [
      [.48, .50, 1.42, -.58],
      [.19, .36, .86,  .87],
      [.81, .63, .93, -.76],
      [.58, .18, .72, 1.04],
      [.34, .82, .67, -.93],
    ];

    function paint(image) {
      const w = canvas.width, h = canvas.height, span = Math.max(w, h);
      // The diagonal covers every corner throughout the rotation.
      const size = Math.hypot(w, h) + 2;
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate(phase * .37);
      ctx.drawImage(image, -size / 2, -size / 2, size, size);
      ctx.restore();

      layers.forEach(([x, y, scale, speed], i) => {
        const t = phase * speed + i * 2.4;
        const side = span * scale;
        ctx.save();
        ctx.translate(w * (x + .16 * Math.sin(t)), h * (y + .24 * Math.cos(t * 1.31)));
        ctx.rotate(t * .81 + .35 * Math.sin(phase + i));
        ctx.globalAlpha = i === 0 ? .8 : .9;
        ctx.drawImage(feathered, -side / 2, -side / 2, side, side);
        ctx.restore();
      });
    }

    function animate(now) {
      if (now < nextPaint - 1) {
        timer = requestAnimationFrame(animate);
        return;
      }
      if (now - nextPaint > 1000 / 60) nextPaint = now;
      nextPaint += 1000 / 60;
      draw();
    }

    function draw() {
      cancelAnimationFrame(timer);
      if (!artwork || document.hidden || !dialog.isConnected) { last = 0; return; }
      const now = performance.now();
      const elapsed = last ? Math.min((now - last) / 1000, .15) : 0;
      last = now;
      if (!reducedMotion.matches) phase += elapsed * .25;
      const ratio = dialog.clientWidth / Math.max(1, dialog.clientHeight);
      const w = Math.max(1, Math.round(448 * Math.min(1, ratio)));
      const h = Math.max(1, Math.round(w / (ratio || 1)));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      paint(artwork);
      if (previous && !reducedMotion.matches) {
        fade = Math.min(1, fade + elapsed / 1.4);
        ctx.globalAlpha = 1 - fade * fade * (3 - 2 * fade);
        ctx.drawImage(previous, 0, 0, w, h);
        ctx.globalAlpha = 1;
      }
      if (fade === 1 || reducedMotion.matches) previous = null;
      if (reducedMotion.matches) return;
      timer = requestAnimationFrame(animate);
    }

    let cancelShade;
    const resize = new ResizeObserver(([entry]) => {
      const deviceBox = entry.devicePixelContentBoxSize?.[0];
      const width = deviceBox?.inlineSize ?? Math.round(entry.contentRect.width * devicePixelRatio);
      const height = deviceBox?.blockSize ?? Math.round(entry.contentRect.height * devicePixelRatio);
      if (width && height && (shade.width !== width || shade.height !== height)) {
        cancelShade?.();
        cancelShade = shadeBackdrop(shade, width, height);
      }
      draw();
    });
    resize.observe(field, { box: 'device-pixel-content-box' });
    reducedMotion.addEventListener('change', draw);
    document.addEventListener('visibilitychange', draw);
    return {
      dialog,
      sync(image) {
        if (image !== observedCover) {
          coverSize.disconnect();
          observedCover = image;
          if (image) coverSize.observe(image, {box: 'device-pixel-content-box'});
        }
        if (!image?.complete || !image.naturalWidth) return;
        const next = (image.currentSrc || image.src).replace(/\/(?:orig|\d+x\d+)$/, '/');
        if (key === next || !ctx) return;
        key = next;
        if (artwork) {
          previous = document.createElement('canvas');
          previous.width = canvas.width;
          previous.height = canvas.height;
          previous.getContext('2d').drawImage(canvas, 0, 0);
          fade = 0;
        }
        artwork = document.createElement('canvas');
        artwork.width = artwork.height = 24;
        const sample = artwork.getContext('2d');
        sample.imageSmoothingQuality = 'high';
        sample.drawImage(image, 0, 0, 24, 24);
        // Mix in the cover's mean color once, without reading cross-origin pixels.
        const tint = document.createElement('canvas');
        tint.width = tint.height = 1;
        const average = tint.getContext('2d');
        average.imageSmoothingQuality = 'high';
        average.drawImage(artwork, 0, 0, 1, 1);
        sample.globalAlpha = .18;
        sample.drawImage(tint, 0, 0, 24, 24);
        feathered = document.createElement('canvas');
        feathered.width = feathered.height = 64;
        const layer = feathered.getContext('2d');
        layer.drawImage(artwork, 0, 0, 64, 64);
        const mask = layer.createRadialGradient(32, 32, 6, 32, 32, 32);
        mask.addColorStop(0, 'black');
        mask.addColorStop(.55, 'rgba(0,0,0,.8)');
        mask.addColorStop(1, 'transparent');
        layer.globalCompositeOperation = 'destination-in';
        layer.fillStyle = mask;
        layer.fillRect(0, 0, 64, 64);
        draw();
      },
      stop() {
        cancelAnimationFrame(timer);
        coverSize.disconnect();
        cancelShade?.();
        resize.disconnect();
        reducedMotion.removeEventListener('change', draw);
        document.removeEventListener('visibilitychange', draw);
        field.remove();
      },
    };
  }

  document.addEventListener('load', event => {
    if (event.target.matches?.('img[class*="FullscreenPlayerDesktopPoster_cover__"]')) scheduleUpdate();
  }, true);

  let lyricsTracking;
  let counter;
  function syncCounter(session) {
    const root = session?.root;
    if (!root?.hasAttribute('data-better-ymusic-lyrics-open')) {
      counter?.remove();
      counter = null;
      return;
    }
    if (counter?.parentElement !== root) {
      counter?.remove();
      counter = document.createElement('div');
      counter.className = 'better-ymusic-counter';
      counter.append(session.makeDots());
      root.append(counter);
    }
    if (counter.session !== session) {
      counter.session = session;
      counter.toggleAttribute('data-visible', true);
    }
    return counter;
  }

  function positionCounter(node, artwork) {
    if (!node?.parentElement || !artwork?.height) return;
    const root = node.parentElement.getBoundingClientRect();
    const y = artwork.top + artwork.height / 2 - root.top - root.height / 2;
    node.style.setProperty('--counter-y', Math.round(y) + 'px');
  }

  // Swiper can mount placeholder slides before the first lyric, and the
  // counter and its animated children may arrive in different renders.
  function nativePreview(panel, played) {
    const wrapper = panel.querySelector('[class*="SyncLyricsScroller_root__"] .swiper-wrapper');
    if (!wrapper) return null;
    let counter = null;
    for (const row of wrapper.children) {
      if (row.matches('[class*="SyncLyricsScroller_counter__"]')) {
        counter = row;
        continue;
      }
      const line = row.querySelector('[class*="SyncLyricsLine_root__"]');
      if (!line?.textContent.trim()) continue;
      if (played && !counter) return null;
      return {anchor: counter || row, row};
    }
    return null;
  }

  function trackLyrics(dialog, session) {
    const indicator = syncCounter(session);
    const panel = session?.displayPanel;
    if (lyricsTracking && lyricsTracking.panel === panel && lyricsTracking.session === session && lyricsTracking.indicator === indicator) {
      lyricsTracking.checkCover();
      return;
    }
    lyricsTracking?.stop();
    lyricsTracking = null;
    let cover = dialog?.querySelector(posterSelector);
    if (!panel) {
      if (indicator) {
        positionCounter(indicator, cover?.getBoundingClientRect());
        indicator.toggleAttribute('data-visible', true);
      }
      return;
    }
    const desktop = matchMedia('(min-width: 641px)');
    let entering = false;
    let revealTimer;
    let readyAt;
    function startEntry() {
      if (!indicator || !desktop.matches || panel.hasAttribute('data-better-ymusic-closing')) return;
      entering = true;
      panel.dataset.betterYmusicEntry = 'pending';
      indicator.toggleAttribute('data-visible', true);
      readyAt = performance.now() + (reducedMotion.matches ? 0 : 120);
    }
    if (indicator) positionCounter(indicator, cover?.getBoundingClientRect());
    startEntry();
    function reveal(intro) {
      if (!indicator || !desktop.matches) return;
      if (entering && performance.now() < readyAt) {
        clearTimeout(revealTimer);
        revealTimer = setTimeout(schedule, readyAt - performance.now());
        return;
      }
      if (entering) {
        entering = false;
        panel.dataset.betterYmusicEntry = 'ready';
      }
      indicator.toggleAttribute('data-visible', intro);
    }
    let frame = 0;
    let resumeTimer;
    let browsing = false;
    let previousLine = null;
    let previewRow = null;
    let played = false;
    let wasPreview = false;
    let clickedLine = null;
    let reconcileClick = false;
    let selectionStart = null;

    const trails = new Map();

    function clearTrails() {
      for (const animation of trails.values()) animation.cancel();
      trails.clear();
    }

    // Only upcoming rows trail the list. The active row always follows Swiper's
    // existing 280ms transition, including the first line and click-to-seek.
    function trailLines(active, distance, height) {
      clearTrails();
      if (reducedMotion.matches || distance < 2) return;
      const step = Math.min(distance * .075, height * .16);
      let row = active.nextElementSibling;
      for (let i = 1; row && i <= 6; i++, row = row.nextElementSibling) {
        if (!row.matches('[class*="SyncLyricsScroller_line__"]')) break;
        const lag = step * Math.min(i, 4);
        const animation = row.animate([
          {translate: '0 0', easing: 'cubic-bezier(.15,.55,.42,1)'},
          {translate: '0 ' + lag + 'px', offset: .24, easing: 'cubic-bezier(.35,0,.24,1)'},
          {translate: '0 0'},
        ], 280 + 24 * Math.min(i, 4));
        trails.set(row, animation);
        const element = row;
        animation.onfinish = () => {
          if (trails.get(element) === animation) trails.delete(element);
        };
      }
    }

    function firstTextRect(row) {
      const line = row?.querySelector('[class*="SyncLyricsLine_root__"]');
      if (!line) return null;
      const range = document.createRange();
      range.selectNodeContents(line);
      return range.getClientRects()[0];
    }

    function release() {
      clearTrails();
      previousLine = null;
      delete panel.dataset.betterYmusicFollowLyrics;
      panel.style.removeProperty('--better-ymusic-list-y');
    }

    function align() {
      frame = 0;
      const playingLine = panel.querySelector('.swiper-wrapper > [class*="SyncLyricsScroller_line_active__"]');
      if (reconcileClick && playingLine) clickedLine = null;
      const native = indicator && !panel.classList.contains('better-ymusic-panel');
      const counterActive = playingLine?.matches('[class*="SyncLyricsScroller_counter__"]');
      const preview = native && (!playingLine || counterActive) && !clickedLine
        ? nativePreview(panel, played) : null;
      const nativeIntro = preview?.anchor;
      if (previewRow !== (preview?.row ?? null)) {
        if (previewRow) resize.unobserve(previewRow);
        previewRow = preview?.row ?? null;
        if (previewRow) resize.observe(previewRow);
      }
      if (playingLine && !counterActive) played = true;
      const active = clickedLine && panel.contains(clickedLine) ? clickedLine : nativeIntro || playingLine;
      const intro = !!active && (active === nativeIntro || active.classList.contains('better-ymusic-intro'));
      if (clickedLine && (clickedLine === playingLine || active !== clickedLine)) {
        clickedLine = null;
        clearTimeout(resumeTimer);
      }
      // A quick seek may promote a still-moving row. Measure its unshifted box.
      trails.get(active)?.cancel();
      trails.delete(active);
      const first = firstTextRect(previewRow || active);
      // Playback can replace the poster without replacing the lyrics panel.
      if (!cover?.isConnected) {
        if (cover) resize.unobserve(cover);
        cover = dialog.querySelector(posterSelector);
        if (cover) resize.observe(cover);
      }
      const artwork = cover?.getBoundingClientRect();
      if (indicator) positionCounter(indicator, artwork);
      if (!first?.height || !desktop.matches || browsing) {
        if (browsing || panel.querySelector('.better-ymusic-static-lyrics') ||
            (!panel.querySelector('[class*="SyncLyricsScroller_root__"]') && panel.textContent.trim())) reveal(false);
        else if (indicator && desktop.matches && !entering) startEntry();
        release();
        return;
      }

      const wrapper = active.parentElement;
      const returning = panel.hasAttribute('data-browsing');
      if (!artwork?.height) return;
      let target = artwork.top + artwork.height * .44 - first.height * .13;
      if (intro && indicator) {
        const rect = indicator.getBoundingClientRect();
        // Native counters are separate Swiper slides. Place their first text
        // at the same distance as the LRCLIB intro spacer.
        target = active === nativeIntro
          ? rect.bottom + Math.max(3 * parseFloat(getComputedStyle(document.documentElement).fontSize), innerWidth * .0585) + first.height * .2
          : rect.top;
      }
      // Recover the line position before Swiper's translate, including mid-transition.
      const matrix = getComputedStyle(wrapper).transform;
      const appliedY = matrix === 'none' ? 0 : new DOMMatrixReadOnly(matrix).m42;
      const offset = Math.round(appliedY + target - first.top);
      if (returning) delete panel.dataset.browsing;
      const selected = selectionStart?.row === active;
      if (selected || active !== previousLine || panel.style.getPropertyValue('--better-ymusic-list-y') !== offset + 'px') {
        const adjacent = (wasPreview && !intro) || (previousLine &&
          (previousLine.nextElementSibling === active || previousLine.previousElementSibling === active));
        const firstEntry = active !== previousLine && !wrapper.contains(previousLine) &&
          active === wrapper.querySelector('[class*="SyncLyricsScroller_line__"]:has([class*="SyncLyricsLine_root__"])');
        let distance = appliedY - offset;
        if (!entering && (selected || firstEntry || returning)) {
          // Establish the painted start before Swiper's own seek can reposition the list.
          distance = selected ? selectionStart.top - target : returning ? appliedY - offset : Math.min(first.height, Math.max(first.height * .45, first.top - target));
          panel.dataset.betterYmusicFollowLyrics = '';
          panel.style.setProperty('--better-ymusic-list-y', (offset + distance) + 'px');
          wrapper.getBoundingClientRect();
        }
        const continuing = active === previousLine && panel.dataset.betterYmusicFollowLyrics === 'advance';
        panel.dataset.betterYmusicFollowLyrics = !entering && (selected || firstEntry || adjacent || returning || continuing) ? 'advance' : '';
        if (!entering && (selected || firstEntry || adjacent)) trailLines(active, distance, first.height);
        else if (!continuing) clearTrails();
        selectionStart = null;
        panel.style.setProperty('--better-ymusic-list-y', offset + 'px');
        previousLine = active;
      }
      wasPreview = !!preview;
      reveal(intro);
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(align);
    }

    function browse(event) {
      if (panel.classList.contains('better-ymusic-panel')) {
        const wrapper = panel.querySelector('.swiper-wrapper');
        if (!wrapper || !desktop.matches || event.type !== 'wheel') return;
        event.preventDefault();
        const matrix = getComputedStyle(wrapper).transform;
        const y = matrix === 'none' ? 0 : new DOMMatrixReadOnly(matrix).m42;
        const delta = event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? panel.clientHeight : 1);
        const limit = panel.clientHeight * .42;
        panel.dataset.browsing = '';
        panel.style.setProperty('--better-ymusic-manual-y', Math.max(limit - wrapper.offsetHeight, Math.min(limit, y - delta)) + 'px');
      }
      selectionStart = null;
      clickedLine = null;
      browsing = true;
      release();
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        browsing = false;
        schedule();
      }, 2000);
    }

    // Swiper can seek on pointer release and suppress the subsequent click.
    let press = null;
    function startPress(event) {
      press = event.isPrimary && event.button === 0
        ? {id: event.pointerId, x: event.clientX, y: event.clientY}
        : null;
    }

    function endPress(event) {
      const start = press;
      press = null;
      if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) {
        selectLine(event);
      }
    }

    function selectLine(event) {
      const row = event.target.closest?.('.swiper-wrapper > [class*="SyncLyricsScroller_line__"]');
      if (!row || !desktop.matches || clickedLine === row) return;
      const first = firstTextRect(row);
      if (!first?.height) return;
      selectionStart = {row, top: first.top};
      clearTimeout(resumeTimer);
      browsing = false;
      clickedLine = row;
      reconcileClick = false;
      schedule();
      // A seek can update the playback class after the click. Reconcile if it is declined.
      resumeTimer = setTimeout(() => {
        reconcileClick = true;
        schedule();
      }, 750);
    }

    const observer = new MutationObserver(schedule);
    observer.observe(panel, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class']});
    const resize = new ResizeObserver(schedule);
    resize.observe(panel);
    if (cover) resize.observe(cover);
    panel.addEventListener('pointerdown', startPress, true);
    panel.addEventListener('pointerup', endPress, true);
    panel.addEventListener('click', selectLine, true);
    panel.addEventListener('wheel', browse, {passive: !panel.classList.contains('better-ymusic-panel')});
    panel.addEventListener('touchmove', browse, {passive: true});
    panel.addEventListener('transitionend', schedule);
    document.fonts.addEventListener('loadingdone', schedule);
    schedule();
    lyricsTracking = {panel, session, indicator, checkCover() {
      if (!cover?.isConnected) schedule();
    }, stop() {
      observer.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(revealTimer);
      delete panel.dataset.betterYmusicEntry;
      clearTimeout(resumeTimer);
      panel.removeEventListener('pointerdown', startPress, true);
      panel.removeEventListener('pointerup', endPress, true);
      panel.removeEventListener('click', selectLine, true);
      panel.removeEventListener('wheel', browse);
      panel.removeEventListener('touchmove', browse);
      panel.removeEventListener('transitionend', schedule);
      document.fonts.removeEventListener('loadingdone', schedule);
      release();
    }};
  }

  function scheduleUpdate() {
    if (updateQueued) return;
    updateQueued = true;
    requestAnimationFrame(() => {
      updateQueued = false;
      const dialog = document.querySelector(dialogSelector);
      observePlayer(dialog);
      const nextInfo = dialog?.querySelector(infoSelector);
      if (nextInfo !== info) {
        info = nextInfo;
        syncControls = info && buildControls(dialog, info);
      }
      const session = betterYmusicLyrics(dialog);
      trackLyrics(dialog, session);
      updateBackdrop(dialog);
      if (!dialog) return;
      updateCover(dialog);
      syncControls?.();
    });
  }

  const updates = new MutationObserver((changes) => {
    betterYmusicLyrics.invalidate?.(changes);
    if (changes.some(({ target, type }) => type === 'characterData'
      ? target.parentElement?.closest('[class*="FullscreenPlayerDesktopContent_meta__"], [class*="SyncLyricsLine_root__"]')
      : !(target instanceof Element) || !target.closest('[class^="better-ymusic-fullscreen-"]'))) {
      scheduleUpdate();
    }
  });
  const updateOptions = {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
    attributeFilter: ['data-better-ymusic-settling', 'href', 'data-better-ymusic-lyrics-open', 'aria-label', 'aria-pressed', 'aria-disabled', 'disabled', 'src', 'srcset', 'value'],
  };
  let watchedDialog, watchedBar;
  function observePlayer(dialog) {
    const bar = dialog ? document.querySelector(playerSelector) : null;
    if (watchedDialog === dialog && watchedBar === bar) return;
    updates.disconnect();
    watchedDialog = dialog;
    watchedBar = bar;
    if (dialog) updates.observe(dialog, updateOptions);
    if (bar && !dialog.contains(bar)) updates.observe(bar, updateOptions);
  }

  // Outside the player only watch for the app mounting or replacing its roots.
  new MutationObserver(changes => {
    if ((watchedDialog && !watchedDialog.isConnected) || (watchedBar && !watchedBar.isConnected)) {
      scheduleUpdate();
      return;
    }
    if (watchedDialog && watchedBar) return;
    const selector = watchedDialog ? playerSelector : dialogSelector;
    for (const change of changes) {
      for (const node of change.addedNodes || []) {
        if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) {
          scheduleUpdate();
          return;
        }
      }
    }
  }).observe(document, {subtree: true, childList: true});
  scheduleUpdate();
})();
