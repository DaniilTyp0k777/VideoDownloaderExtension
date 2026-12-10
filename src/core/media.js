export const DIRECT_EXTENSIONS = /\.(mp4|webm|mov|m4v|m4a|mp3|ogg)(?:$|[?#])/i;
export const MANIFEST_EXTENSIONS = /\.(m3u8|mpd)(?:$|[?#])/i;
export const MEDIA_TYPES = /^(video|audio)\//i;

export function absoluteUrl(value, base = globalThis.location?.href || 'http://localhost/') {
  try { return new URL(value, base).href; } catch { return null; }
}

export function mediaKind(url, contentType = '') {
  const type = contentType.split(';')[0].toLowerCase();
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (/mpegurl|vnd\.apple\.mpegurl/i.test(type) || /\.m3u8(?:$|[?#])/i.test(url)) return 'hls';
  if (/dash\+xml/i.test(type) || /\.mpd(?:$|[?#])/i.test(url)) return 'dash';
  if (/\.m4a|\.mp3|\.ogg(?:$|[?#])/i.test(url)) return 'audio';
  if (/\.mp4|\.webm|\.mov|\.m4v(?:$|[?#])/i.test(url)) return 'video';
  return null;
}

function fileNameFromUrl(url) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { return ''; }
}

function genericTitle(value, url) {
  const title = String(value || '').trim();
  if (!title) return true;
  const file = fileNameFromUrl(url).toLowerCase();
  return title.toLowerCase() === file || /\.(m3u8|mpd|ts|m4s)$/i.test(title);
}

export function titleFor(item, context = {}) {
  const candidates = [item.ogTitle, item.pageTitle, item.documentTitle, context.ogTitle, context.pageTitle, context.documentTitle, item.title];
  return candidates.find(title => title && !genericTitle(title, item.url)) || candidates.find(Boolean) || fileNameFromUrl(item.url) || 'Медиафайл';
}

export function mediaKey(item) {
  try { return new URL(item.url).href.split('#')[0]; } catch { return item.url; }
}

export function estimateSize(bandwidth, duration) {
  return Number.isFinite(bandwidth) && bandwidth > 0 && Number.isFinite(duration) && duration > 0 ? bandwidth * duration / 8 : 0;
}

export function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return 'неизвестно';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let n = value, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatApproxBytes(value) { return value > 0 ? `≈ ${formatBytes(value)}` : 'неизвестно'; }

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds === 0) return 'неизвестно';
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

export function mergeMedia(items, context = {}) {
  const map = new Map();
  for (const raw of items || []) {
    if (!raw?.url) continue;
    const item = { ...raw, url: absoluteUrl(raw.url, raw.baseUrl), title: titleFor(raw, context), pageTitle: raw.pageTitle || context.pageTitle || context.documentTitle, ogTitle: raw.ogTitle || context.ogTitle, preview: raw.preview || context.ogImage };
    if (!item.url || !mediaKind(item.url, item.contentType)) continue;
    const key = mediaKey(item), previous = map.get(key);
    if (!previous) { map.set(key, { ...item, sources: item.sources || [] }); continue; }
    const manifestKind = ['hls', 'dash'].includes(previous.kind) ? previous.kind : item.kind;
    const merged = { ...previous, ...item, kind: manifestKind, title: titleFor({ ...previous, ...item, kind: manifestKind }, context), preview: previous.preview || item.preview || context.ogImage, duration: item.duration || previous.duration || 0, width: item.width || previous.width || 0, height: item.height || previous.height || 0, size: item.size || previous.size || 0, sources: [...new Set([...(previous.sources || []), ...(item.sources || [])])] };
    map.set(key, merged);
  }
  return [...map.values()].filter(x => !x.isSegment);
}
