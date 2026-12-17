// Daily SEO + GEO (AI search) health check for a live website.
// Runs in GitHub Actions with Node 22. No packages needed.
//
// Settings come from the workflow:
//   SITE_URL   e.g. https://glcsprobate.com   (no trailing slash)
//   GA4_ID     e.g. G-XXXXXXX                 (optional)
//   SITE_NAME  e.g. GLCS Probate              (used in the report title)
//
// What it does:
//   1. Reads the sitemap and checks every page (status, title, description,
//      H1, canonical, noindex, GA4 tag, structured data, image alt text).
//   2. Checks every internal link it finds on those pages for 404s.
//   3. GEO checks: robots.txt lets AI search crawlers in, llms.txt exists,
//      homepage has Organization/LocalBusiness and FAQ structured data.
//   4. Checks HTTPS: certificate expiry and http -> https redirect.
//   5. Keeps ONE GitHub issue up to date. It only adds a comment (which
//      emails you) when a NEW problem appears, and closes the issue when
//      everything is clear. Quiet days send nothing.

import tls from 'node:tls';
import fs from 'node:fs';

const SITE = (process.env.SITE_URL || '').replace(/\/$/, '');
const GA4 = process.env.GA4_ID || '';
const NAME = process.env.SITE_NAME || SITE;
const REPO = process.env.GITHUB_REPOSITORY;
const TOKEN = process.env.GITHUB_TOKEN;
const LABEL = 'seo-audit';
if (!SITE) { console.error('SITE_URL is not set'); process.exit(1); }
const HOST = new URL(SITE).host;

const problems = []; // { level: 'error'|'warn', key, text }
const add = (level, key, text) => problems.push({ level, key, text });
const UA = 'Mozilla/5.0 (compatible; SiteHealthCheck/1.0)';

async function get(url, opts = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { redirect: opts.redirect || 'follow', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
    const body = opts.head ? '' : await res.text();
    return { status: res.status, url: res.url, body, ms: Date.now() - t0, headers: res.headers, redirected: res.redirected };
  } catch (e) {
    return { status: 0, error: e.message, body: '', ms: Date.now() - t0 };
  }
}

async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const norm = u => { try { const x = new URL(u); x.hash = ''; x.search = ''; let p = x.pathname.replace(/\/index\.html$/, '/'); return x.origin + p; } catch { return u; } };
const attr = (tag, name) => { const m = tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i')); return m ? (m[2] ?? m[3]) : null; };
const metaContent = (html, key) => { for (const t of html.match(/<meta\b[^>]*>/gi) || []) { const k = (attr(t, 'name') || attr(t, 'property') || '').toLowerCase(); if (k === key) return attr(t, 'content'); } return null; };
const short = u => u.replace(SITE, '') || '/';

// ---------- 1. Sitemap ----------
const sm = await get(`${SITE}/sitemap.xml`);
let urls = [];
if (sm.status !== 200) add('error', 'sitemap', `Sitemap not reachable (status ${sm.status || sm.error}): ${SITE}/sitemap.xml`);
else urls = [...sm.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1]);
if (sm.status === 200 && !urls.length) add('error', 'sitemap-empty', 'Sitemap has no pages in it');

