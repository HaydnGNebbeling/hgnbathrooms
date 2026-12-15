#!/usr/bin/env node
/*
  Writes ONE new advice article for HGN Bathrooms with Claude.
  - Picks the first topic below that doesn't have a page in blog/ yet (never overwrites an article).
  - Builds blog/<slug>.html using the layout of an existing article.
  - Adds a card to blog.html and an entry to sitemap.xml.
  Run by the monthly GitHub Action, which then opens a PULL REQUEST so a person
  reads the article before it goes live. Needs ANTHROPIC_API_KEY.
*/
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');

const ROOT = path.resolve(__dirname, '..', '..');
const BLOG = path.join(ROOT, 'blog');
const SITE = 'https://hgnbathrooms.co.uk';
const TEMPLATE = path.join(BLOG, 'bathroom-lighting-guide.html'); // nav, contact form and footer are copied from here

// Add new topics to the end. A topic is skipped once blog/<slug>.html exists.
const TOPICS = [
  { slug: 'walk-in-shower-ideas', title: 'Walk-In Shower Ideas for UK Bathrooms', keyword: 'walk-in shower ideas UK', category: 'Design Ideas' },
  { slug: 'bathroom-extractor-fan-guide', title: 'Bathroom Extractor Fans: Stopping Damp and Mould for Good', keyword: 'bathroom extractor fan condensation mould', category: 'Advice' },
  { slug: 'how-long-does-a-bathroom-renovation-take', title: 'How Long Does a Bathroom Renovation Take?', keyword: 'how long does a bathroom renovation take UK', category: 'Planning Guide' },
  { slug: 'accessible-bathroom-design', title: 'Accessible Bathroom Design: Safer Bathrooms That Still Look Good', keyword: 'accessible bathroom design UK', category: 'Design Guide' },
  { slug: 'shower-tray-guide', title: 'Choosing a Shower Tray: Materials, Sizes and Low-Profile Options', keyword: 'how to choose a shower tray', category: 'Buying Guide' },
  { slug: 'wall-hung-vs-close-coupled-toilets', title: 'Wall-Hung, Back-to-Wall or Close-Coupled: Which Toilet Is Right for You?', keyword: 'wall hung vs close coupled toilet', category: 'Buying Guide' },
  { slug: 'bathroom-wall-panels-vs-tiles', title: 'Bathroom Wall Panels vs Tiles: An Honest Comparison', keyword: 'bathroom wall panels vs tiles', category: 'Advice' },
  { slug: 'family-bathroom-ideas', title: 'Family Bathroom Ideas That Cope With Busy Mornings', keyword: 'family bathroom ideas UK', category: 'Design Ideas' },
  { slug: 'heated-towel-rail-guide', title: 'Heated Towel Rails: Electric, Dual Fuel or Central Heating?', keyword: 'heated towel rail guide UK', category: 'Heating Guide' },
  { slug: 'thermostatic-shower-guide', title: 'Thermostatic Showers Explained: Mixers, Valves and Water Pressure', keyword: 'thermostatic shower explained', category: 'Buying Guide' },
  { slug: 'loft-bathroom-ideas', title: 'Loft Bathroom Ideas: Making the Most of Sloping Ceilings', keyword: 'loft bathroom ideas UK', category: 'Design Ideas' },
  { slug: 'grout-and-sealant-care', title: 'Keeping Grout and Sealant Looking New: A Simple Care Guide', keyword: 'how to keep bathroom grout clean', category: 'Advice' }
];

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ld = obj => JSON.stringify(obj).replace(/</g, '\\u003c');

const topic = TOPICS.find(t => !fs.existsSync(path.join(BLOG, `${t.slug}.html`)));
if (!topic) { console.log('All topics have been written. Add more to TOPICS in .github/scripts/write-blog-post.js.'); process.exit(0); }

const SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string', description: 'Meta description, 140-160 characters, includes the search phrase naturally.' },
    subtitle: { type: 'string', description: 'One sentence shown under the title, ending with "by Haydn, HGN Bathrooms."' },
    excerpt: { type: 'string', description: 'One or two sentences (under 160 characters) for the article card on the blog page.' },
    html: { type: 'string', description: 'Article body HTML only. Allowed tags: h2, h3, p, ul, ol, li, strong, em. No h1, no links, no images, no inline styles.' },
    faqs: {
      type: 'array',
      description: 'Two or three questions homeowners actually search for on this topic, with short plain answers (40-80 words each).',
      items: {
        type: 'object',
        properties: { question: { type: 'string' }, answer: { type: 'string' } },
        required: ['question', 'answer'],
        additionalProperties: false
      }
    }
  },
  required: ['description', 'subtitle', 'excerpt', 'html', 'faqs'],
  additionalProperties: false
};

