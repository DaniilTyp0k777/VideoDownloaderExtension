import { mediaKind, mergeMedia, estimateSize } from '../core/media.js';
import { parseM3U8, parseMpd, expandDashTemplate } from '../core/manifests.js';
import { downloadDirect, downloadHlsEntries, downloadSegments, fetchWithDiagnostics } from '../core/downloader.js';

const tabs = new Map(), tabContexts = new Map(), jobs = new Map();
const tabItems = tabId => tabs.get(tabId) || [], contextFor = tabId => tabContexts.get(tabId) || {};
const statusText = { queued: 'В очереди', 'loading-manifest': 'Загружаю плейлист', 'loading-key': 'Загружаю ключ AES-128', 'downloading-segments': 'Загружаю сегменты', decrypting: 'Расшифровываю сегменты', assembling: 'Собираю файл', saving: 'Передаю в загрузки', done: 'Готово', error: 'Ошибка', cancelled: 'Отменено' };

function add(tabId, item) { const context = contextFor(tabId); tabs.set(tabId, mergeMedia([...tabItems(tabId), { ...item, pageUrl: item.pageUrl || context.pageUrl, referrer: item.referrer || context.pageUrl }], context)); }
function requestOptions(item) { const pageUrl = item.pageUrl || item.referrer; return { credentials: 'include', referrer: pageUrl || undefined, referrerPolicy: 'strict-origin-when-cross-origin' }; }
function safeUrl(value) { try { const url = new URL(value); for (const key of [...url.searchParams.keys()]) if (/token|sig|auth|key|expires/i.test(key)) url.searchParams.set(key, '…'); return url.href; } catch { return String(value); } }
function sendStatus(job) { chrome.runtime.sendMessage({ type: 'JOB_STATUS', job }).catch(() => {}); }
async function updateJob(job, patch) { const previousTime = job.updatedAt || job.startedAt, previousBytes = job.bytesDone || 0; Object.assign(job, patch, { updatedAt: Date.now(), label: statusText[patch.stage || job.stage] || job.stage }); if (job.bytesDone > previousBytes && job.updatedAt > previousTime) { job.speed = Math.round((job.bytesDone - previousBytes) * 1000 / (job.updatedAt - previousTime)); if (job.total && job.done) job.eta = Math.max(0, Math.round((job.total - job.done) / Math.max(1, job.done / ((job.updatedAt - job.startedAt) / 1000)))); } jobs.set(job.jobId, job); const { abort, ...stored } = job; await chrome.storage.session.set({ [`job:${job.jobId}`]: stored }); sendStatus(stored); }
async function getStoredJobs() { const all = await chrome.storage.session.get(null); return Object.values(all).filter(value => value?.jobId); }
async function ensureOffscreen() { if (chrome.offscreen?.hasDocument && await chrome.offscreen.hasDocument()) return; await chrome.offscreen.createDocument({ url: 'src/download/offscreen.html', reasons: ['BLOBS'], justification: 'Создание временного Blob URL для передачи готового файла менеджеру загрузок' }); }

async function fetchPlaylist(url, item, job, stage = 'loading-manifest') {
  await updateJob(job, { stage, currentUrl: safeUrl(url), message: `Запрос: ${safeUrl(url)}` });
  const response = await fetchWithDiagnostics(url, { ...requestOptions(item), onEvent: event => { if (event.type === 'response') updateJob(job, { httpStatus: event.status, message: `HTTP ${event.status}, ${event.contentType || 'тип не указан'}` }); else if (event.type === 'retry') updateJob(job, { message: `Повтор ${event.attempt}: ${event.error}` }); } });
  const text = await response.text();
  console.info('[Медиа-загрузчик] playlist', { url: safeUrl(url), status: response.status, contentType: response.headers.get('content-type') || '', beginning: text.slice(0, 240) });
  if (!text.trim()) throw new Error('Плейлист пустой');
  return text;
}

