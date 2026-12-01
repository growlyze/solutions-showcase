function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Escaping that is also safe inside attribute values (the DOM-based escapeHtml leaves quotes).
function escAttr(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Text colours an editor can give to a whole block or to selected words. Named rather than free
// hex values so each one has a readable shade in both the light and the dark theme (style.css).
// 'ink' is the strongest text colour: near-black on the cream page, white on the dark one.
const TEXT_COLORS = ['orange', 'red', 'green', 'blue', 'purple', 'yellow', 'gray', 'pink', 'teal', 'indigo', 'brown', 'ink'];
const TABLE_STYLES = ['default', 'bordered', 'minimal', 'header'];
// Text size of a block: small, normal (no setting), large, extra large.
const TEXT_SIZES = ['sm', 'lg', 'xl'];
// How heavy a table's header row and first column are; semibold (no setting) is the default.
const TABLE_WEIGHTS = ['regular', 'bold'];
const CELL_ALIGNS = ['left', 'center', 'right'];
const COLOR_SPAN = new RegExp(`\\{color:(${TEXT_COLORS.join('|')})\\}((?:(?!\\{color:)[\\s\\S])*?)\\{\\/color\\}`, 'g');

// Inline formatting inside body text, written the markdown way: **bold**, *italic*,
// ~~strikethrough~~, `code` and [links](https://…), plus {color:red}coloured words{/color}.
// A backslash keeps the next character as it is (\* shows a plain asterisk). Everything else
// is escaped, so text can never add HTML.
function emphasisHtml(s) {
  let out = s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?![\w*])/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>');
  // Innermost first, so a colour inside another colour pairs with its own closing mark.
  for (let prev = ''; prev !== out;) {
    prev = out;
    out = out.replace(COLOR_SPAN, '<span class="tc tc-$1" data-color="$1">$2</span>');
  }
  return out;
}

