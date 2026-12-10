const active = new Map();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'OFFSCREEN_SAVE') return;
  (async () => {
    let url;
    try {
      const blob = new Blob((message.parts || []).map(part => part instanceof ArrayBuffer ? part : new Uint8Array(part)), { type: message.contentType || 'application/octet-stream' });
      url = URL.createObjectURL(blob); active.set(message.jobId, url);
      const downloadId = await chrome.downloads.download({ url, filename: message.filename || 'media.bin', saveAs: true });
      sendResponse({ ok: true, downloadId });
    } catch (error) { sendResponse({ ok: false, error: `Не удалось передать файл менеджеру загрузок: ${error.message}` }); }
    finally { if (url) { setTimeout(() => { URL.revokeObjectURL(url); active.delete(message.jobId); }, 60000); } }
  })();
  return true;
});