const PROMPT = `Write a helpful advice article for the website of HGN Bathrooms, a small bathroom renovation firm run by Haydn, based in Lingfield, Surrey and covering Surrey, Kent and Sussex.

Title (already set, do not repeat it as a heading): ${topic.title}
Main search phrase to cover naturally: ${topic.keyword}

What the firm does: full bathroom renovations, wet rooms and walk-in showers, en-suites and cloakrooms, tiling and wall panels, utility rooms and bathroom plumbing.

Rules:
- 900 to 1200 words. British English. Warm, plain and practical, written for a homeowner, not a tradesperson.
- Structure: a short intro paragraph, 4 to 6 sections with h2 headings, at least one bulleted list of practical tips, and a short closing paragraph that mentions a free, no-obligation quote and the phone number 01293 804 790.
- Give genuinely useful, accurate advice. Where something is safety-critical or regulated (electrics in bathroom zones, building regulations, structural work, gas), say so plainly and advise using a qualified professional.
- Do not invent facts about the firm: no reviews, customer stories, statistics, years in business, accreditations, guarantees or response times.
- Do not quote specific prices; say costs depend on the room and that a site visit gives an accurate price.
- Mention Surrey, Kent or Sussex once or twice where it fits naturally.
- No em dashes. No filler phrases such as "look no further" or "in today's world".`;

function cleanHtml(h) {
  // keep only simple article tags, drop everything else and any attributes
  return h.replace(/<\/?([a-z0-9]+)[^>]*>/gi, (m, tag) => /^(h2|h3|p|ul|ol|li|strong|em)$/i.test(tag) ? m.replace(/\s+[a-z-]+="[^"]*"/gi, '') : '')
    .replace(/\s*[—–]\s*/g, ', ').trim();
}
const plain = s => String(s).replace(/\s*[—–]\s*/g, ', ').trim();

function existingCards(blogHtml) {
  const cards = [];
  const re = /<a href="blog\/([^"]+)\.html" class="blog-card[^"]*">[\s\S]*?<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g;
  let m; while ((m = re.exec(blogHtml))) cards.push({ slug: m[1], title: m[2].trim(), excerpt: m[3].trim() });
  return cards;
}