function inlineHtml(text) {
  const held = [];
  const hold = (html) => `\u0000${held.push(html) - 1}\u0000`;
  let s = String(text == null ? '' : text)
    .replace(/\\([\\*`~[\]()_])/g, (m, ch) => hold(escAttr(ch)))
    .replace(/`([^`\n]+)`/g, (m, code) => hold(`<code>${escAttr(code)}</code>`))
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      if (!/^(https?:\/\/|mailto:|\/|#)/i.test(url)) return m;
      const external = /^https?:/i.test(url) ? ' target="_blank" rel="noopener noreferrer"' : '';
      return hold(`<a href="${escAttr(url)}"${external}>${emphasisHtml(escAttr(label))}</a>`);
    });
  s = emphasisHtml(escAttr(s));
  while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => held[i]);
  return s;
}

function casesForTag(slug) {
  return CASE_STUDIES.filter((c) => c.tags.includes(slug));
}

// A logo ref is { file: 'logos/x.png', fill?: true } (official asset shipped locally) or
// { logo: 'slug' } (simpleicons.org brand slug, used where no reusable official file exists).
// `fill: true` means the image already has its own solid background baked in, so it's drawn
// edge-to-edge with no extra badge behind it; otherwise it sits inset on a white backing tile.
function logoBadgeHtml(ref) {
  const src = ref.file ? escapeHtml(ref.file) : `https://cdn.simpleicons.org/${escapeHtml(ref.logo)}`;
  const alt = escapeHtml(ref.file || ref.logo);
  if (ref.fill) {
    return `<img class="brand-logo brand-logo-fill" src="${src}" alt="${alt}" loading="lazy" />`;
  }
  return `<span class="logo-badge"><img class="brand-logo" src="${src}" alt="${alt}" loading="lazy" /></span>`;
}

// Small inline icon used in tag pills, since multiple logos share one compact box there.
function iconHtml(cat) {
  if (cat.logos && cat.logos.length) {
    const badges = cat.logos.map((ref) => logoBadgeHtml(ref)).join('');
    return `<span class="logo-row" data-fallback-emoji="${cat.icon}">${badges}</span>`;
  }
  if (cat.logoFile) {
    return `<span data-fallback-emoji="${cat.icon}">${logoBadgeHtml({ file: cat.logoFile, fill: cat.fill })}</span>`;
  }
  if (cat.logo) {
    return `<span data-fallback-emoji="${cat.icon}">${logoBadgeHtml({ logo: cat.logo })}</span>`;
  }
  return `<span class="emoji-icon">${cat.icon}</span>`;
}

// One full-size tile for a single logo ref (or the category emoji as fallback).
// `tint` only shows through on the emoji fallback, while a logo image covers the tile either way.
function iconTileHtml(ref, fallbackEmoji, tint) {
  const tintClass = tint ? ` tint-${tint}` : '';
  if (!ref) return `<div class="card-icon${tintClass}"><span class="emoji-icon">${fallbackEmoji}</span></div>`;
  return `<div class="card-icon${tintClass}" data-fallback-emoji="${fallbackEmoji}">${logoBadgeHtml(ref)}</div>`;
}

// Icon area for the big card/category-header context: a category with multiple logos
// (e.g. Make & Zapier) gets one separate tile per logo, side by side, instead of
// squeezing both brand marks into a single box.
function cardIconAreaHtml(cat) {
  if (cat.logos && cat.logos.length) {
    return `<div class="card-icon-group">${cat.logos.map((ref) => iconTileHtml(ref, cat.icon, cat.tint)).join('')}</div>`;
  }
  if (cat.logoFile) {
    return iconTileHtml({ file: cat.logoFile, fill: cat.fill }, cat.icon, cat.tint);
  }
  if (cat.logo) {
    return iconTileHtml({ logo: cat.logo }, cat.icon, cat.tint);
  }
  return iconTileHtml(null, cat.icon, cat.tint);
}

// If a brand logo image fails to load (offline, CDN hiccup, unknown slug),
// swap it for the category's emoji so the UI never shows a broken image.
function attachLogoFallbacks(root) {
  root.querySelectorAll('img.brand-logo').forEach((img) => {
    img.addEventListener('error', () => {
      const wrapper = img.closest('[data-fallback-emoji]') || img.parentElement;
      const emoji = wrapper ? wrapper.getAttribute('data-fallback-emoji') : null;
      if (img.classList.contains('brand-logo-fill')) {
        img.remove();
      } else {
        img.closest('.logo-badge')?.remove();
      }
      if (emoji && wrapper && !wrapper.querySelector('.emoji-icon')) {
        wrapper.insertAdjacentHTML('beforeend', `<span class="emoji-icon">${emoji}</span>`);
      }
    }, { once: true });
  });
}

// A lone card becomes a full-width row and two cards split the row, so a
// section never shows empty space around a single small card.
function gridClass(count) {
  if (count === 1) return 'grid grid--solo';
  if (count === 2) return 'grid grid--duo';
  return 'grid';
}

function categoryCardHtml(cat, solo) {
  return `
    <a class="card${solo ? ' card--row' : ''}" href="#/tag/${cat.slug}">
      ${cardIconAreaHtml(cat)}
      <h3>${escapeHtml(cat.name)}</h3>
      <p>${escapeHtml(cat.description)}</p>
      <span class="card-cta">View projects <span aria-hidden="true">&rarr;</span></span>
    </a>
  `;
}

// One case study as a card: used on category pages and in search results.
function caseCardHtml(cs, solo) {
  const tags = cs.tags
    .map((t) => CATEGORIES.find((c) => c.slug === t))
    .filter(Boolean)
    .map((c) => `<span class="tag-pill">${iconHtml(c)} ${escapeHtml(c.name)}</span>`)
    .join('');
  const hasContent = Array.isArray(cs.content) && (cs.content.length || cs.isNew);
  const href = hasContent ? `#/case/${cs.id}` : cs.url;
  const linkAttrs = hasContent ? '' : ' target="_blank" rel="noopener noreferrer"';
  const ctaLabel = hasContent ? 'Read case study' : 'Open case study';
  const ctaIcon = hasContent ? '&rarr;' : '&nearr;';
  const cover = cs.cover ? `<div class="card-cover"><img src="${escAttr(cs.cover)}" alt="" loading="lazy" /></div>` : '';
  const icon = cs.icon ? `<span class="card-case-icon" aria-hidden="true">${escapeHtml(cs.icon)}</span> ` : '';
  return `
          <a class="card${solo ? ' card--row card--row-case' : ''}${cs.cover ? ' card--cover' : ''}" href="${escapeHtml(href)}"${linkAttrs}>
            ${cover}<h3>${icon}${escapeHtml(cs.title)}</h3>
            <p>${escapeHtml(cs.description)}</p>
            <div class="tag-row">${tags}</div>
            <span class="card-cta">${ctaLabel} <span aria-hidden="true">${ctaIcon}</span></span>
          </a>
        `;
}

// ---------- search ----------
// "All" looks through the title, description, tools, categories and the full text of every case
// study; "Names only" looks at titles. Every word typed must be found. Title matches come first.
const SEARCH_SCOPES = { all: 'All', name: 'Names only' };

function plainText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(plainText).join(' ');
  if (typeof v === 'object') return Object.keys(v).filter((k) => k !== 'type' && k !== 'file').map((k) => plainText(v[k])).join(' ');
  return String(v);
}

const foldText = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\{\/?color(:[a-z]+)?\}/g, ' ').replace(/[*_`~[\]()#>|]/g, ' ').replace(/\s+/g, ' ');

// Fuzzy matching: a typed word matches when it appears as typed, or when a word in the text is
// within one typo (two for longer words), or starts with it allowing the same typos, so
// "squre", "hubspt" or "dashbord" still find Square, HubSpot and dashboards.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (before && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1); // swapped letters
      best = Math.min(best, row[j]);
    }
    if (best > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length];
}

// Every word in every case study, so close matches for a typed word are found once per search.
let searchVocab = null;
const variantCache = new Map();
function closeWords(word) {
  if (variantCache.has(word)) return variantCache.get(word);
  const max = word.length >= 8 ? 2 : 1;
  const found = new Map(); // close word -> number of typos
  for (const t of searchVocab) {
    if (t.length + max < word.length) continue;
    let d = editDistance(word, t, max);
    if (d > max && t.length > word.length) d = editDistance(word, t.slice(0, word.length), max);
    if (d <= max) found.set(t, d);
  }
  variantCache.set(word, found);
  return found;
}

// 1 = found as typed, 0.7 = one typo away, 0.4 = two typos away, 0 = not found.
function wordMatch(word, field) {
  if (field.text.includes(word)) return 1;
  if (word.length < 4) return 0;
  let best = 0;
  for (const [t, d] of closeWords(word)) if (field.words.has(t)) best = Math.max(best, d === 1 ? 0.7 : 0.4);
  return best;
}

// The searchable text of each case study, kept until it is edited.
const searchCache = new WeakMap();
function searchFields(cs) {
  const hit = searchCache.get(cs);
  if (hit && hit.title === cs.title && hit.description === cs.description && hit.content === cs.content && hit.tags === cs.tags.join()) return hit.fields;
  searchVocab = null; // something changed: the word list is rebuilt
  const field = (s) => { const text = foldText(s); return { text, words: new Set(text.split(/[^a-z0-9]+/).filter((w) => w.length > 2)) }; };
  const cats = cs.tags.map((t) => (CATEGORIES.find((c) => c.slug === t) || {}).name || '').join(' ');
  const fields = {
    title: field(cs.title),
    meta: field(`${(cs.tools || []).join(' ')} ${cats}`),
    desc: field(cs.description),
    body: field(plainText(cs.content)),
  };
  searchCache.set(cs, { title: cs.title, description: cs.description, content: cs.content, tags: cs.tags.join(), fields });
  return fields;
}

function searchCases(query, scope) {
  const words = [...new Set(foldText(query).split(/[^a-z0-9]+/).filter(Boolean))];
  if (!words.length) return [];
  const weights = scope === 'name' ? { title: 4 } : { title: 4, meta: 3, desc: 2, body: 1 };
  const all = CASE_STUDIES.map(searchFields);
  if (!searchVocab) {
    searchVocab = new Set();
    all.forEach((f) => Object.values(f).forEach((x) => x.words.forEach((w) => searchVocab.add(w))));
    variantCache.clear();
  }
  const results = [];
  CASE_STUDIES.forEach((cs, order) => {
    const f = searchFields(cs);
    let score = 0;
    for (const w of words) {
      let best = 0;
      for (const key of Object.keys(weights)) {
        const m = wordMatch(w, f[key]);
        if (m) best = Math.max(best, m * weights[key]);
        if (best === weights.title) break;
      }
      if (!best) return;
      score += best;
    }
    if (f.title.text.includes(foldText(query).trim())) score += 2;
    results.push({ cs, score, order });
  });
  return results.sort((a, b) => b.score - a.score || a.order - b.order).map((r) => r.cs);
}

function searchBarHtml(query, scope) {
  return `
    <form class="site-search" role="search" data-search>
      <label class="site-search-box">
        <span class="site-search-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></span>
        <input type="search" name="q" value="${escAttr(query)}" placeholder="Search case studies by name, tool or keyword" aria-label="Search case studies" autocomplete="off" />
      </label>
      <div class="site-search-scope" role="radiogroup" aria-label="Search in">
        ${Object.keys(SEARCH_SCOPES).map((k) => `<button type="button" role="radio" class="site-search-chip${k === scope ? ' is-on' : ''}" data-scope="${k}" aria-checked="${k === scope}">${SEARCH_SCOPES[k]}</button>`).join('')}
      </div>
    </form>
  `;
}

function homeSectionsHtml() {
  return GROUPS.map((group) => {
    const cats = CATEGORIES.filter((c) => c.group === group.key);
    if (!cats.length) return '';
    return `
      <section class="category-section">
        <h2 class="section-title">${escapeHtml(group.title)}</h2>
        <div class="${gridClass(cats.length)}">${cats.map((c) => categoryCardHtml(c, cats.length === 1)).join('')}</div>
      </section>
    `;
  }).join('');
}

function searchResultsHtml(query, scope) {
  const found = searchCases(query, scope);
  const count = `<p class="search-count" role="status">${found.length} case stud${found.length === 1 ? 'y' : 'ies'} found for “${escapeHtml(query.trim())}”</p>`;
  if (!found.length) return `${count}<div class="empty-state">Nothing matched. Try another word${scope === 'name' ? ', or search All instead of Names only' : ''}.</div>`;
  return `${count}<div class="${gridClass(found.length)}">${found.map((cs) => caseCardHtml(cs, found.length === 1)).join('')}</div>`;
}

// The search lives in the address (#/search?q=…&in=name), so Back from a case study returns to it.
function searchHash(query, scope) {
  if (!query.trim()) return '#/';
  return `#/search?q=${encodeURIComponent(query)}${scope === 'name' ? '&in=name' : ''}`;
}

function renderHome(query = '', scope = 'all') {
  const app = document.getElementById('app');
  app.innerHTML = `${searchBarHtml(query, scope)}<div class="home-body">${query.trim() ? searchResultsHtml(query, scope) : homeSectionsHtml()}</div>`;
  attachLogoFallbacks(app);
  // (On the server, which draws the same HTML, there is nothing to wire up.)
  const form = app.querySelector ? app.querySelector('[data-search]') : null;
  if (!form) return;
  const input = form.querySelector('input');
  const body = app.querySelector('.home-body');
  let current = scope;
  let timer = null;
  const update = () => {
    const q = input.value;
    window.history.replaceState(null, '', searchHash(q, current));
    body.innerHTML = q.trim() ? searchResultsHtml(q, current) : homeSectionsHtml();
    attachLogoFallbacks(body);
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 120); });
  form.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); update(); });
  form.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-scope]');
    if (!chip) return;
    current = chip.dataset.scope;
    form.querySelectorAll('[data-scope]').forEach((b) => {
      b.classList.toggle('is-on', b === chip);
      b.setAttribute('aria-checked', String(b === chip));
    });
    update();
    input.focus();
  });
}

