(() => {
  const seen = new WeakSet();
  function collect(root, out) {
    if (!root?.querySelectorAll) return;
    for (const el of root.querySelectorAll('video,audio,source')) {
      const urls = [el.currentSrc, el.src, el.getAttribute('src')].filter(Boolean);
      for (const url of urls) out.push({ url, title: el.title || el.getAttribute('aria-label') || document.title, kind: el.tagName.toLowerCase() === 'audio' ? 'audio' : 'video', contentType: el.getAttribute('type') || '', duration: Number.isFinite(el.duration) ? el.duration : 0, width: el.videoWidth || 0, height: el.videoHeight || 0, preview: el.poster || '', source: 'dom' });
      if (el.shadowRoot && !seen.has(el)) { seen.add(el); collect(el.shadowRoot, out); }
    }
  }
  function collectCurrentFrame() { const items = []; collect(document, items); chrome.runtime.sendMessage({ type: 'FRAME_MEDIA', items }).catch(() => {}); return items; }
  collectCurrentFrame();
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => { if (message.type === 'COLLECT_MEDIA') sendResponse({ items: collectCurrentFrame() }); });
})();