function buildPage(post, related) {
  const tpl = fs.readFileSync(TEMPLATE, 'utf8');
  const nav = tpl.slice(tpl.indexOf('<nav id="nav">'), tpl.indexOf('</nav>') + 6);
  let tail = tpl.slice(tpl.indexOf('<section id="contact">'));
  tail = tail.replace(/(<input type="hidden" name="subject" value=")[^"]*(")/, `$1New Enquiry, ${esc(post.title)}$2`);
  if (!nav.startsWith('<nav') || !tail.startsWith('<section id="contact">')) throw new Error('Template article layout has changed; update write-blog-post.js.');

  const url = `${SITE}/blog/${post.slug}.html`;
  const image = `${SITE}/images/luxury-bathroom.jpg`;
  const shortName = post.title.split(':')[0];
  const words = post.html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(3, Math.round(words / 200));
  const blogPosting = { '@context': 'https://schema.org', '@type': 'BlogPosting', headline: post.title, description: post.description, author: { '@type': 'Person', name: 'Haydn' }, publisher: { '@type': 'Organization', name: 'HGN Bathrooms', url: SITE, logo: { '@type': 'ImageObject', url: `${SITE}/images/hgn-logo.jpg` } }, datePublished: post.date, dateModified: post.date, mainEntityOfPage: { '@type': 'WebPage', '@id': url }, image };
  const faqPage = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: post.faqs.map(f => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })) };
  const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [ { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` }, { '@type': 'ListItem', position: 2, name: 'Blog', item: `${SITE}/blog.html` }, { '@type': 'ListItem', position: 3, name: shortName } ] };
  const faqHtml = post.faqs.map(f => `  <h3>${esc(f.question)}</h3>\n  <p>${esc(f.answer)}</p>`).join('\n');
  const relatedHtml = related.map(r => `    <a href="${r.slug}.html" class="related-card"><div class="related-card-date">Keep reading</div><h3>${r.title}</h3><p>${r.excerpt}</p><span class="read-more">Read Article <span>&rarr;</span></span></a>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(post.title)} | HGN Bathrooms</title>
  <meta name="description" content="${esc(post.description)}">
  <meta property="og:title" content="${esc(post.title)} | HGN Bathrooms">
  <meta property="og:description" content="${esc(post.description)}">
  <meta property="og:type" content="article">
  <meta property="og:image" content="${image}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="${url}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800;900&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet">
  <script type="application/ld+json">${ld(blogPosting)}</script>
  <script type="application/ld+json">${ld(faqPage)}</script>
  <script type="application/ld+json">${ld(crumbs)}</script>
  <link rel="stylesheet" href="../styles.css">
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-BWXRPFK6GN"></script>
  <script>window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config', 'G-BWXRPFK6GN');</script>
</head>
<body>

${nav}

<section class="article-hero">
  <div class="article-hero-bg"></div><div class="article-hero-overlay"></div>
  <div class="article-hero-content">
    <div class="article-meta"><span>${esc(post.category)}</span><span class="divider"></span><span>${post.monthYear}</span><span class="divider"></span><span>${minutes} min read</span></div>
    <h1>${esc(post.title)}</h1>
    <p>${esc(post.subtitle)}</p>
  </div>
</section>
<div class="breadcrumb"><a href="../index.html">Home</a> &rsaquo; <a href="../blog.html">Blog</a> &rsaquo; ${esc(shortName)}</div>

<article class="article-wrapper">

${post.html}

  <h2>Frequently Asked Questions</h2>
${faqHtml}

  <div class="cta-box">
    <h3>Planning a Bathroom in Surrey, Kent or Sussex?</h3>
    <p>Haydn and the team at HGN Bathrooms are happy to talk through your ideas and give you a free, no-obligation quote.</p>
    <div class="btn-row">
      <a href="#contact" class="btn-primary">Get a Free Quote</a>
      <a href="../index.html#portfolio" class="btn-outline">View Our Work</a>
    </div>
  </div>

</article>

<section class="related-section">
  <div class="section-header"><div class="section-tag">Related Articles</div><h2>Keep Reading</h2></div>
  <div class="related-grid">
${relatedHtml}
  </div>
</section>

${tail}`;
}

(async () => {
  const client = new Anthropic();
  const response = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // if the model declines, Anthropic retries on a suitable fallback model
    output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: PROMPT }]
  });

  if (response.stop_reason === 'refusal') throw new Error('The model declined to write this article: ' + JSON.stringify(response.stop_details));
  if (response.stop_reason === 'max_tokens') throw new Error('The article was cut off before it finished. Try running again.');
  const out = JSON.parse(response.content.filter(b => b.type === 'text').map(b => b.text).join(''));

  const html = cleanHtml(out.html);
  const words = html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  if (words < 600) throw new Error(`Article too short (${words} words). Not saved.`);

  const now = new Date();
  const post = {
    ...topic,
    description: plain(out.description),
    subtitle: plain(out.subtitle),
    excerpt: plain(out.excerpt),
    faqs: out.faqs.slice(0, 3).map(f => ({ question: plain(f.question), answer: plain(f.answer) })),
    html: html.split('\n').map(l => '  ' + l).join('\n'),
    date: now.toISOString().slice(0, 10),
    monthYear: now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Europe/London' })
  };

  // 1. the article page
  const blogIndexPath = path.join(ROOT, 'blog.html');
  let blogIndex = fs.readFileSync(blogIndexPath, 'utf8');
  const related = existingCards(blogIndex).slice(-2);
  fs.writeFileSync(path.join(BLOG, `${post.slug}.html`), buildPage(post, related));

  // 2. a card on the blog page, after the last existing card
  const card = `

      <a href="blog/${post.slug}.html" class="blog-card reveal">
        <img src="images/luxury-bathroom.jpg" alt="${esc(post.title)}" class="blog-card-image" loading="lazy">
        <div class="blog-card-body">
          <div class="blog-card-date">${post.monthYear} &nbsp;&bull;&nbsp; ${esc(post.category)}</div>
          <h3>${esc(post.title)}</h3>
          <p>${esc(post.excerpt)}</p>
          <span class="read-more">Read Article <span class="arrow">&rarr;</span></span>
        </div>
      </a>`;
  const lastCard = blogIndex.lastIndexOf('class="blog-card');
  const insertAt = lastCard === -1 ? -1 : blogIndex.indexOf('</a>', lastCard);
  if (insertAt === -1) throw new Error('Could not find the article cards in blog.html.');
  blogIndex = blogIndex.slice(0, insertAt + 4) + card + blogIndex.slice(insertAt + 4);
  fs.writeFileSync(blogIndexPath, blogIndex);

  // 3. the sitemap
  const sitemapPath = path.join(ROOT, 'sitemap.xml');
  let sitemap = fs.readFileSync(sitemapPath, 'utf8');
  const url = `${SITE}/blog/${post.slug}.html`;
  if (!sitemap.includes(url)) {
    sitemap = sitemap.replace('</urlset>', `  <url>\n    <loc>${url}</loc>\n    <lastmod>${post.date}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>\n</urlset>`);
    fs.writeFileSync(sitemapPath, sitemap);
  }

  fs.writeFileSync(path.join(os.tmpdir(), 'hgn-last-post.txt'), `${post.title}\n${words} words\n`);
  console.log(`Wrote blog/${post.slug}.html (${words} words, served by ${response.model}).`);
})().catch(e => { console.error(e.message || e); process.exit(1); });