function renderCategory(slug) {
  const app = document.getElementById('app');
  const category = CATEGORIES.find((c) => c.slug === slug);

  if (!category) {
    app.innerHTML = `
      <a class="back-link" href="#/">&larr; Back to all categories</a>
      <div class="empty-state">Category not found.</div>
    `;
    return;
  }

  const cases = casesForTag(slug);
  const cardsHtml = cases.length
    ? cases.map((cs) => caseCardHtml(cs, cases.length === 1)).join('')
    : `<div class="empty-state">No case studies tagged here yet. More coming soon.</div>`;

  app.innerHTML = `
    <a class="back-link" href="#/">&larr; Back to all categories</a>
    <div class="category-header">
      ${cardIconAreaHtml(category)}
      <div>
        <h1>${escapeHtml(category.name)}</h1>
        <p>${escapeHtml(category.description)}</p>
      </div>
    </div>
    <div class="${gridClass(cases.length)}">${cardsHtml}</div>
  `;
  attachLogoFallbacks(app);
  // editor.js (browser only) adds the admin's "Add a case study" card here.
  if (window.onCategoryRendered) window.onCategoryRendered(category);
}

// List items written as "Term: explanation" are bolded up to the colon so a
// long list can be scanned by its terms instead of read line by line.
function splitLeadIn(text) {
  const m = String(text).match(/^([^:]{2,60}):\s+(\S[\s\S]*)$/);
  return m && m[1].trim().split(/\s+/).length <= 8 ? m : null;
}

