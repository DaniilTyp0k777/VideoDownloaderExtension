import { mediaKind, mergeMedia } from '../core/media.js';
import { parseM3U8, parseMpd, expandDashTemplate } from '../core/manifests.js';
import { downloadDirect, downloadSegments } from '../core/downloader.js';

const tabs = new Map();
const jobs = new Map();
const tabItems = tabId => tabs.get(tabId) || [];

function add(tabId, item) { const next = mergeMedia([...tabItems(tabId), item]); tabs.set(tabId, next); }

chrome.webRequest.onBeforeRequest.addListener(d => {
  if (d.tabId < 0 || d.type === 'image' || d.type === 'font' || d.type === 'stylesheet') return;
  const kind = mediaKind(d.url, '');
  if (kind) add(d.tabId, { url: d.url, kind, title: d.url.split('/').pop(), source: 'network', isSegment: /(?:segment|chunk|frag|\.ts(?:$|\?))/i.test(d.url) });
}, { urls: ['<all_urls>'] });

chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0) return;
  const type = d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value || '';
  const kind = mediaKind(d.url, type); if (!kind) return;
  const length = Number(d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-length')?.value) || 0;
  add(d.tabId, { url: d.url, kind, contentType: type, size: length, source: 'network', isSegment: /(?:segment|chunk|frag|\.ts(?:$|\?))/i.test(d.url) });
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

chrome.tabs.onRemoved.addListener(tabId => { tabs.delete(tabId); for (const [id, job] of jobs) if (job.tabId === tabId) job.abort.abort(); });

async function analyze(tabId) {
  const response = await chrome.tabs.sendMessage(tabId, { type: 'COLLECT_MEDIA' }).catch(() => ({ items: [] }));
  return mergeMedia([...tabItems(tabId), ...(response?.items || [])]);
}

async function loadManifest(item) {
  const r = await fetch(item.url, { credentials: 'include' }); const text = await r.text();
  if (item.kind === 'hls') { const parsed = parseM3U8(text, item.url); return { ...item, manifest: parsed, variants: parsed.variants }; }
  const parsed = parseMpd(text, item.url); return { ...item, manifest: parsed, variants: parsed.representations };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id ?? message.tabId;
  (async () => {
    if (message.type === 'FRAME_MEDIA') { for (const item of message.items || []) add(tabId, item); return { ok: true }; }
    if (message.type === 'ANALYZE') return { items: await analyze(tabId) };
    if (message.type === 'GET_ITEMS') return { items: tabItems(message.tabId) };
    if (message.type === 'LOAD_MANIFEST') return await loadManifest(message.item);
    if (message.type === 'CANCEL') { jobs.get(message.jobId)?.abort.abort(); return { ok: true }; }
    if (message.type === 'DOWNLOAD') {
      const jobId = crypto.randomUUID(), abort = new AbortController(); jobs.set(jobId, { abort, tabId });
      const item = message.item, options = { streams: message.streams, signal: abort.signal, referrer: message.referrer, onProgress: (done, total) => chrome.runtime.sendMessage({ type: 'PROGRESS', jobId, done, total }).catch(() => {}) };
      (async () => {
        let blob;
        if (item.kind === 'direct' || item.kind === 'video' || item.kind === 'audio') blob = await downloadDirect(item, options);
        else if (item.kind === 'hls') { const manifest = item.manifest || (await loadManifest(item)).manifest; const urls = manifest.segments.length ? manifest.segments : manifest.variants[message.variant || 0] ? (await fetch(manifest.variants[message.variant || 0].url)).then(r => r.text()).then(t => parseM3U8(t, manifest.variants[message.variant || 0].url).segments) : []; blob = await downloadSegments(urls, { ...options, contentType: 'video/mp4' }); }
        else { const manifest = item.manifest || (await loadManifest(item)).manifest; const rep = manifest.representations?.[message.variant || 0]; blob = await downloadSegments(expandDashTemplate(rep), { ...options, contentType: rep?.mimeType || 'video/mp4' }); }
        const url = URL.createObjectURL(blob); await chrome.downloads.download({ url, filename: message.filename || 'media.bin', saveAs: true }); setTimeout(() => URL.revokeObjectURL(url), 60000); jobs.delete(jobId); chrome.runtime.sendMessage({ type: 'DONE', jobId, ok: true }).catch(() => {});
      })().catch(error => { jobs.delete(jobId); chrome.runtime.sendMessage({ type: 'DONE', jobId, ok: false, error: error.message }).catch(() => {}); });
      return { jobId, ok: true };
    }
    return { ok: false, error: 'Неизвестная команда' };
  })().then(sendResponse).catch(error => sendResponse({ ok: false, error: error.message })).finally(() => {});
  return true;
});