// ---------- 2. Pages ----------
const links = new Set();
const schemaTypes = {};
let checked = 0, slow = 0;
await pool(urls, 6, async url => {
  const r = await get(url);
  checked++;
  const p = short(url);
  if (r.status !== 200) { add('error', `status:${p}`, `Page not loading (status ${r.status || r.error}): ${p}`); return; }
  if (r.redirected && norm(r.url) !== norm(url)) add('warn', `redirect:${p}`, `Sitemap page redirects elsewhere: ${p} -> ${short(r.url)}`);
  if (r.ms > 4000) { slow++; add('warn', `slow:${p}`, `Slow page (${(r.ms / 1000).toFixed(1)}s): ${p}`); }
  const h = r.body;
  const title = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || '';
  if (!title) add('error', `title:${p}`, `Missing page title: ${p}`);
  else if (title.length > 70) add('warn', `titlelen:${p}`, `Title too long for Google (${title.length} chars): ${p}`);
  const desc = metaContent(h, 'description');
  if (!desc) add('warn', `desc:${p}`, `Missing meta description: ${p}`);
  const robots = (metaContent(h, 'robots') || '') + ' ' + (r.headers.get('x-robots-tag') || '');
  if (/noindex/i.test(robots)) add('error', `noindex:${p}`, `Page is hidden from Google (noindex): ${p}`);
  const h1s = (h.match(/<h1\b/gi) || []).length;
  if (h1s === 0) add('warn', `h1:${p}`, `No H1 heading: ${p}`);
  const canon = (h.match(/<link\b[^>]*rel=["']canonical["'][^>]*>/i) || [])[0];
  if (!canon) add('warn', `canon:${p}`, `No canonical tag: ${p}`);
  else if (norm(attr(canon, 'href') || '') !== norm(url)) add('warn', `canonmis:${p}`, `Canonical points elsewhere (${attr(canon, 'href')}): ${p}`);
  if (GA4 && !h.includes(GA4)) add('error', `ga4:${p}`, `Google Analytics tag (${GA4}) missing: ${p}`);
  for (const m of h.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]);
      const walk = o => { if (Array.isArray(o)) return o.forEach(walk); if (o && typeof o === 'object') { const t = o['@type']; [].concat(t || []).forEach(x => { (schemaTypes[x] ||= new Set()).add(p); }); Object.values(o).forEach(walk); } };
      walk(j);
    } catch { add('error', `jsonld:${p}`, `Broken structured data (JSON-LD will be ignored by Google): ${p}`); }
  }
  const noAlt = (h.match(/<img\b[^>]*>/gi) || []).filter(t => attr(t, 'alt') === null).length;
  if (noAlt) add('warn', `alt:${p}`, `${noAlt} image(s) with no alt text: ${p}`);
  for (const a of h.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)/gi)) {
    try { const u = new URL(a[1], url); if (u.host === HOST && /^https?:$/.test(u.protocol)) links.add(norm(u.href)); } catch {}
  }
});

// ---------- 3. Broken internal links ----------
const sitemapSet = new Set(urls.map(norm));
const toCheck = [...links].filter(u => !sitemapSet.has(u) && !/\.(pdf|jpg|jpeg|png|webp|svg|gif|zip)$/i.test(u)).slice(0, 300);
await pool(toCheck, 6, async u => {
  const r = await get(u);
  if (r.status === 404 || r.status === 410 || r.status === 0) add('error', `link:${short(u)}`, `Broken link on the site (status ${r.status || r.error}): ${short(u)}`);
});

