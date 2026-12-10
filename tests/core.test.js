import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaKind, mergeMedia, formatApproxBytes, estimateSize } from '../src/core/media.js';
import { parseM3U8 } from '../src/core/manifests.js';
import { decryptAes128, ivBytes } from '../src/core/downloader.js';

test('определяет MIME и расширения', () => { assert.equal(mediaKind('https://x.test/a', 'video/mp4'), 'video'); assert.equal(mediaKind('https://x.test/live.m3u8', ''), 'hls'); assert.equal(mediaKind('https://x.test/a.mp3', ''), 'audio'); });
test('объединяет дубликаты и убирает сегменты', () => { const result = mergeMedia([{ url: 'https://x.test/a.mp4', title: 'A' }, { url: 'https://x.test/a.mp4#fragment', size: 12 }, { url: 'https://x.test/chunk.ts', kind: 'video', isSegment: true }]); assert.equal(result.length, 1); assert.equal(result[0].size, 12); });
test('разбирает master HLS с вариантами и относительными URL', () => {
  const parsed = parseM3U8('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e"\nlevels/360/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nlevels/720/index.m3u8\n', 'https://video.test/path/master.m3u8');
  assert.equal(parsed.type, 'master'); assert.equal(parsed.variants.length, 2); assert.equal(parsed.variants[0].height, 360); assert.equal(parsed.variants[1].bandwidth, 2400000); assert.equal(parsed.variants[0].url, 'https://video.test/path/levels/360/index.m3u8');
});
test('суммирует EXTINF во вложенном media playlist', () => {
  const parsed = parseM3U8('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:5.5,\nseg-1.ts\n#EXTINF:4.25,\nseg-2.ts\n#EXT-X-ENDLIST\n', 'https://video.test/levels/360/index.m3u8');
  assert.equal(parsed.type, 'media'); assert.equal(parsed.duration, 9.75); assert.equal(parsed.segmentCount, 2); assert.deepEqual(parsed.segments.map(segment => segment.url), ['https://video.test/levels/360/seg-1.ts', 'https://video.test/levels/360/seg-2.ts']);
});
test('оценивает размер по битрейту и длительности', () => { assert.equal(estimateSize(800000, 10), 1000000); assert.equal(formatApproxBytes(estimateSize(800000, 10)), '≈ 977 КБ'); assert.equal(formatApproxBytes(0), 'неизвестно'); });
test('берёт название страницы вместо имени master-плейлиста', () => { const [item] = mergeMedia([{ url: 'https://video.test/video-master.m3u8', kind: 'hls', title: 'video-master.m3u8' }], { ogTitle: 'Урок по истории', pageTitle: 'Урок по истории — Genius.Space' }); assert.equal(item.title, 'Урок по истории'); });
test('разбирает AES-128 ключ, IV и sequence', () => { const parsed = parseM3U8('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="keys/key.bin"\n#EXTINF:2,\npart.ts\n', 'https://video.test/hls/index.m3u8'); assert.equal(parsed.segments[0].key.method, 'AES-128'); assert.equal(parsed.segments[0].key.url, 'https://video.test/hls/keys/key.bin'); assert.equal(parsed.segments[0].sequence, 7); assert.equal(ivBytes(null, 7)[15], 7); });
test('разбирает отдельную HLS аудиодорожку', () => { const parsed = parseM3U8('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Русский",DEFAULT=YES,URI="audio/index.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="audio"\nvideo/index.m3u8\n', 'https://video.test/master.m3u8'); assert.equal(parsed.audioTracks[0].url, 'https://video.test/audio/index.m3u8'); assert.equal(parsed.variants[0].audio, 'audio'); });
test('расшифровывает AES-128 CBC и убирает PKCS#7 padding', async () => { const key = new Uint8Array(16); const iv = new Uint8Array(16); const plaintext = new TextEncoder().encode('media-segment'); const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['encrypt']); const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, cryptoKey, plaintext)); const result = await decryptAes128(encrypted, key, iv); assert.deepEqual(result, plaintext); });