async function loadManifest(item, job) {
  if (!item?.url) throw new Error('У плейлиста отсутствует URL');
  const text = await fetchPlaylist(item.url, item, job), parsed = item.kind === 'hls' ? parseM3U8(text, item.url) : parseMpd(text, item.url);
  if (item.kind !== 'hls') return { ...item, manifest: parsed, variants: parsed.representations };
  if (parsed.type === 'media') return { ...item, manifest: parsed, variants: [], duration: parsed.duration, sizeEstimate: estimateSize(item.bandwidth, parsed.duration) };
  if (!parsed.variants.length) throw new Error('Master-плейлист не содержит вариантов качества');
  const variants = await Promise.all(parsed.variants.map(async variant => { try { const nestedText = await fetchPlaylist(variant.url, item, job); const media = parseM3U8(nestedText, variant.url); return { ...variant, duration: media.duration, sizeEstimate: estimateSize(variant.bandwidth || variant.averageBandwidth, media.duration), segments: media.segments, segmentCount: media.segmentCount, live: media.live }; } catch (error) { return { ...variant, error: error.message }; } }));
  const audioVariants = await Promise.all(parsed.audioTracks.filter(track => track.type === 'AUDIO' && track.url).map(async track => { try { const nestedText = await fetchPlaylist(track.url, item, job); const media = parseM3U8(nestedText, track.url); return { ...track, ...media, duration: media.duration, sizeEstimate: estimateSize(0, media.duration) }; } catch (error) { return { ...track, error: error.message }; } }));
  const valid = variants.filter(variant => !variant.error), duration = valid.reduce((max, variant) => Math.max(max, variant.duration || 0), 0), sizeEstimate = valid.length ? Math.max(...valid.map(variant => variant.sizeEstimate || 0)) : 0;
  return { ...item, manifest: { ...parsed, variants, audioVariants }, variants, audioVariants, duration, sizeEstimate, manifestError: valid.length ? undefined : (variants[0]?.error || 'Не удалось загрузить варианты качества') };
}

