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

export function titleFor(item) {
  return item.title || item.name || (item.url ? decodeURIComponent(new URL(item.url).pathname.split('/').pop() || 'Медиафайл') : 'Медиафайл');
}

export function mediaKey(item) {
  try { return new URL(item.url).href.split('#')[0]; } catch { return item.url; }
}

export function mergeMedia(items) {
  const map = new Map();
  for (const raw of items || []) {
    if (!raw?.url) continue;
    const item = { ...raw, url: absoluteUrl(raw.url, raw.baseUrl), title: titleFor(raw) };
    if (!item.url || !mediaKind(item.url, item.contentType)) continue;
    const key = mediaKey(item);
    const previous = map.get(key);
    map.set(key, previous ? { ...previous, ...item, sources: [...new Set([...(previous.sources || []), ...(item.sources || [])])] } : { ...item, sources: item.sources || [] });
  }
  return [...map.values()].filter(x => !x.isSegment);
}

export function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return '—';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let n = value, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
