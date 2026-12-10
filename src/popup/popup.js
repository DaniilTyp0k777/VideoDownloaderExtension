import { formatApproxBytes, formatDuration } from '../core/media.js';

const $ = selector => document.querySelector(selector);
let tabId, items = [];
const state = new Map();

function esc(value) { return String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function variantLabel(variant, index) { const quality = variant.width && variant.height ? `${variant.width}×${variant.height}` : `Вариант ${index + 1}`; const bitrate = variant.bandwidth ? ` · ${(variant.bandwidth / 1000).toFixed(0)} кбит/с` : ''; const duration = variant.duration ? ` · ${formatDuration(variant.duration)}` : ''; return `${quality}${bitrate}${duration}`; }
function details(item) { const quality = item.variants?.length ? `${item.variants.length} вариантов` : item.width && item.height ? `${item.width}×${item.height}` : 'качество не указано'; return [String(item.kind || '').toUpperCase(), quality, formatApproxBytes(item.sizeEstimate || item.size || 0), formatDuration(item.duration)].join(' · '); }
function variantSelect(item) { if (!item.variants?.length) return ''; return `<select class="variant" aria-label="Качество">${item.variants.map((variant, index) => `<option value="${index}" ${variant.error ? 'disabled' : ''}>${esc(variantLabel(variant, index))}${variant.error ? ' · недоступно' : ''}</option>`).join('')}</select>`; }
function render() {
  $('#list').innerHTML = items.length ? items.map((item, i) => `<article class="card" data-index="${i}"><div class="row">${item.preview ? `<img class="thumb" src="${esc(item.preview)}" alt="Превью" onerror="this.style.display='none'">` : '<div class="thumb"></div>'}<div style="min-width:0"><div class="name" title="${esc(item.url)}">${esc(item.title)}</div><div class="meta">${esc(details(item))}</div></div></div>${item.kind === 'hls' ? `<div class="selects">${variantSelect(item)}<select class="streams" aria-label="Количество потоков"><option value="6">Потоки: 6</option>${[1, 2, 4, 8, 12, 16].map(n => `<option value="${n}">Потоки: ${n}</option>`).join('')}</select></div>` : ''}${item.manifestError ? `<div class="error">Не удалось загрузить HLS-плейлист: ${esc(item.manifestError)}</div>` : ''}<div class="actions"><button data-action="play">▶ Смотреть</button><button data-action="download">⬇ Скачать</button></div><div class="job" hidden><progress max="1" value="0"></progress><div class="meta"></div><button data-action="cancel">Отменить</button></div></article>`).join('') : '<p class="status">Медиафайлы не найдены. Попробуйте страницу с загруженным видео или аудио.</p>';
}

async function analyze() {
  $('#analyze').disabled = true; $('#status').textContent = 'Анализирую DOM, метаданные и сетевые запросы…';
  try { const result = await chrome.runtime.sendMessage({ type: 'ANALYZE', tabId }); items = result?.items || []; $('#status').textContent = `Найдено: ${items.length}`; render(); } catch (error) { $('#status').textContent = `Ошибка анализа: ${error.message}`; }
  $('#analyze').disabled = false;
}
function filename(item) { try { return decodeURIComponent(new URL(item.url).pathname.split('/').pop()) || 'media.bin'; } catch { return 'media.bin'; } }
async function prepareCard(card, item) {
  if (item.kind !== 'hls' || item.variants?.length || item.manifestError) return card;
  const result = await chrome.runtime.sendMessage({ type: 'LOAD_MANIFEST', item }); Object.assign(item, result || {}); render(); return document.querySelector(`.card[data-index="${items.indexOf(item)}"]`) || card;
}
async function download(card, item) {
  const job = card.querySelector('.job'); job.hidden = false; const text = job.querySelector('.meta'), streams = Number(card.querySelector('.streams')?.value || 6);
  const result = await chrome.runtime.sendMessage({ type: 'DOWNLOAD', item, streams, variant: Number(card.querySelector('.variant')?.value || 0), filename: filename(item) });
  if (!result?.ok) text.textContent = `Ошибка: ${result?.error || 'не удалось скачать'}`; else { state.set(item.url, result.jobId); text.textContent = 'Загрузка началась'; }
}

$('#list').addEventListener('click', async event => {
  const button = event.target.closest('button'); if (!button) return;
  const card = button.closest('.card'), item = items[Number(card.dataset.index)], action = button.dataset.action;
  if (action === 'play') chrome.tabs.create({ url: chrome.runtime.getURL(`src/player/player.html?url=${encodeURIComponent(item.url)}&title=${encodeURIComponent(item.title)}`) });
  if (action === 'download') { const freshCard = await prepareCard(card, item); await download(freshCard, item); }
  if (action === 'cancel') { const jobId = state.get(item.url); if (jobId) await chrome.runtime.sendMessage({ type: 'CANCEL', jobId }); }
});
chrome.runtime.onMessage.addListener(message => {
  if (message.type === 'PROGRESS') { const card = [...document.querySelectorAll('.card')].find(element => state.get(items[Number(element.dataset.index)]?.url) === message.jobId); if (card) { card.querySelector('progress').value = message.total ? message.done / message.total : 0; card.querySelector('.meta').textContent = message.total ? `${(message.done / 1048576).toFixed(1)} / ${(message.total / 1048576).toFixed(1)} МБ` : `${(message.done / 1048576).toFixed(1)} МБ`; } }
  if (message.type === 'DONE') { const card = [...document.querySelectorAll('.card')].find(element => state.get(items[Number(element.dataset.index)]?.url) === message.jobId); if (card) card.querySelector('.meta').textContent = message.ok ? 'Готово. Проверьте загрузки браузера.' : `Ошибка: ${message.error}`; }
});
$('#theme').onclick = () => { document.body.classList.toggle('dark'); chrome.storage.local.set({ dark: document.body.classList.contains('dark') }); };
$('#analyze').onclick = analyze;
(async () => { const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); tabId = tab.id; $('#page').textContent = tab.title || tab.url; const settings = await chrome.storage.local.get('dark'); if (settings.dark) document.body.classList.add('dark'); const existing = await chrome.runtime.sendMessage({ type: 'GET_ITEMS', tabId }); items = existing.items || []; render(); })();