// A single bold item in an otherwise plain list looks like a mistake, so terms
// are only bolded when at least half of the list's items are written that way.
// Items that already carry their own **bold** are left as written.
function listHtml(items, ordered, marker) {
  const bold = items.filter(splitLeadIn).length * 2 >= items.length;
  const li = (text) => {
    const m = bold && !/^\*\*/.test(text) && splitLeadIn(text);
    return `<li>${m ? `<strong>${inlineHtml(m[1])}:</strong> ${inlineHtml(m[2])}` : inlineHtml(text)}</li>`;
  };
  const tag = ordered ? 'ol' : 'ul';
  const markerClass = TEXT_COLORS.includes(marker) ? ` marker-${marker}` : '';
  return `<${tag} class="content-list${ordered ? ' content-olist' : ''}${markerClass}">${items.map(li).join('')}</${tag}>`;
}

// Single cells can be styled as in Word: `headStyles[c]` for the header row and `cellStyles[r][c]`
// for the body, each null or { color, fill, strong, bold, italic, align }. `fill` is a soft tint of
// a TEXT_COLORS colour, or the solid colour when `strong` is set.
const headCellStyle = (block, c) => (Array.isArray(block.headStyles) ? block.headStyles[c] : null) || null;
const bodyCellStyle = (block, r, c) => (Array.isArray(block.cellStyles) && Array.isArray(block.cellStyles[r]) ? block.cellStyles[r][c] : null) || null;
function tableCellClass(style) {
  if (!style) return '';
  const classes = [];
  if (TEXT_COLORS.includes(style.color)) classes.push('tc', `tc-${style.color}`);
  if (TEXT_COLORS.includes(style.fill)) classes.push('cf', `cf-${style.fill}`, ...(style.strong ? ['cf-strong'] : []));
  if (style.bold) classes.push('cell-bold');
  if (style.italic) classes.push('cell-italic');
  if (CELL_ALIGNS.includes(style.align)) classes.push(`cell-${style.align}`);
  return classes.join(' ');
}
const classAttr = (classes) => (classes ? ` class="${classes}"` : '');

