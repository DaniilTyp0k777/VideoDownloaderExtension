import { mediaKind, mergeMedia, estimateSize } from '../core/media.js';
import { parseM3U8, parseMpd, expandDashTemplate } from '../core/manifests.js';
import { downloadDirect, downloadSegments } from '../core/downloader.js';

const tabs = new Map();
const tabContexts = new Map();
const jobs = new Map();
const tabItems = tabId => tabs.get(tabId) || [];
const contextFor = tabId => tabContexts.get(tabId) || {};

function add(tabId, item) {
  const context = contextFor(tabId);
  tabs.set(tabId, mergeMedia([...tabItems(tabId), { ...item, pageUrl: item.pageUrl || context.pageUrl, referrer: item.referrer || context.pageUrl }], context));
}

function requestOptions(item) {
  const pageUrl = item.pageUrl || item.referrer;
  return { credentials: 'include', referrer: pageUrl || undefined, referrerPolicy: 'strict-origin-when-cross-origin' };
}

async function fetchPlaylist(url, item) {
  let response;
  try { response = await fetch(url, { ...requestOptions(item) }); } catch (error) { throw new Error(`Не удалось загрузить плейлист: ${error.message}`); }
  const text = await response.text();
  const contentType = response.headers.get('content-type') || '';
  console.info('[Медиа-загрузчик] HLS playlist response', { url, status: response.status, contentType, beginning: text.slice(0, 240) });
  if (!response.ok) throw new Error(`Плейлист вернул HTTP ${response.status}`);
  if (!text.trim()) throw new Error('Плейлист пустой');
  return { text, contentType };
}

async function loadManifest(item) {
  if (!item?.url) throw new Error('У плейлиста отсутствует URL');
  const { text } = await fetchPlaylist(item.url, item);
  if (item.kind === 'hls') {
    const parsed = parseM3U8(text, item.url);
    if (parsed.type === 'media') return { ...item, manifest: parsed, variants: [], duration: parsed.duration, sizeEstimate: estimateSize(item.bandwidth || item.averageBandwidth, parsed.duration) };
    if (parsed.type === 'master' && !parsed.variants.length) throw new Error('Master-плейлист не содержит вариантов качества');
    const variants = await Promise.all(parsed.variants.map(async variant => {
      try {
        const nested = await fetchPlaylist(variant.url, item);
        const media = parseM3U8(nested.text, variant.url);
        const duration = media.duration;
        return { ...variant, duration, sizeEstimate: estimateSize(variant.bandwidth || variant.averageBandwidth, duration), segments: media.segments, segmentCount: media.segmentCount, live: media.live };
      } catch (error) { return { ...variant, error: error.message }; }
    }));
    const valid = variants.filter(variant => !variant.error);
    const duration = valid.reduce((max, variant) => Math.max(max, variant.duration || 0), 0);
    const sizeEstimate = valid.length ? Math.max(...valid.map(variant => variant.sizeEstimate || 0)) : 0;
    const manifestError = parsed.type === 'master' && !valid.length ? (variants[0]?.error || 'Не удалось загрузить варианты качества') : undefined;
    return { ...item, manifest: { ...parsed, variants }, variants, duration, sizeEstimate, manifestError };
  }
  const manifest = parseMpd(text, item.url);
  return { ...item, manifest, variants: manifest.representations };
}

chrome.webRequest.onBeforeRequest.addListener(d => {
  if (d.tabId < 0 || d.type === 'image' || d.type === 'font' || d.type === 'stylesheet') return;
  const kind = mediaKind(d.url, '');
  if (kind) add(d.tabId, { url: d.url, kind, source: 'network', pageUrl: d.documentUrl, referrer: d.documentUrl, isSegment: /(?:segment|chunk|frag|\.ts(?:$|\?))/i.test(d.url) });
}, { urls: ['<all_urls>'] });

chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0) return;
  const type = d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value || '';
  const kind = mediaKind(d.url, type); if (!kind) return;
  const length = Number(d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-length')?.value) || 0;
  add(d.tabId, { url: d.url, kind, contentType: type, size: length, source: 'network', pageUrl: d.documentUrl, referrer: d.documentUrl, isSegment: /(?:segment|chunk|frag|\.ts(?:$|\?))/i.test(d.url) });
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

chrome.tabs.onRemoved.addListener(tabId => { tabs.delete(tabId); tabContexts.delete(tabId); for (const [id, job] of jobs) if (job.tabId === tabId) job.abort.abort(); });

async function analyze(tabId) {
  const response = await chrome.tabs.sendMessage(tabId, { type: 'COLLECT_MEDIA' }).catch(() => ({ items: [], context: {} }));
  if (response?.context) tabContexts.set(tabId, { ...contextFor(tabId), ...response.context });
  let items = mergeMedia([...tabItems(tabId), ...(response?.items || [])], contextFor(tabId));
  const enriched = await Promise.all(items.map(async item => {
    if (item.kind !== 'hls') return item;
    try { return await loadManifest(item); } catch (error) { return { ...item, manifestError: error.message, variants: [] }; }
  }));
  tabs.set(tabId, mergeMedia(enriched, contextFor(tabId)));
  return tabs.get(tabId) || [];
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id ?? message.tabId;
  (async () => {
    if (message.type === 'FRAME_MEDIA') {
      if (sender.frameId === 0 || !tabContexts.has(tabId)) tabContexts.set(tabId, { ...contextFor(tabId), ...(message.context || {}), pageUrl: message.context?.pageUrl || sender.tab?.url });
      for (const item of message.items || []) add(tabId, item);
      return { ok: true };
    }
    if (message.type === 'ANALYZE') return { items: await analyze(tabId) };
    if (message.type === 'GET_ITEMS') return { items: tabItems(message.tabId) };
    if (message.type === 'LOAD_MANIFEST') return await loadManifest({ ...message.item, ...contextFor(tabId) });
    if (message.type === 'CANCEL') { jobs.get(message.jobId)?.abort.abort(); return { ok: true }; }
    if (message.type === 'DOWNLOAD') {
      const jobId = crypto.randomUUID(), abort = new AbortController(); jobs.set(jobId, { abort, tabId });
      const item = message.item, options = { ...requestOptions(item), streams: message.streams, signal: abort.signal, onProgress: (done, total) => chrome.runtime.sendMessage({ type: 'PROGRESS', jobId, done, total }).catch(() => {}) };
      (async () => {
        let blob;
        if (item.kind === 'direct' || item.kind === 'video' || item.kind === 'audio') blob = await downloadDirect(item, options);
        else if (item.kind === 'hls') {
          const loaded = item.manifest ? item : await loadManifest(item);
          if (loaded.manifestError) throw new Error(loaded.manifestError);
          if (loaded.manifest?.type === 'media') { blob = await downloadSegments(loaded.manifest.segments, { ...options, contentType: 'video/mp4' }); }
          else {
            const variant = loaded.variants?.[message.variant || 0];
            if (!variant || variant.error) throw new Error(variant?.error || 'Вариант качества недоступен');
            blob = await downloadSegments(variant.segments || [], { ...options, contentType: 'video/mp4' });
          }
        } else {
          const loaded = item.manifest ? item : await loadManifest(item), rep = loaded.manifest.representations?.[message.variant || 0];
          blob = await downloadSegments(expandDashTemplate(rep), { ...options, contentType: rep?.mimeType || 'video/mp4' });
        }
        const url = URL.createObjectURL(blob); await chrome.downloads.download({ url, filename: message.filename || 'media.bin', saveAs: true }); setTimeout(() => URL.revokeObjectURL(url), 60000); jobs.delete(jobId); chrome.runtime.sendMessage({ type: 'DONE', jobId, ok: true }).catch(() => {});
      })().catch(error => { jobs.delete(jobId); chrome.runtime.sendMessage({ type: 'DONE', jobId, ok: false, error: error.message }).catch(() => {}); });
      return { jobId, ok: true };
    }
    return { ok: false, error: 'Неизвестная команда' };
  })().then(sendResponse).catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});
