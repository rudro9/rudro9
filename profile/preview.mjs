// Local preview: shows README.md with the cards in GitHub's light and dark themes at README width.
//   node profile/preview.mjs            serve on http://localhost:4173
//   node profile/preview.mjs --out f    write one standalone HTML file (cards inlined)
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

export async function buildPreview({ inline = false } = {}) {
  const readme = await fs.readFile(path.join(ROOT, 'README.md'), 'utf8');
  const body = /<div align="center">([\s\S]*)<\/div>/.exec(readme)[1];
  const pick = async (html, mode) => {
    const re = /<picture><source media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"><img src="([^"]+)"([^>]*)><\/picture>/g;
    let out = '', last = 0, m;
    while ((m = re.exec(html))) {
      let src = mode === 'dark' ? m[1] : m[2];
      if (inline) src = 'data:image/svg+xml;base64,' + (await fs.readFile(path.join(ROOT, src))).toString('base64');
      else src = '/' + src;
      out += html.slice(last, m.index) + `<img src="${src}"${m[3]}>`;
      last = m.index + m[0].length;
    }
    return out + html.slice(last);
  };
  const [light, dark] = [await pick(body, 'light'), await pick(body, 'dark')];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Profile README preview</title>
<style>
:root{--w:830px}
body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;background:#eef0f3;color:#1f2328}
header{position:sticky;top:0;z-index:5;display:flex;gap:16px;align-items:center;flex-wrap:wrap;padding:10px 20px;background:#fff;border-bottom:1px solid #d0d7de}
header b{font-size:15px}header label{display:flex;gap:6px;align-items:center}
button,select{font:inherit;padding:3px 8px;border:1px solid #d0d7de;border-radius:6px;background:#f6f8fa;cursor:pointer}
main{display:flex;flex-wrap:wrap;gap:24px;justify-content:center;padding:24px}
.pane{flex:0 0 auto}.pane h2{margin:0 0 8px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#59636e}
.box{box-sizing:content-box;width:var(--w);padding:32px;border:1px solid;border-radius:6px}
.box.light{background:#fff;border-color:#d0d7de}.box.dark{background:#0d1117;border-color:#30363d}
.box img{vertical-align:middle}.box a{display:inline}.box [align=center],.box .md{text-align:center}
body.only-light .pane.dark,body.only-dark .pane.light{display:none}
</style></head><body>
<header><b>README preview</b>
<label>Width <select id="w"><option value="830px" selected>830 px (GitHub desktop)</option><option value="640px">640 px</option><option value="340px">340 px (phone)</option></select></label>
<span><button data-m="both">Both</button> <button data-m="light">Light</button> <button data-m="dark">Dark</button></span>
<button id="re">Restart animations</button>
<span style="color:#59636e">Cards loop every 10 to 14 s.</span></header>
<main>
<section class="pane light"><h2>Light</h2><div class="box light md">${light}</div></section>
<section class="pane dark"><h2>Dark</h2><div class="box dark md">${dark}</div></section>
</main>
<script>
const $=s=>document.querySelector(s);
$('#w').onchange=e=>document.documentElement.style.setProperty('--w',e.target.value);
document.querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>{document.body.className=b.dataset.m==='both'?'':'only-'+b.dataset.m});
$('#re').onclick=()=>document.querySelectorAll('img').forEach(i=>{const s=i.src;i.src='';i.src=s});
</script></body></html>`;
}

const arg = process.argv.indexOf('--out');
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (arg > 0) {
    await fs.writeFile(process.argv[arg + 1], await buildPreview({ inline: true }));
    console.log('Wrote', process.argv[arg + 1]);
  } else {
    const port = Number(process.env.PORT) || 4173;
    http.createServer(async (req, res) => {
      try {
        const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(await buildPreview()); }
        const file = path.join(ROOT, url);
        if (!file.startsWith(path.join(ROOT, 'profile', 'cards'))) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
        res.end(await fs.readFile(file));
      } catch { res.writeHead(404); res.end('not found'); }
    }).listen(port, () => console.log(`Preview: http://localhost:${port}/`));
  }
}