// Classes for a table's look: one of TABLE_STYLES, an optional colour for its header and lines, and
// how heavy its header row and first column are.
function tableWrapClass(block) {
  const style = TABLE_STYLES.includes(block.tableStyle) && block.tableStyle !== 'default' ? ` table--${block.tableStyle}` : '';
  const color = TEXT_COLORS.includes(block.tableColor) ? ` has-tbl tbl-${block.tableColor}` : '';
  const head = TABLE_WEIGHTS.includes(block.headWeight) ? ` head-${block.headWeight}` : '';
  const first = TABLE_WEIGHTS.includes(block.firstColWeight) ? ` first-${block.firstColWeight}` : '';
  // Background of the header row and of the striped rows (cream when not set; 'none' = all white).
  const headFill = TEXT_COLORS.includes(block.headFill) ? ` has-hf hf-${block.headFill}` : '';
  const stripe = block.stripe === 'none' ? ' st-none' : (TEXT_COLORS.includes(block.stripe) ? ` has-st st-${block.stripe}` : '');
  return `content-table-wrap${style}${color}${head}${first}${headFill}${stripe}`;
}

const CALLOUT_TONES = ['default', 'green', 'blue', 'yellow', 'red', 'gray'];

function contentBlockInnerHtml(block) {
  if (block.type === 'heading') return `<h3>${escapeHtml(block.text)}</h3>`;
  if (block.type === 'subheading') return `<h4>${escapeHtml(block.text)}</h4>`;
  if (block.type === 'eyebrow') return `<p class="content-eyebrow">${escapeHtml(block.text)}</p>`;
  if (block.type === 'label') return `<p class="content-label">${escapeHtml(block.text)}</p>`;
  if (block.type === 'img') {
    // When a figcaption is present it already serves as the text alternative,
    // so the img's own alt is left empty to avoid screen readers announcing
    // the same description twice.
    const caption = block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : '';
    const alt = block.caption ? '' : escapeHtml(block.file.split('/').pop());
    const label = escapeHtml(block.caption ? `Enlarge image: ${block.caption}` : 'Enlarge image');
    return `<figure class="content-figure"><img class="content-image" src="${escapeHtml(block.file)}" alt="${alt}" loading="lazy" tabindex="0" role="button" aria-label="${label}" />${caption}</figure>`;
  }
  if (block.type === 'list') {
    return listHtml(block.items, false, block.marker);
  }
  if (block.type === 'olist') {
    return listHtml(block.items, true, block.marker);
  }
  if (block.type === 'callout') {
    const tone = CALLOUT_TONES.includes(block.tone) ? block.tone : 'default';
    const icon = block.icon ? `<span class="callout-icon" aria-hidden="true">${escapeHtml(block.icon)}</span>` : '';
    return `<div class="content-callout callout-${tone}">${icon}<div class="callout-text">${inlineHtml(block.text)}</div></div>`;
  }
  if (block.type === 'divider') {
    return '<hr class="content-divider" />';
  }
  if (block.type === 'stats') {
    return `<div class="content-stats">${block.items.map((s) => `<div class="stat-tile"><div class="stat-value">${escapeHtml(s.value)}</div><div class="stat-label">${escapeHtml(s.label)}</div></div>`).join('')}</div>`;
  }
  if (block.type === 'table') {
    const head = `<tr>${block.headers.map((h, c) => `<th${classAttr(tableCellClass(headCellStyle(block, c)))}>${escapeHtml(h)}</th>`).join('')}</tr>`;
    const body = block.rows.map((row, r) => `<tr>${row.map((cell, c) => `<td${classAttr(tableCellClass(bodyCellStyle(block, r, c)))}>${inlineHtml(cell)}</td>`).join('')}</tr>`).join('');
    return `<div class="${tableWrapClass(block)}"><table class="content-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  }
  if (block.type === 'code') {
    return `<pre class="content-code" tabindex="0"><code>${escapeHtml(block.text)}</code></pre>`;
  }
  if (block.type === 'quote') {
    return `<blockquote class="content-quote"><p>${inlineHtml(block.text)}</p><cite>${escapeHtml(block.attribution)}</cite></blockquote>`;
  }
  return `<p>${inlineHtml(block.text)}</p>`;
}

// Alignment and a whole-block text colour are drawn as a wrapper around the block.
function blockWrapClasses(block) {
  const classes = [];
  if (['center', 'right', 'justify'].includes(block.align)) classes.push('content-align', `content-align--${block.align}`);
  if (TEXT_COLORS.includes(block.color)) classes.push('tc', `tc-${block.color}`);
  if (TEXT_SIZES.includes(block.size)) classes.push('ts', `ts-${block.size}`);
  return classes;
}

function contentBlockHtml(block) {
  const html = contentBlockInnerHtml(block);
  const classes = blockWrapClasses(block);
  return classes.length ? `<div class="${classes.join(' ')}">${html}</div>` : html;
}

// Many case studies open with the same sentence that is used as the card
// description. Showing it in the header and again in the body reads as a bug,
// so the header summary is dropped whenever the body already says it.
function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function descriptionRepeatedInBody(cs) {
  const desc = normalizeText(cs.description).slice(0, 60);
  if (!desc) return false;
  return cs.content.some((block) => {
    const text = block.type === 'list' ? (block.items || []).join(' ') : block.text;
    return normalizeText(text).includes(desc);
  });
}

// "Works with" chips at the top of a case study. Only products that are named
// in the case study's own text (or that the case is filed under) are listed,
// so the box never claims anything the page does not already say.
const TOOL_PATTERNS = [
  ['Zapier', /\bZapier\b|\bZaps?\b/],
  ['Make', /\bMake\.com\b|\bMake scenario|\bMake automation|\bIntegromat\b/],
  ['n8n', /\bn8n\b/],
  ['ClickUp', /\bClickUp\b/],
  ['monday.com', /\b[Mm]onday\.com\b/],
  ['Airtable', /\bAirtable\b/],
  ['Notion', /\bNotion\b/],
  ['Google Sheets', /\bGoogle Sheets?\b/],
  ['Google Apps Script', /\bGoogle Apps Script\b|\bApps? Script\b/],
  ['Gmail', /\bGmail\b/],
  ['Google Calendar', /\bGoogle Calendar\b/],
  ['Google Drive', /\bGoogle Drive\b/],
  ['Google Analytics', /\bGoogle Analytics\b/],
  ['Google Ads', /\bGoogle Ads\b/],
  ['BigQuery', /\bBigQuery\b/],
  ['Looker Studio', /\bLooker Studio\b/],
  ['Power BI', /\bPower BI\b/],
  ['Shopify', /\bShopify\b/],
  ['Meta Ads', /\bMeta Ads\b|\bFacebook Ads\b/],
  ['Klaviyo', /\bKlaviyo\b/],
  ['HubSpot', /\bHubSpot\b/],
  ['GoHighLevel', /\bGo ?High ?Level\b/],
  ['Slack', /\bSlack\b/],
  ['WhatsApp', /\bWhatsApp\b/],
  ['Calendly', /\bCalendly\b/],
  ['Skool', /\bSkool\b/],
  ['Clearbit', /\bClearbit\b/],
  ['Firebase', /\bFirebase\b|\bFirestore\b/],
  ['MongoDB', /\bMongoDB\b/],
  ['Cloudinary', /\bCloudinary\b/],
  ['Placid', /\bPlacid\b/],
  ['DocuSign', /\bDocuSign\b/],
  ['Google Slides', /\bGoogle Slides\b/],
  ['TidyCal', /\bTidyCal\b/],
  ['Trello', /\bTrello\b/],
  ['Facebook', /\bFacebook\b(?! [Aa]ds?\b)/],
  ['LinkedIn', /\bLinkedIn\b/],
  ['LeadConnector', /\bLead ?Connector\b/],
  ['Close', /\bin Close\b|\bClose CRM\b/],
  ['Stripe', /\bStripe\b/],
  ['Supabase', /\bSupabase\b/],
  ['OpenAI', /\bOpenAI\b|\bGPT-?4\w*\b|\bChatGPT\b/],
  ['Claude', /\bClaude\b/],
  ['Gemini', /\bGemini\b/],
  ['Whisper', /\bWhisper\b/],
  ['Pinterest', /\bPinterest\b/],
  ['Instagram', /\bInstagram\b/],
  ['YouTube', /\bYouTube\b/],
  ['TikTok', /\bTikTok\b/],
  ['Amazon', /\bAmazon\b/],
  ['Beehiiv', /\bBeehiiv\b|\bBeehiv\b/],
  ['Lemlist', /\bLemlist\b/],
  ['Typeform', /\b[Tt]ypeform\b/],
  ['Aircall', /\bAircall\b/],
  ['Pinecone', /\bPinecone\b/],
  ['Python', /(?<![Nn]o )(?<!not )\bPython\b/],
  ['Node.js', /\bNode\.js\b/],
  ['Railway', /\bRailway\b/],
  ['Next.js', /\bNext\.js\b/],
  ['TypeScript', /\bTypeScript\b/],
  ['React', /\bReact\b/],
  ['PostgreSQL', /\bPostgre(SQL|s)\b/],
  ['SQL', /\bSQL\b/],
];

// The platform a case study is filed under is always one of the tools it works with.
const TAG_TOOLS = {
  zapier: 'Zapier',
  make: 'Make',
  n8n: 'n8n',
  clickup: 'ClickUp',
  monday: 'monday.com',
  airtable: 'Airtable',
  'power-bi': 'Power BI',
  'looker-studio': 'Looker Studio',
  'google-apps-script': 'Google Apps Script',
};

function caseText(cs) {
  const parts = [cs.title, cs.description];
  (cs.content || []).forEach((b) => {
    if (b.text) parts.push(b.text);
    if (b.caption) parts.push(b.caption);
    if (b.items) parts.push(b.items.map((i) => (typeof i === 'string' ? i : Object.values(i).join(' '))).join(' '));
    if (b.headers) parts.push(b.headers.join(' '));
    if (b.rows) parts.push(b.rows.map((r) => r.join(' ')).join(' '));
  });
  return parts.join('\n');
}

function toolsFor(cs) {
  // A case study can list its own tools (taken from its own "stack" table); that list is used as is
  // instead of matching names in the text, which also picks up products mentioned only as alternatives.
  if (Array.isArray(cs.tools)) return [...new Set([...cs.tags.map((t) => TAG_TOOLS[t]).filter(Boolean), ...cs.tools])];
  const text = caseText(cs);
  const found = [];
  TOOL_PATTERNS.forEach(([name, re]) => {
    const m = re.exec(text);
    if (m) found.push({ name, at: m.index });
  });
  const filedUnder = cs.tags.map((t) => TAG_TOOLS[t]).filter(Boolean);
  const names = new Set(filedUnder);
  found.sort((a, b) => a.at - b.at).forEach((f) => names.add(f.name));
  // "Meta Ads" already covers Facebook advertising, so don't list both.
  if (names.has('Meta Ads')) names.delete('Facebook');
  return [...names];
}

function quickFactsHtml(cs) {
  const tools = toolsFor(cs);
  if (!tools.length) return '';
  return `
        <div class="quick-facts">
          <span class="quick-facts-label">Works with</span>
          <ul class="quick-facts-list">${tools.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>
        </div>`;
}

function renderCaseDetail(id) {
  const app = document.getElementById('app');
  const cs = CASE_STUDIES.find((c) => c.id === id);

  if (!cs || !cs.content) {
    app.innerHTML = `
      <a class="back-link" href="#/" data-back="smart">&larr; Back</a>
      <div class="empty-state">Case study not found.</div>
    `;
    return;
  }

  const tags = cs.tags
    .map((t) => CATEGORIES.find((c) => c.slug === t))
    .filter(Boolean)
    .map((c) => `<span class="tag-pill">${iconHtml(c)} ${escapeHtml(c.name)}</span>`)
    .join('');

  // Optional cover photo across the top and a page icon above the title, as in a Notion page.
  const cover = cs.cover ? `<div class="case-cover"><img src="${escAttr(cs.cover)}" alt="" /></div>` : '';
  const icon = cs.icon ? `<div class="case-icon${cs.cover ? ' case-icon--over' : ''}" aria-hidden="true">${escapeHtml(cs.icon)}</div>` : '';

  app.innerHTML = `
    <div class="case-detail-wrap">
      <a class="back-link" href="#/" data-back="smart">&larr; Back</a>
      ${cover}
      <div class="case-detail-header">
        ${icon}
        <h1>${escapeHtml(cs.title)}</h1>
        ${descriptionRepeatedInBody(cs) ? '' : `<p>${escapeHtml(cs.description)}</p>`}
        <div class="tag-row">${tags}</div>${quickFactsHtml(cs)}
      </div>
      <div class="case-detail-content">
        ${cs.content.map(contentBlockHtml).join('')}
      </div>
    </div>
  `;
  attachLogoFallbacks(app);
  // editor.js (browser only) adds the admin's Edit button here.
  if (window.onCaseRendered) window.onCaseRendered(cs);
}

function router() {
  const hash = window.location.hash || '#/';
  const tagMatch = hash.match(/^#\/tag\/([a-z0-9-]+)$/i);
  const caseMatch = hash.match(/^#\/case\/([a-z0-9-]+)$/i);
  const searchMatch = hash.match(/^#\/search\?(.*)$/);

  if (caseMatch) {
    renderCaseDetail(caseMatch[1]);
  } else if (tagMatch) {
    renderCategory(tagMatch[1]);
  } else if (searchMatch) {
    const params = new URLSearchParams(searchMatch[1]);
    renderHome(params.get('q') || '', params.get('in') === 'name' ? 'name' : 'all');
  } else {
    renderHome();
  }
  window.scrollTo(0, 0);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
  try { localStorage.setItem('theme', theme); } catch (e) {}
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) {}
  applyTheme(saved === 'dark' ? 'dark' : 'light');

  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });
  }
}

document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-back="smart"]');
  if (!link) return;
  e.preventDefault();
  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.location.hash = '#/';
  }
});

// Click (or Enter/Space) on a screenshot opens it full size; many are dense
// dashboards or workflow diagrams that are unreadable at column width.
let lightboxReturnFocus = null;

function closeLightbox() {
  const box = document.querySelector('.lightbox');
  if (!box) return;
  box.remove();
  document.body.classList.remove('lightbox-open');
  if (lightboxReturnFocus && document.contains(lightboxReturnFocus)) lightboxReturnFocus.focus();
  lightboxReturnFocus = null;
}

function openLightbox(img) {
  closeLightbox();
  lightboxReturnFocus = img;
  const caption = img.closest('figure')?.querySelector('figcaption')?.textContent || '';
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', caption || 'Enlarged image');
  box.innerHTML = `
    <button class="lightbox-close" type="button" aria-label="Close enlarged image">&times;</button>
    <img class="lightbox-img" src="${escapeHtml(img.currentSrc || img.src)}" alt="${escapeHtml(caption)}" />
    ${caption ? `<p class="lightbox-caption">${escapeHtml(caption)}</p>` : ''}`;
  document.body.appendChild(box);
  document.body.classList.add('lightbox-open');
  box.querySelector('.lightbox-close').focus();
}

document.addEventListener('click', (e) => {
  if (e.target.closest('.lightbox-close') || (e.target.closest('.lightbox') && !e.target.closest('.lightbox-img'))) {
    closeLightbox();
    return;
  }
  const img = e.target.closest('.content-image');
  if (img) openLightbox(img);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLightbox();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('content-image')) {
    e.preventDefault();
    openLightbox(e.target);
  }
});

window.addEventListener('hashchange', closeLightbox);
window.addEventListener('hashchange', router);
// The server also answers /case/<id> and /tag/<slug> with a page whose HTML already holds the
// text (that is what crawlers and AI tools read). People who open one of those addresses get
// the same page through the app: the address is rewritten to its #/ form before anything draws.
function adoptPathRoute() {
  const m = window.location.pathname.match(/^\/(case|tag)\/([a-z0-9-]+)\/?$/i);
  if (m && !window.location.hash) window.history.replaceState(null, '', `/#/${m[1]}/${m[2]}`);
}

window.addEventListener('DOMContentLoaded', () => {
  initTheme();
  adoptPathRoute();
  router();
});