// ---------- 4. GEO: AI search readiness ----------
const rb = await get(`${SITE}/robots.txt`);
if (rb.status !== 200) add('warn', 'robots', 'robots.txt not found');
else {
  const groups = {}; let cur = [];
  let lastWasUA = false;
  for (const line of rb.body.split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').trim().match(/^([\w-]+)\s*:\s*(.*)$/); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (!lastWasUA) cur = []; cur.push(v.toLowerCase()); groups[v.toLowerCase()] ||= []; lastWasUA = true; }
    else { lastWasUA = false; if (k === 'disallow') cur.forEach(a => groups[a].push(v)); }
  }
  const blocked = ua => { const g = groups[ua.toLowerCase()] ?? groups['*'] ?? []; return g.includes('/'); };
  if (blocked('Googlebot')) add('error', 'robots-google', 'robots.txt blocks Google from the whole site');
  for (const bot of ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Bingbot'])
    if (blocked(bot)) add('warn', `robots-${bot}`, `robots.txt blocks the AI search crawler ${bot}, so the site cannot be cited by that AI`);
  if (!/^\s*sitemap\s*:/im.test(rb.body)) add('warn', 'robots-sitemap', 'robots.txt does not list the sitemap');
}
const llms = await get(`${SITE}/llms.txt`);
if (llms.status !== 200) add('warn', 'llms', 'No llms.txt file (helps AI assistants understand the site)');
const has = t => schemaTypes[t]?.size;
if (!has('Organization') && !has('LocalBusiness') && !Object.keys(schemaTypes).some(t => /Business|Service|LegalService|Plumber|HomeAndConstruction/i.test(t)))
  add('warn', 'schema-org', 'No business (Organization/LocalBusiness) structured data found on any page');
if (!has('FAQPage')) add('warn', 'schema-faq', 'No FAQ structured data on any page (AI answers often quote FAQs)');

// ---------- 5. HTTPS ----------
const http = await get(SITE.replace(/^https:/, 'http:') + '/', { redirect: 'manual', head: true });
if (!(http.status >= 300 && http.status < 400 && /^https:/.test(http.headers?.get('location') || ''))) add('warn', 'http-redirect', `http:// does not redirect to https:// (status ${http.status || http.error})`);
const days = await new Promise(res => {
  const s = tls.connect({ host: HOST, port: 443, servername: HOST, timeout: 15000 }, () => { const c = s.getPeerCertificate(); s.end(); res(c?.valid_to ? Math.floor((new Date(c.valid_to) - Date.now()) / 864e5) : null); });
  s.on('error', () => res(null)); s.on('timeout', () => { s.destroy(); res(null); });
});
if (days === null) add('error', 'cert', 'Could not read the HTTPS certificate');
else if (days < 14) add('error', 'cert', `HTTPS certificate expires in ${days} days`);

// ---------- Report ----------
const errors = problems.filter(p => p.level === 'error');
const warns = problems.filter(p => p.level === 'warn');
const date = new Date().toISOString().slice(0, 10);
const list = (arr, n = 40) => arr.slice(0, n).map(p => `- ${p.text}`).join('\n') + (arr.length > n ? `\n- ...and ${arr.length - n} more` : '');
const keys = errors.map(p => p.key).sort();
let report = `## ${NAME}: daily SEO & AI search check (${date})

**${errors.length ? `🔴 ${errors.length} thing(s) need fixing` : '🟢 Nothing broken'}** · ${warns.length} suggestion(s) · ${checked} pages checked · ${toCheck.length} extra links checked${days !== null ? ` · HTTPS certificate OK for ${days} days` : ''}
`;
if (errors.length) report += `\n### 🔴 Needs fixing\n${list(errors)}\n`;
if (warns.length) report += `\n<details><summary>🟡 Suggestions (${warns.length}), not urgent</summary>\n\n${list(warns, 80)}\n</details>\n`;
report += `\nStructured data found: ${Object.keys(schemaTypes).sort().join(', ') || 'none'}\n\n<!-- error-keys: ${JSON.stringify(keys)} -->\n`;
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);

// ---------- One rolling GitHub issue ----------
if (REPO && TOKEN) {
  const api = (path, method = 'GET', body) => fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method, headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' }, body: body && JSON.stringify(body)
  }).then(async r => { if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`); return r.json(); });
  const open = (await api(`/issues?state=open&labels=${LABEL}&per_page=5`))[0];
  const title = `SEO & AI search check: ${errors.length ? `${errors.length} to fix` : 'all clear'}`;
  if (!errors.length) {
    if (open) { await api(`/issues/${open.number}`, 'PATCH', { body: report, title }); await api(`/issues/${open.number}/comments`, 'POST', { body: `🟢 All clear on ${date}. Closing.` }); await api(`/issues/${open.number}`, 'PATCH', { state: 'closed' }); }
  } else if (!open) {
    try { await api('/labels', 'POST', { name: LABEL, color: 'd93f0b' }); } catch {}
    await api('/issues', 'POST', { title, body: report, labels: [LABEL] });
  } else {
    const prev = JSON.parse((open.body.match(/<!-- error-keys: (.*?) -->/) || [])[1] || '[]');
    const fresh = errors.filter(p => !prev.includes(p.key));
    await api(`/issues/${open.number}`, 'PATCH', { body: report, title });
    if (fresh.length) await api(`/issues/${open.number}/comments`, 'POST', { body: `🔴 New on ${date}:\n${list(fresh)}` });
  }
}
