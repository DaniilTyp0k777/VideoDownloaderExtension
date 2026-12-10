import { absoluteUrl } from './media.js';

function parseAttributes(value) {
  return Object.fromEntries([...value.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi)].map(match => [match[1].toUpperCase(), match[2].replace(/^"|"$/g, '')]));
}

export function parseM3U8(text, baseUrl) {
  const lines = text.split(/\r?\n/).map(line => line.trim()), variants = [], segments = [], audioTracks = [];
  let duration = 0, pendingDuration = null, isMaster = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMaster = true;
      const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      const uri = lines.slice(i + 1).find(next => next && !next.startsWith('#'));
      if (uri) {
        const resolution = (attrs.RESOLUTION || '').match(/^(\d+)x(\d+)$/i);
        variants.push({ url: absoluteUrl(uri, baseUrl), bandwidth: Number(attrs.BANDWIDTH) || 0, averageBandwidth: Number(attrs['AVERAGE-BANDWIDTH']) || 0, width: Number(resolution?.[1]) || 0, height: Number(resolution?.[2]) || 0, codecs: attrs.CODECS || '', audio: attrs.AUDIO || null, name: attrs.NAME || '' });
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs.URI) audioTracks.push({ type: attrs.TYPE || '', group: attrs['GROUP-ID'] || '', name: attrs.NAME || '', language: attrs.LANGUAGE || '', url: absoluteUrl(attrs.URI, baseUrl), default: attrs.DEFAULT === 'YES' });
      continue;
    }
    if (line.startsWith('#EXTINF:')) { pendingDuration = Number.parseFloat(line.slice('#EXTINF:'.length).split(',')[0]); continue; }
    if (!line.startsWith('#')) {
      const uri = absoluteUrl(line, baseUrl);
      if (uri && !isMaster) { segments.push(uri); if (Number.isFinite(pendingDuration)) duration += pendingDuration; }
      pendingDuration = null;
    }
  }
  return { type: isMaster ? 'master' : 'media', variants, audioTracks, segments, duration, segmentCount: segments.length, live: !text.includes('#EXT-X-ENDLIST') };
}

function xmlAttrs(source) { return Object.fromEntries([...source.matchAll(/([A-Za-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1], m[2] ?? m[3] ?? ''])); }

export function parseMpd(text, baseUrl) {
  const root = xmlAttrs(text.match(/<MPD\b([^>]*)>/i)?.[1] || ''), representations = [];
  const period = text.match(/<Period\b[^>]*>([\s\S]*?)<\/Period>/i)?.[1] || text;
  for (const adaptationMatch of period.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi)) {
    const adaptationAttrs = xmlAttrs(adaptationMatch[1]), body = adaptationMatch[2], adaptationBase = body.match(/<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i)?.[1] || '';
    const adaptationTemplate = body.match(/<SegmentTemplate\b([^>]*)\/?>(?:[\s\S]*?<\/SegmentTemplate>)?/i)?.[1];
    for (const repMatch of body.matchAll(/<Representation\b([^>]*)(?:\/>|>([\s\S]*?)<\/Representation>)/gi)) {
      const attrs = { ...adaptationAttrs, ...xmlAttrs(repMatch[1]) }, repBody = repMatch[2] || '', templateAttrs = repBody.match(/<SegmentTemplate\b([^>]*)\/?>(?:[\s\S]*?<\/SegmentTemplate>)?/i)?.[1] || adaptationTemplate, template = templateAttrs ? xmlAttrs(templateAttrs) : null;
      const base = repBody.match(/<BaseURL\b[^>]*>([^<]+)<\/BaseURL>/i)?.[1] || adaptationBase;
      representations.push({ id: attrs.id || null, bandwidth: Number(attrs.bandwidth) || 0, width: Number(attrs.width) || 0, height: Number(attrs.height) || 0, mimeType: attrs.mimeType || '', codecs: attrs.codecs || '', url: base ? absoluteUrl(base, baseUrl) : null, template: template ? { media: template.media || null, initialization: template.initialization || null, timescale: Number(template.timescale) || 1, duration: Number(template.duration) || 0, startNumber: Number(template.startNumber) || 1 } : null });
    }
  }
  return { representations, dynamic: root.type === 'dynamic' };
}

export function expandDashTemplate(rep, count = 1000) {
  if (!rep.template || !rep.template.media || !rep.url) return rep.url ? [rep.url] : [];
  const t = rep.template, out = [];
  if (t.initialization) out.push(rep.url.replace(/[^/]*$/, t.initialization.replace('$RepresentationID$', rep.id || '')));
  for (let n = t.startNumber; n < t.startNumber + count; n++) out.push(rep.url.replace(/[^/]*$/, t.media.replace('$RepresentationID$', rep.id || '').replace('$Number$', String(n))));
  return out;
}
