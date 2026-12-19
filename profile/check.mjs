// Checks every generated card: well-formed XML, GitHub-safe (no scripts, no outside files), looping 10-14 s,
// and that README.md points at real files with alt text.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const cardsDir = path.join(here, 'cards');
const problems = [];

function wellFormed(xml) {
  const err = [];
  const stack = [];
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  let i = 0;
  while (i < xml.length) {
    if (xml[i] === '<') {
      if (xml.startsWith('<!--', i)) { const e = xml.indexOf('-->', i); if (e < 0) return ['unterminated comment']; i = e + 3; continue; }
      if (xml.startsWith('<?', i)) { const e = xml.indexOf('?>', i); if (e < 0) return ['unterminated declaration']; i = e + 2; continue; }
      tag.lastIndex = i;
      const m = tag.exec(xml);
      if (!m) return [`bad tag near: ${xml.slice(i, i + 60)}`];
      const [all, close, name, , self] = m;
      if (close) { if (stack.pop() !== name) return [`mismatched </${name}>`]; }
      else if (!self) stack.push(name);
      i += all.length;
    } else {
      const e = xml.indexOf('<', i);
      const text = xml.slice(i, e < 0 ? xml.length : e);
      if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text)) err.push('bare & in text');
      i = e < 0 ? xml.length : e;
    }
  }
  if (stack.length) err.push(`unclosed <${stack.pop()}>`);
  return err;
}

const files = (await fs.readdir(cardsDir)).filter((f) => f.endsWith('.svg')).sort();
if (!files.length) problems.push('no cards found, run npm run render');
for (const file of files) {
  const xml = await fs.readFile(path.join(cardsDir, file), 'utf8');
  const bad = (msg) => problems.push(`${file}: ${msg}`);
  wellFormed(xml).forEach(bad);
  if (!/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/.test(xml)) bad('root must be <svg xmlns viewBox>');
  if (/<script|<foreignObject|<iframe|<image\b/i.test(xml)) bad('contains script/foreignObject/iframe/image');
  if (/\son[a-z]+\s*=/i.test(xml)) bad('contains an event handler attribute');
  if (/@import|url\(\s*["']?https?:|(?:href|src)\s*=\s*["']https?:/i.test(xml)) bad('refers to an outside file');
  if (/:hover|:active|:focus/.test(xml)) bad('uses a hover/focus style');
  if (!/@font-face/.test(xml)) bad('font is not embedded');
  if (!/prefers-reduced-motion/.test(xml)) bad('missing reduced-motion rule');
  if (Buffer.byteLength(xml) > 400 * 1024) bad(`large file (${Math.round(Buffer.byteLength(xml) / 1024)} KB)`);
  for (const m of xml.matchAll(/animation:(a_[\w]+) ([\d.]+)s/g)) {
    const s = Number(m[2]);
    if (s < 10 || s > 14) { bad(`loop length ${s}s is outside 10-14 s`); break; }
  }
  if (!/aria-label="[^"]+"/.test(xml)) bad('no aria-label');
}
for (const f of files) {
  const other = f.replace(/-(light|dark)\.svg$/, (_, m) => `-${m === 'light' ? 'dark' : 'light'}.svg`);
  if (!files.includes(other)) problems.push(`${f}: missing its ${other.includes('dark') ? 'dark' : 'light'} twin`);
}
try {
  const readme = await fs.readFile(path.join(ROOT, 'README.md'), 'utf8');
  for (const m of readme.matchAll(/<img\b[^>]*>/g)) {
    if (!/\balt="[^"]+"/.test(m[0])) problems.push(`README: image without alt text: ${m[0].slice(0, 70)}`);
    const src = /src="([^"]+)"/.exec(m[0])?.[1];
    if (src && !files.includes(path.basename(src))) problems.push(`README: ${src} does not exist`);
  }
  for (const m of readme.matchAll(/srcset="([^"]+)"/g)) if (!files.includes(path.basename(m[1]))) problems.push(`README: ${m[1]} does not exist`);
} catch { problems.push('README.md not found'); }

if (problems.length) { console.error(`✗ ${problems.length} problem(s):\n` + problems.map((p) => '  - ' + p).join('\n')); process.exit(1); }
console.log(`✓ ${files.length} SVG cards are valid, GitHub-safe, loop 10-14 s, and README.md is consistent.`);
