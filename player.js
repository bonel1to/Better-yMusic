(() => {
  const menuSelector = 'aside[class*="Navbar_root__"] nav[aria-label="Главное меню"]';
  let settingsLink;
  const settingsUpdates = new MutationObserver(updateSettings);

  function updateSettings() {
    const link = settingsLink;
    if (link.getAttribute('href') !== '/settings') link.setAttribute('href', '/settings');
    const text = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
    while (text.nextNode()) {
      if (text.currentNode.data.trim() === 'Концерты') text.currentNode.data = 'Настройки';
    }
    const icon = link.querySelector('svg');
    if (!icon || icon.hasAttribute('data-better-ymusic-gear')) return;
    icon.setAttribute('data-better-ymusic-gear', '');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.innerHTML = `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
      <path d="M10 2h4l.6 2.7 2 .9 2.5-.9 2 3.5-2 1.9v3.8l2 1.9-2 3.5-2.5-.9-2 .9L14 22h-4l-.6-2.7-2-.9-2.5.9-2-3.5 2-1.9v-3.8l-2-1.9 2-3.5 2.5.9 2-.9Z"/>
      <circle cx="12" cy="12" r="3.3"/>
    </g>`;
  }

  function mountSettings() {
    const menu = document.querySelector(menuSelector);
    if (!menu) return;
    // The active menu item has no href on the concerts page.
    settingsLink = menu.querySelector('a[href="/concerts"]') ||
      [...menu.querySelectorAll('a, [role="link"]')].find(item =>
        item.textContent.trim() === 'Концерты' || item.getAttribute('aria-label') === 'Концерты');
    if (!settingsLink) return;
    settingsUpdates.disconnect();
    settingsLink.title = 'Настройки';
    settingsLink.setAttribute('aria-label', 'Настройки');
    // Keep the browser's link behavior without invoking the concerts router.
    settingsLink.addEventListener('click', event => {
      event.stopPropagation();
      if (location.pathname === '/settings') event.preventDefault();
      else if (!(event.currentTarget instanceof HTMLAnchorElement)) location.assign('/settings');
    });
    updateSettings();
    settingsUpdates.observe(settingsLink, {
      subtree: true, childList: true, characterData: true, attributeFilter: ['href'],
    });
  }

  function updateCaption() {
    const meta = document.querySelector(metaSelector);
    if (meta !== watched) {
      updates.disconnect();
      watched = meta;
      if (meta) updates.observe(meta, {
        subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'title'],
      });
    }
    const caption = meta?.querySelector('[class*="VibePage_textContainer__"]');
    if (!caption) return;
    const context = meta.querySelector('[class*="VibePage_context__"]');
    const bar = meta.querySelector('[class*="VibePlayerbarTimecodeContent_center__"]')
      || meta.querySelector('[class*="VibePlayerBar_root__"]');
    if (!bar) return;

    caption.toggleAttribute('data-better-ymusic-centered', true);
    const parent = caption.offsetParent;
    if (!parent) return;
    const contextText = context?.textContent.trim().toLocaleLowerCase('ru');
    const wave = contextText === 'моя волна' ||
      (!contextText && (meta.hasAttribute('data-better-ymusic-wave') || caption.querySelector('[title="Моя волна"]')));
    meta.toggleAttribute('data-better-ymusic-wave', Boolean(wave));

    const top = context?.getBoundingClientRect().bottom ?? meta.getBoundingClientRect().top;
    const middle = (top + bar.getBoundingClientRect().top) / 2;
    if (wave) {
      const waveTop = Math.round(middle - meta.getBoundingClientRect().top - meta.clientTop + meta.scrollTop) + 'px';
      if (meta.style.getPropertyValue('--better-ymusic-wave-top') !== waveTop) {
        meta.style.setProperty('--better-ymusic-wave-top', waveTop);
      }
    }
    const offset = Math.round(middle - parent.getBoundingClientRect().top - parent.clientTop + parent.scrollTop) + 'px';
    if (caption.style.getPropertyValue('--better-ymusic-caption-top') !== offset) {
      caption.style.setProperty('--better-ymusic-caption-top', offset);
    }
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; updateCaption(); });
  }
  const metaSelector = '[class*="VibePage_meta__"]';
  let watched;
  const updates = new MutationObserver(schedule);
  new MutationObserver(changes => {
    if (!settingsLink?.isConnected) mountSettings();
    if (settingsLink) {
      const current = location.pathname === '/settings';
      if (current && !settingsLink.hasAttribute('aria-current')) settingsLink.setAttribute('aria-current', 'page');
      if (!current && settingsLink.hasAttribute('aria-current')) settingsLink.removeAttribute('aria-current');
    }
    if (watched) {
      if (!watched.isConnected) schedule();
      return;
    }
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (node.nodeType === 1 && (node.matches(metaSelector) || node.querySelector(metaSelector))) {
          schedule();
          return;
        }
      }
    }
  }).observe(document, {subtree: true, childList: true});
  mountSettings();
  window.addEventListener('resize', schedule);
  document.addEventListener('transitionend', () => { if (watched) schedule(); });
  schedule();
})();