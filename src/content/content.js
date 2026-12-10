(() => {
  const seen = new WeakSet();
  const absolute = value => { try { return new URL(value, document.baseURI).href; } catch { return null; } };
  const meta = name => document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content || '';

  function framePreview(video) {
    if (video.poster) return absolute(video.poster);
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return '';
    try { const canvas = document.createElement('canvas'); canvas.width = Math.min(video.videoWidth, 640); canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth); canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height); return canvas.toDataURL('image/jpeg', 0.68); } catch { return ''; }
  }

  function collect(root, out, context) {
    if (!root?.querySelectorAll) return;
    for (const el of root.querySelectorAll('video,audio,source')) {
      const tag = el.tagName.toLowerCase(), url = el.currentSrc || el.src || el.getAttribute('src'), preview = tag === 'video' ? framePreview(el) : '';
      if (url) out.push({ url, title: context.ogTitle || context.pageTitle, pageTitle: context.pageTitle, ogTitle: context.ogTitle, preview: preview || context.ogImage, kind: tag === 'audio' ? 'audio' : 'video', contentType: el.getAttribute('type') || '', duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0, width: el.videoWidth || 0, height: el.videoHeight || 0, source: 'dom', pageUrl: context.pageUrl, referrer: context.pageUrl });
      if (el.shadowRoot && !seen.has(el)) { seen.add(el); collect(el.shadowRoot, out, context); }
    }
  }

  function collectCurrentFrame() {
    const context = { pageUrl: location.href, pageTitle: document.title, documentTitle: document.title, ogTitle: meta('og:title'), ogImage: absolute(meta('og:image')) };
    const items = []; collect(document, items, context);
    chrome.runtime.sendMessage({ type: 'FRAME_MEDIA', items, context }).catch(() => {});
    return { items, context };
  }

  collectCurrentFrame();
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => { if (message.type === 'COLLECT_MEDIA') sendResponse(collectCurrentFrame()); });
})();
