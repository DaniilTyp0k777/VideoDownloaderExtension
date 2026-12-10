export async function requestWithRetry(url, options = {}, retries = 3) {
  let error;
  for (let i = 0; i <= retries; i++) {
    try { const r = await fetch(url, { credentials: 'include', referrer: options.referrer, headers: options.headers, signal: options.signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; } catch (e) { error = e; if (i < retries) await new Promise(resolve => setTimeout(resolve, 500 * 2 ** i)); }
  }
  throw error;
}

async function rangeSupport(url, opts) {
  const response = await requestWithRetry(url, { ...opts, headers: { ...(opts.headers || {}), Range: 'bytes=0-0' } });
  const range = response.headers.get('content-range'), length = Number(range?.split('/')[1] || response.headers.get('content-length'));
  return { supported: Boolean(range?.startsWith('bytes')), length };
}

export async function downloadDirect(item, options = {}) {
  const probe = await rangeSupport(item.url, options), total = probe.length || Number(item.size) || 0;
  const streams = Math.max(1, Math.min(16, Number(options.streams) || 6));
  if (!probe.supported || !total) return downloadSequential(item.url, options, total);
  const chunk = Math.ceil(total / streams), parts = Array.from({ length: streams }, (_, i) => [i * chunk, Math.min(total - 1, (i + 1) * chunk - 1)]).filter(([a, b]) => a <= b);
  let done = 0;
  const buffers = await Promise.all(parts.map(async ([start, end]) => { const r = await requestWithRetry(item.url, { ...options, headers: { ...(options.headers || {}), Range: `bytes=${start}-${end}` } }); const b = new Uint8Array(await r.arrayBuffer()); done += b.length; options.onProgress?.(done, total); return b; }));
  return new Blob(buffers, { type: item.contentType || 'application/octet-stream' });
}

async function downloadSequential(url, options, total) { const r = await requestWithRetry(url, options); const reader = r.body?.getReader(); if (!reader) return new Blob([await r.arrayBuffer()]); const parts = []; let done = 0; while (true) { const { value, done: finished } = await reader.read(); if (finished) break; parts.push(value); done += value.byteLength; options.onProgress?.(done, total); } return new Blob(parts, { type: r.headers.get('content-type') || 'application/octet-stream' }); }

export async function downloadSegments(urls, options = {}) { let done = 0; const parts = await Promise.all(urls.map(async url => { const r = await requestWithRetry(url, options); const b = await r.arrayBuffer(); done += b.byteLength; options.onProgress?.(done, 0); return b; })); return new Blob(parts, { type: options.contentType || 'video/mp4' }); }