async function saveOffscreen(job, parts, contentType, filename) { await updateJob(job, { stage: 'saving', message: 'Создаю временный файл и передаю его менеджеру загрузок' }); await ensureOffscreen(); const result = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_SAVE', jobId: job.jobId, parts, contentType, filename }); if (!result?.ok) throw new Error(result?.error || 'Offscreen-документ не смог сохранить файл'); return result; }

async function runJob(job, message) {
  const watchdog = setInterval(() => { if (!['done', 'error', 'cancelled'].includes(job.stage) && Date.now() - (job.lastProgressAt || job.updatedAt || job.startedAt) > 5000) updateJob(job, { message: `Нет прогресса более 5 секунд. Этап: ${statusText[job.stage] || job.stage}${job.currentUrl ? `; URL: ${job.currentUrl}` : ''}` }); }, 3000);
  try {
    await updateJob(job, { stage: 'loading-manifest', message: 'Подготавливаю загрузку' });
    const loaded = message.item.kind === 'hls' ? (message.item.manifest ? message.item : await loadManifest(message.item, job)) : message.item;
    let parts, contentType = message.audio ? 'audio/mp4' : (message.item.contentType || 'video/mp4'), filename = message.filename || (message.audio ? 'audio.m4a' : 'video.mp4');
    if (loaded.kind === 'hls') {
      if (loaded.manifestError) throw new Error(loaded.manifestError);
      let entries;
      if (message.audio && loaded.audioVariants?.length) entries = loaded.audioVariants[0].segments;
      else if (loaded.manifest?.type === 'media') entries = loaded.manifest.segments;
      else { const index = Number.isInteger(message.variant) ? message.variant : 0, variant = loaded.variants?.[index]; if (!variant || variant.error) throw new Error(variant?.error || 'Вариант качества недоступен'); entries = variant.segments; }
      if (!entries?.length) throw new Error('В выбранном плейлисте нет сегментов');
      await updateJob(job, { stage: 'downloading-segments', total: entries.length, done: 0 });
      parts = await downloadHlsEntries(entries, { ...requestOptions(loaded), streams: message.streams, signal: job.abort.signal, onProgress: (done, total, bytes) => updateJob(job, { done, total, bytesDone: (job.bytesDone || 0) + bytes }), onStage: (stage, messageText) => updateJob(job, { stage, message: messageText }), onEvent: event => { if (event.type === 'response') updateJob(job, { httpStatus: event.status }); } });
    } else if (loaded.kind === 'direct' || loaded.kind === 'video' || loaded.kind === 'audio') {
      await updateJob(job, { stage: 'downloading-segments', message: 'Загружаю прямой файл' }); const blob = await downloadDirect(loaded, { ...requestOptions(loaded), streams: message.streams, signal: job.abort.signal, onProgress: (done, total) => updateJob(job, { done, total }) }); parts = [new Uint8Array(await blob.arrayBuffer())]; contentType = loaded.contentType || contentType;
    } else { const rep = loaded.manifest.representations?.[message.variant || 0]; parts = [new Uint8Array(await (await downloadSegments(expandDashTemplate(rep), { ...requestOptions(loaded), streams: message.streams, signal: job.abort.signal })).arrayBuffer())]; }
    await updateJob(job, { stage: 'assembling', message: 'Собираю временные части без перекодирования' });
    await saveOffscreen(job, parts, contentType, filename); await updateJob(job, { stage: 'done', done: job.total || job.done, message: 'Готово. Проверьте загрузки браузера.' });
  } catch (error) { const messageText = job.abort.signal.aborted ? 'Загрузка отменена' : error.message; await updateJob(job, { stage: job.abort.signal.aborted ? 'cancelled' : 'error', error: messageText, message: messageText }); } finally { clearInterval(watchdog); }
}

chrome.webRequest.onBeforeRequest.addListener(d => { if (d.tabId < 0 || ['image', 'font', 'stylesheet'].includes(d.type)) return; const kind = mediaKind(d.url, ''); if (kind) add(d.tabId, { url: d.url, kind, source: 'network', pageUrl: d.documentUrl, referrer: d.documentUrl, isSegment: /(?:segment|chunk|frag|\.ts(?:$|\?))/i.test(d.url) }); }, { urls: ['<all_urls>'] });
chrome.webRequest.onHeadersReceived.addListener(d => { if (d.tabId < 0) return; const type = d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value || '', kind = mediaKind(d.url, type); if (!kind) return; const length = Number(d.responseHeaders?.find(h => h.name.toLowerCase() === 'content-length')?.value) || 0; add(d.tabId, { url: d.url, kind, contentType: type, size: length, source: 'network', pageUrl: d.documentUrl, referrer: d.documentUrl, isSegment: /(?:segment|chunk|frag|\.ts(?:$|\?))/i.test(d.url) }); }, { urls: ['<all_urls>'] }, ['responseHeaders']);
chrome.tabs.onRemoved.addListener(tabId => { tabs.delete(tabId); tabContexts.delete(tabId); for (const job of jobs.values()) if (job.tabId === tabId) job.abort.abort(); });

async function analyze(tabId) { const response = await chrome.tabs.sendMessage(tabId, { type: 'COLLECT_MEDIA' }).catch(() => ({ items: [], context: {} })); if (response?.context) tabContexts.set(tabId, { ...contextFor(tabId), ...response.context }); const items = mergeMedia([...tabItems(tabId), ...(response?.items || [])], contextFor(tabId)); const enriched = await Promise.all(items.map(async item => { if (item.kind !== 'hls') return item; const job = { jobId: `analysis-${tabId}`, stage: 'loading-manifest', abort: new AbortController(), tabId }; try { return await loadManifest(item, job); } catch (error) { return { ...item, manifestError: error.message, variants: [] }; } })); tabs.set(tabId, mergeMedia(enriched, contextFor(tabId))); return tabs.get(tabId) || []; }

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'OFFSCREEN_SAVE') return false;
  const tabId = sender.tab?.id ?? message.tabId;
  (async () => {
    if (message.type === 'FRAME_MEDIA') { if (sender.frameId === 0 || !tabContexts.has(tabId)) tabContexts.set(tabId, { ...contextFor(tabId), ...(message.context || {}), pageUrl: message.context?.pageUrl || sender.tab?.url }); for (const item of message.items || []) add(tabId, item); return { ok: true }; }
    if (message.type === 'ANALYZE') return { items: await analyze(tabId) };
    if (message.type === 'GET_ITEMS') return { items: tabItems(message.tabId) };
    if (message.type === 'GET_JOBS') return { jobs: await getStoredJobs() };
    if (message.type === 'CANCEL') { const job = jobs.get(message.jobId); if (job) job.abort.abort(); return { ok: true }; }
    if (message.type === 'DOWNLOAD') { const jobId = crypto.randomUUID(), abort = new AbortController(), job = { jobId, tabId, abort, stage: 'queued', done: 0, total: 0, startedAt: Date.now(), item: { url: safeUrl(message.item.url) } }; jobs.set(jobId, job); await updateJob(job, {}); runJob(job, message); return { ok: true, jobId }; }
    return { ok: false, error: 'Неизвестная команда' };
  })().then(sendResponse).catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});
