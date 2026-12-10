function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function safeUrl(value) { try { const url = new URL(value); for (const key of [...url.searchParams.keys()]) if (/token|sig|auth|key|expires/i.test(key)) url.searchParams.set(key, '…'); return url.href; } catch { return String(value).replace(/([?&](?:token|sig|auth|key|expires)=)[^&]+/gi, '$1…'); } }

export async function fetchWithDiagnostics(url, options = {}) {
  const retries = Math.max(0, Number(options.retries ?? 3)), timeout = Number(options.timeout ?? 30000);
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const started = performance.now();
    try {
      options.onEvent?.({ type: 'request', url: safeUrl(url), attempt: attempt + 1, retries: retries + 1, referrer: options.referrer || '', credentials: 'include' });
      const response = await fetch(url, { credentials: 'include', referrer: options.referrer, referrerPolicy: options.referrerPolicy || 'strict-origin-when-cross-origin', headers: options.headers, signal });
      clearTimeout(timer);
      const elapsed = Math.round(performance.now() - started), contentType = response.headers.get('content-type') || '';
      options.onEvent?.({ type: 'response', url: safeUrl(url), status: response.status, contentType, elapsed, cors: response.type });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (error) {
      clearTimeout(timer); lastError = error.name === 'AbortError' ? new Error('Тайм-аут или отмена запроса') : error;
      options.onEvent?.({ type: 'retry', url: safeUrl(url), attempt: attempt + 1, error: lastError.message });
      if (options.signal?.aborted) throw new Error('Загрузка отменена');
      if (attempt < retries) await sleep(500 * 2 ** attempt);
    }
  }
  throw new Error(`Запрос не выполнен (${safeUrl(url)}): ${lastError?.message || 'неизвестная ошибка'}`);
}

export function ivBytes(value, sequence = 0) {
  if (value) { const hex = value.replace(/^0x/i, '').padStart(32, '0'); return Uint8Array.from(hex.match(/.{2}/g).map(byte => Number.parseInt(byte, 16))); }
  const iv = new Uint8Array(16); let n = sequence; for (let i = 15; i >= 0; i--) { iv[i] = n & 255; n = Math.floor(n / 256); } return iv;
}

export async function decryptAes128(data, keyData, iv) {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto API недоступен для AES-128');
  const key = await crypto.subtle.importKey('raw', keyData, { name: 'AES-CBC' }, false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data));
  const padding = plain[plain.length - 1];
  return padding > 0 && padding <= 16 && plain.slice(-padding).every(byte => byte === padding) ? plain.slice(0, -padding) : plain;
}

export async function downloadWithConcurrency(entries, options = {}) {
  const list = entries || [], concurrency = Math.max(1, Math.min(16, Number(options.concurrency || options.streams || 6))), output = new Array(list.length);
  let cursor = 0, completed = 0;
  async function worker() {
    while (true) {
      const index = cursor++; if (index >= list.length) return;
      const entry = list[index], response = await fetchWithDiagnostics(entry.url || entry, { ...options, headers: { ...(options.headers || {}), ...(entry.headers || {}) } }), bytes = new Uint8Array(await response.arrayBuffer());
      output[index] = { bytes, entry }; completed++; options.onProgress?.(completed, list.length, bytes.byteLength); options.onEvent?.({ type: 'segment', index: completed, total: list.length, bytes: bytes.byteLength });
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return output;
}

export async function downloadHlsEntries(entries, options = {}) {
  const keyCache = new Map(), mapEntries = [], seenMaps = new Set();
  for (const entry of entries) if (entry.map?.url && !seenMaps.has(entry.map.url)) { seenMaps.add(entry.map.url); mapEntries.push({ url: entry.map.url }); }
  if (entries.some(entry => entry.key && entry.key.method && entry.key.method !== 'AES-128' && entry.key.method !== 'NONE')) throw new Error('Поток использует SAMPLE-AES или другой неподдерживаемый метод защиты');
  const parts = await downloadWithConcurrency([...mapEntries, ...entries], options);
  for (let i = 0; i < parts.length; i++) {
    const { entry } = parts[i];
    if (!entry.key || entry.key.method === 'NONE') continue;
    let key = keyCache.get(entry.key.url);
    if (!key) { options.onStage?.('loading-key', `Загружаю ключ AES-128 для сегмента ${i + 1}`); const response = await fetchWithDiagnostics(entry.key.url, options); key = new Uint8Array(await response.arrayBuffer()); if (key.byteLength !== 16) throw new Error('Ключ AES-128 имеет неверную длину'); keyCache.set(entry.key.url, key); }
    options.onStage?.('decrypting', `Расшифровываю сегмент ${i + 1} из ${parts.length}`); parts[i].bytes = await decryptAes128(parts[i].bytes, key, ivBytes(entry.key.iv, entry.sequence));
  }
  return parts.map(part => part.bytes);
}

async function rangeSupport(url, opts) { const response = await fetchWithDiagnostics(url, { ...opts, headers: { ...(opts.headers || {}), Range: 'bytes=0-0' } }); const range = response.headers.get('content-range'), length = Number(range?.split('/')[1] || response.headers.get('content-length')); return { supported: Boolean(range?.startsWith('bytes')), length }; }

export async function downloadDirect(item, options = {}) {
  const probe = await rangeSupport(item.url, options), total = probe.length || Number(item.size) || 0, streams = Math.max(1, Math.min(16, Number(options.streams) || 6));
  if (!probe.supported || !total) return downloadSequential(item.url, options, total);
  const chunk = Math.ceil(total / streams); let downloaded = 0;
  const parts = await downloadWithConcurrency(Array.from({ length: streams }, (_, i) => ({ url: item.url, headers: { Range: `bytes=${i * chunk}-${Math.min(total - 1, (i + 1) * chunk - 1)}` } })).filter(entry => entry.headers.Range.split('-')[0] <= total - 1), { ...options, onProgress: (done, count, bytes) => { downloaded += bytes; options.onProgress?.(downloaded, total); }, concurrency: streams });
  return new Blob(parts.map(part => part.bytes), { type: item.contentType || 'application/octet-stream' });
}

async function downloadSequential(url, options, total) { const response = await fetchWithDiagnostics(url, options), reader = response.body?.getReader(); if (!reader) return new Blob([await response.arrayBuffer()]); const parts = []; let done = 0; while (true) { const { value, done: finished } = await reader.read(); if (finished) break; parts.push(value); done += value.byteLength; options.onProgress?.(done, total); } return new Blob(parts, { type: response.headers.get('content-type') || 'application/octet-stream' }); }

export async function downloadSegments(urls, options = {}) { const parts = await downloadWithConcurrency(urls, options); return new Blob(parts.map(part => part.bytes), { type: options.contentType || 'video/mp4' }); }
