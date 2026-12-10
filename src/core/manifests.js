import { absoluteUrl } from './media.js';

export function parseM3U8(text, baseUrl) {
  const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean), variants = [], segments = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = Object.fromEntries([...lines[i].slice(18).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(m => [m[1], m[2].replace(/^"|"$/g, '')]));
      const uri = lines[i + 1] && !lines[i + 1].startsWith('#') ? lines[i + 1] : null;
      if (uri) variants.push({ url: absoluteUrl(uri, baseUrl), bandwidth: Number(attrs.BANDWIDTH) || 0, width: Number((attrs.RESOLUTION || 'x0').split('x')[0]) || 0, height: Number((attrs.RESOLUTION || '0x0').split('x')[1]) || 0, codecs: attrs.CODECS || '', audio: attrs.AUDIO || null });
    } else if (!lines[i].startsWith('#') && !lines[i - 1]?.startsWith('#EXT-X-STREAM-INF:')) segments.push(absoluteUrl(lines[i], baseUrl));
  }
  return { variants, segments, live: !text.includes('#EXT-X-ENDLIST') };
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
