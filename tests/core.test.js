import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaKind, mergeMedia, formatBytes } from '../src/core/media.js';
import { parseM3U8 } from '../src/core/manifests.js';

test('определяет MIME и расширения', () => { assert.equal(mediaKind('https://x.test/a', 'video/mp4'), 'video'); assert.equal(mediaKind('https://x.test/live.m3u8', ''), 'hls'); assert.equal(mediaKind('https://x.test/a.mp3', ''), 'audio'); });
test('объединяет дубликаты и убирает сегменты', () => { const result = mergeMedia([{ url: 'https://x.test/a.mp4', title: 'A' }, { url: 'https://x.test/a.mp4#fragment', size: 12 }, { url: 'https://x.test/chunk.ts', kind: 'video', isSegment: true }]); assert.equal(result.length, 1); assert.equal(result[0].size, 12); });
test('разбирает HLS варианты и сегменты', () => { const parsed = parseM3U8('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n', 'https://x.test/master.m3u8'); assert.equal(parsed.variants[0].height, 360); assert.equal(parsed.variants[0].url, 'https://x.test/low.m3u8'); });
test('форматирует размер', () => assert.equal(formatBytes(1024 * 1024), '1.0 МБ'));
