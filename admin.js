// Editing API for the site's admin. ADMIN_PASSWORD initializes access; a changed password is
// stored as a scrypt hash and takes precedence over the environment variable.
//
// Login gives a signed cookie, so no session table is needed. Changing the admin password signs
// everyone out. Every request that changes something must also carry the
// X-Admin-Request header, which a page on another site cannot add without a CORS preflight.

const crypto = require('crypto');
const express = require('express');
const { MIME_BY_EXT } = require('./store');

const COOKIE = 'admin_session';
const SESSION_DAYS = 7;
const BLOCK_TYPES = ['eyebrow', 'heading', 'subheading', 'label', 'p', 'list', 'olist', 'callout', 'divider', 'img', 'stats', 'table', 'code', 'quote'];
const CALLOUT_TONES = ['default', 'green', 'blue', 'yellow', 'red', 'gray'];
const ALIGNABLE_BLOCKS = ['eyebrow', 'heading', 'subheading', 'label', 'p', 'list', 'olist', 'callout', 'quote'];
const TEXT_ALIGNMENTS = ['left', 'center', 'right', 'justify'];
// Kept in step with TEXT_COLORS, TABLE_STYLES, TEXT_SIZES, TABLE_WEIGHTS and CELL_ALIGNS in public/app.js.
const TEXT_COLORS = ['orange', 'red', 'green', 'blue', 'purple', 'yellow', 'gray', 'pink', 'teal', 'indigo', 'brown', 'ink'];
const TABLE_STYLES = ['bordered', 'minimal', 'header'];
const TEXT_SIZES = ['sm', 'lg', 'xl'];
const TABLE_WEIGHTS = ['regular', 'bold'];
const CELL_ALIGNS = ['left', 'center', 'right'];
const COLORABLE_BLOCKS = [...ALIGNABLE_BLOCKS, 'table'];
const SIZABLE_BLOCKS = [...COLORABLE_BLOCKS, 'stats', 'code'];
const IMAGE_PATH = /^(case-content\/[\w.-]+\/[\w.-]+\.(png|jpe?g|webp|gif)|uploads\/[a-f0-9]{24}\.(png|jpg|webp|gif))$/i;

const password = () => process.env.ADMIN_PASSWORD || '';
const passwordValue = (config) => config.hash || config.value || '';
const signingKey = (config) => crypto.createHash('sha256').update('admin-session:' + passwordValue(config) + (process.env.SESSION_SECRET || '')).digest();
const sign = (value, config) => crypto.createHmac('sha256', signingKey(config)).update(value).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readCookie(req, name) {
  const header = req.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function isAdmin(req, config) {
  if (!passwordValue(config)) return false;
  const token = readCookie(req, COOKIE);
  if (!token) return false;
  const [expires, sig] = token.split('.');
  return Number(expires) > Date.now() && safeEqual(sig || '', sign(expires, config));
}

function setSession(req, res, on, config) {
  const expires = Date.now() + SESSION_DAYS * 864e5;
  const value = on ? `${expires}.${sign(String(expires), config)}` : '';
  res.cookie(COOKIE, value, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/',
    maxAge: on ? SESSION_DAYS * 864e5 : 0,
  });
}

function passwordMatches(candidate, config) {
  if (!config.hash) return safeEqual(candidate, config.value || '');
  const [scheme, salt, expected] = config.hash.split('$');
  if (scheme !== 'scrypt' || !/^[a-f0-9]{32}$/i.test(salt || '') || !/^[a-f0-9]{128}$/i.test(expected || '')) return false;
  const actual = crypto.scryptSync(String(candidate), Buffer.from(salt, 'hex'), 64);
  return safeEqual(actual, Buffer.from(expected, 'hex'));
}

function hashPassword(value) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(value, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

// Slow down password guessing: at most 10 failed attempts per address every 15 minutes.
const failures = new Map();
function tooManyFailures(ip) {
  const now = Date.now();
  const list = (failures.get(ip) || []).filter((t) => now - t < 15 * 60e3);
  failures.set(ip, list);
  return list.length >= 10;
}

// ---------- validating an edited case study ----------
const str = (v, max = 20000) => typeof v === 'string' && v.length <= max;

function cleanBlock(b) {
  if (!b || !BLOCK_TYPES.includes(b.type)) throw new Error('Unknown block type');
  // Alignment, a whole-block text colour and text size; anything not on the lists is dropped.
  const withAlignment = (block) => {
    if (ALIGNABLE_BLOCKS.includes(b.type) && TEXT_ALIGNMENTS.includes(b.align) && b.align !== 'left') block.align = b.align;
    if (COLORABLE_BLOCKS.includes(b.type) && TEXT_COLORS.includes(b.color)) block.color = b.color;
    if (SIZABLE_BLOCKS.includes(b.type) && TEXT_SIZES.includes(b.size)) block.size = b.size;
    return block;
  };
  switch (b.type) {
    case 'list': case 'olist': {
      if (!Array.isArray(b.items) || !b.items.every((i) => str(i))) throw new Error('A list has an invalid item');
      const list = withAlignment({ type: b.type, items: b.items });
      if (TEXT_COLORS.includes(b.marker)) list.marker = b.marker;
      return list;
    }
    case 'callout':
      if (!str(b.text) || !str(b.icon || '', 16)) throw new Error('A callout is invalid');
      return withAlignment({ type: 'callout', text: b.text, icon: b.icon || '', tone: CALLOUT_TONES.includes(b.tone) ? b.tone : 'default' });
    case 'divider':
      return { type: 'divider' };
    case 'img':
      if (!str(b.file, 300) || !IMAGE_PATH.test(b.file)) throw new Error('An image has an invalid file');
      return b.caption ? { type: 'img', file: b.file, caption: String(b.caption).slice(0, 2000) } : { type: 'img', file: b.file };
    case 'stats':
      if (!Array.isArray(b.items) || !b.items.every((s) => s && str(s.value, 200) && str(s.label, 500))) throw new Error('A stats block is invalid');
      return withAlignment({ type: 'stats', items: b.items.map((s) => ({ value: s.value, label: s.label })) });
    case 'table':
      if (!Array.isArray(b.headers) || !b.headers.every((h) => str(h, 1000))) throw new Error('A table header is invalid');
      if (!Array.isArray(b.rows) || !b.rows.every((r) => Array.isArray(r) && r.every((c) => str(c, 5000)))) throw new Error('A table row is invalid');
    {
      // Per-cell styles are reshaped to the table and kept only when at least one cell has one.
      const cellStyle = (s) => {
        if (!s || typeof s !== 'object') return null;
        const o = {};
        if (TEXT_COLORS.includes(s.color)) o.color = s.color;
        if (TEXT_COLORS.includes(s.fill)) { o.fill = s.fill; if (s.strong === true) o.strong = true; }
        if (s.bold === true) o.bold = true;
        if (s.italic === true) o.italic = true;
        if (CELL_ALIGNS.includes(s.align)) o.align = s.align;
        return Object.keys(o).length ? o : null;
      };
      const headStyles = Array.isArray(b.headStyles) ? b.headers.map((_, c) => cellStyle(b.headStyles[c])) : [];
      const cellStyles = Array.isArray(b.cellStyles)
        ? b.rows.map((row, r) => row.map((_, c) => cellStyle(Array.isArray(b.cellStyles[r]) ? b.cellStyles[r][c] : null)))
        : [];
      return withAlignment({
        type: 'table', headers: b.headers, rows: b.rows,
        ...(TABLE_STYLES.includes(b.tableStyle) ? { tableStyle: b.tableStyle } : {}),
        ...(TEXT_COLORS.includes(b.tableColor) ? { tableColor: b.tableColor } : {}),
        ...(TABLE_WEIGHTS.includes(b.headWeight) ? { headWeight: b.headWeight } : {}),
        ...(TABLE_WEIGHTS.includes(b.firstColWeight) ? { firstColWeight: b.firstColWeight } : {}),
        ...(TEXT_COLORS.includes(b.headFill) ? { headFill: b.headFill } : {}),
        ...(b.stripe === 'none' || TEXT_COLORS.includes(b.stripe) ? { stripe: b.stripe } : {}),
        ...(headStyles.some(Boolean) ? { headStyles } : {}),
        ...(cellStyles.some((row) => row.some(Boolean)) ? { cellStyles } : {}),
      });
    }
    case 'quote':
      if (!str(b.text) || !str(b.attribution || '', 500)) throw new Error('A quote is invalid');
      return withAlignment({ type: 'quote', text: b.text, attribution: b.attribution || '' });
    case 'code':
      if (!str(b.text, 100000)) throw new Error('A code block is invalid');
      return withAlignment(b.language ? { type: 'code', text: b.text, language: String(b.language).slice(0, 40) } : { type: 'code', text: b.text });
    default:
      if (!str(b.text)) throw new Error('A text block is invalid');
      return withAlignment({ type: b.type, text: b.text });
  }
}

function cleanCase(body, categorySlugs) {
  if (!body || !str(body.title, 300) || !body.title.trim()) throw new Error('The title is required');
  if (!str(body.description, 2000)) throw new Error('The description is invalid');
  if (!Array.isArray(body.tags) || !body.tags.length || !body.tags.every((t) => categorySlugs.has(t))) throw new Error('Pick at least one category');
  if (!Array.isArray(body.content) || body.content.length > 1000) throw new Error('The content is invalid');
  if (body.cover && (!str(body.cover, 300) || !IMAGE_PATH.test(body.cover))) throw new Error('The cover image is invalid');
  if (body.icon && !str(body.icon, 16)) throw new Error('The page icon is invalid');
  return {
    title: body.title.trim(),
    description: body.description.trim(),
    tags: [...new Set(body.tags)],
    content: body.content.map(cleanBlock),
    cover: body.cover || '',
    icon: body.icon || '',
  };
}

// ---------- routes ----------
// `getOriginal` returns a case study as public/data.js has it; `overrides` is the server's map of
// saved edits; `onChange` is called after every save so the server can redraw its pages.
// ---------- validating a new category ----------
// Tile colours the site has (style.css .tint-*). The emoji is drawn as-is, so it may not contain
// anything HTML could read as markup.
const CATEGORY_TINTS = ['indigo', 'violet', 'blue', 'teal', 'orange', 'amber', 'pink'];
const SAFE_EMOJI = /^[^<>&"'`\\\s]{1,8}$/u;
const slugify = (text, fallback) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || fallback;

function cleanCategory(body) {
  if (!body || !str(body.name, 60) || !body.name.trim()) throw new Error('The category name is required (up to 60 characters).');
  if (!str(body.description || '', 300)) throw new Error('The description can be up to 300 characters.');
  const icon = String(body.icon || '').trim() || '📁';
  if (!SAFE_EMOJI.test(icon)) throw new Error('The icon should be a single emoji.');
  if (body.tint && !CATEGORY_TINTS.includes(body.tint)) throw new Error('Pick one of the listed colours.');
  if (body.logoFile && (!str(body.logoFile, 300) || !/^uploads\/[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(body.logoFile))) throw new Error('The logo image is invalid.');
  if (body.newGroup !== undefined && body.newGroup !== '' && (!str(body.newGroup, 60) || !body.newGroup.trim())) throw new Error('The section name can be up to 60 characters.');
  return {
    name: body.name.trim(),
    description: String(body.description || '').trim(),
    icon,
    tint: body.tint || '',
    logoFile: body.logoFile || '',
    group: typeof body.group === 'string' ? body.group : '',
    newGroup: String(body.newGroup || '').trim(),
  };
}

function adminRouter({ store, getOriginal, categorySlugs, originalGroups = [], siteCats = { categories: [], groups: [] }, overrides, hidden = new Set(), onChange, adminPassword = { value: password(), hash: '' } }) {
  const router = express.Router();
  const requireAdmin = (req, res, next) => {
    if (!isAdmin(req, adminPassword)) return res.status(401).json({ error: 'Please log in again.' });
    if (req.get('x-admin-request') !== '1') return res.status(403).json({ error: 'Missing request header.' });
    next();
  };

  router.get('/session', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ admin: isAdmin(req, adminPassword), enabled: Boolean(passwordValue(adminPassword)) });
  });

  router.post('/login', express.json({ limit: '10kb' }), (req, res) => {
    if (!passwordValue(adminPassword)) return res.status(503).json({ error: 'Editing is switched off: ADMIN_PASSWORD is not set on the server.' });
    if (tooManyFailures(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    if (!passwordMatches((req.body && req.body.password) || '', adminPassword)) {
      failures.get(req.ip).push(Date.now());
      return res.status(401).json({ error: 'Wrong password.' });
    }
    setSession(req, res, true, adminPassword);
    res.json({ admin: true });
  });

  router.post('/password', requireAdmin, express.json({ limit: '10kb' }), async (req, res) => {
    const current = req.body && req.body.currentPassword;
    const next = req.body && req.body.newPassword;
    if (typeof current !== 'string' || current.length > 1024 || !passwordMatches(current, adminPassword)) return res.status(401).json({ error: 'Current password is incorrect.' });
    if (typeof next !== 'string' || next.length < 12 || next.length > 1024) {
      return res.status(400).json({ error: 'Choose a new password between 12 and 1024 characters.' });
    }
    if (passwordMatches(next, adminPassword)) return res.status(400).json({ error: 'Choose a password different from your current one.' });
    try {
      const hash = hashPassword(next);
      await store.saveAdminPasswordHash(hash);
      adminPassword.hash = hash;
      adminPassword.value = '';
      failures.clear();
      setSession(req, res, false, adminPassword);
      res.json({ ok: true, loggedOut: true });
    } catch (e) {
      console.error('Changing admin password failed', e);
      res.status(500).json({ error: 'Changing the password failed on the server. Please try again.' });
    }
  });

  router.post('/logout', (req, res) => {
    setSession(req, res, false, adminPassword);
    res.json({ admin: false });
  });

  const ops = createAdminOps({ store, getOriginal, categorySlugs, originalGroups, siteCats, overrides, hidden, onChange });
  // Runs one operation and answers with its result, or with its error message and status.
  const route = (handler) => async (req, res, next) => {
    try {
      const out = await handler(req);
      res.status(out.status || 200).json(out.body);
    } catch (e) {
      if (e instanceof OpError) return res.status(e.status).json({ error: e.message });
      next(e);
    }
  };

  router.post('/cases', requireAdmin, express.json({ limit: '3mb' }), route(async (req) => ({ status: 201, body: { ok: true, ...(await ops.createCase(req.body)) } })));
  router.post('/cases/:id/revert', requireAdmin, route(async (req) => ({ body: { ok: true, ...(await ops.revertCase(req.params.id)) } })));
  router.put('/cases/:id', requireAdmin, express.json({ limit: '3mb' }), route(async (req) => ({ body: { ok: true, ...(await ops.updateCase(req.params.id, req.body)) } })));
  router.delete('/cases/:id', requireAdmin, route(async (req) => ({ body: { ok: true, ...(await ops.deleteCase(req.params.id)) } })));
  router.post('/cases/:id/visibility', requireAdmin, express.json({ limit: '10kb' }),
    route(async (req) => ({ body: { ok: true, ...(await ops.setVisibility(req.params.id, Boolean(req.body && req.body.hidden))) } })));
  router.post('/categories', requireAdmin, express.json({ limit: '10kb' }), route(async (req) => ({ status: 201, body: { ok: true, ...(await ops.createCategory(req.body)) } })));

  router.post('/uploads', requireAdmin, express.raw({ type: Object.values(MIME_BY_EXT), limit: '8mb' }), route(async (req) => {
    const ext = Object.keys(MIME_BY_EXT).find((k) => MIME_BY_EXT[k] === req.get('content-type'));
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) throw new OpError(400, 'Upload a PNG, JPG, WebP or GIF image (up to 8 MB).');
    return { body: { file: await ops.saveImage(req.body, ext) } };
  }));

  // Images inside content pasted from another page (Notion, Google Docs, a website) arrive as
  // links; the server downloads each one and keeps its own copy, so the page never depends on
  // the other site. Only real images up to 8 MB are accepted.
  router.post('/uploads/from-url', requireAdmin, express.json({ limit: '10kb' }), route(async (req) => ({ body: { file: await ops.imageFromUrl(req.body && req.body.url) } })));

  router.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That is too large to upload.' });
    next(err);
  });

  return router;
}

// ---------- the editing operations ----------
// Shared by the admin API above and the MCP server (mcp.js), so a change made from Claude goes
// through exactly the same checks and storage as one made in the admin. Each throws an OpError
// with the status and message the admin API answers with.
class OpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function createAdminOps({ store, getOriginal, categorySlugs, originalGroups = [], siteCats = { categories: [], groups: [] }, overrides, hidden = new Set(), onChange }) {
  // A case study created on the site: everything it has is in the store.
  const added = (id) => (overrides.get(id) && overrides.get(id).isNew ? overrides.get(id) : null);
  const asNewCase = (id, data) => ({ id, source: 'Site', url: '', isNew: true, ...data });
  const exists = (id) => Boolean(getOriginal(id) || added(id)) && !(overrides.get(id) || {}).isDeleted;
  const valid = (fn) => { try { return fn(); } catch (e) { throw new OpError(400, e.message); } };

  // Its address comes from the title, kept unique (case studies in data.js included).
  function newId(title) {
    const base = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'case-study';
    let id = base;
    for (let n = 2; getOriginal(id) || overrides.has(id); n++) id = `${base}-${n}`;
    return id;
  }

  async function persist(id, data) {
    try {
      await store.saveOverride(id, data);
    } catch (e) {
      console.error('Saving case study failed', e);
      throw new OpError(500, 'Saving failed on the server. Please try again.');
    }
    overrides.set(id, { ...data, updatedAt: new Date().toISOString() });
    onChange();
  }

  async function storeImage(buffer, ext) {
    const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
    await store.saveUpload(name, MIME_BY_EXT[ext], buffer);
    return `uploads/${name}`;
  }

  return {
    exists,
    async createCase(body) {
      const data = valid(() => cleanCase(body, categorySlugs));
      const id = newId(data.title);
      const record = { ...data, isNew: true, createdAt: new Date().toISOString() };
      await persist(id, record);
      return { caseStudy: asNewCase(id, record) };
    },

    async updateCase(id, body) {
      const original = getOriginal(id);
      const existingNew = added(id);
      if (!exists(id)) throw new OpError(404, 'Case study not found.');
      const data = valid(() => cleanCase(body, categorySlugs));
      if (existingNew) {
        const record = { ...data, isNew: true, createdAt: existingNew.createdAt };
        await persist(id, record);
        return { caseStudy: asNewCase(id, record) };
      }
      await persist(id, data);
      return { caseStudy: { ...original, ...data }, edited: true };
    },

    async revertCase(id) {
      const original = getOriginal(id);
      if (!original) throw new OpError(404, 'Case study not found.');
      try {
        await store.deleteOverride(id);
      } catch (e) {
        console.error('Reverting case study failed', e);
        throw new OpError(500, 'Reverting failed on the server. Please try again.');
      }
      overrides.delete(id);
      onChange();
      return { caseStudy: original, edited: false };
    },

    // Original studies are hidden with a persistent tombstone; site-created studies are removed.
    async deleteCase(id) {
      const existingNew = added(id);
      if (!exists(id)) throw new OpError(404, 'Case study not found.');
      try {
        if (hidden.has(id)) {
          await store.saveHiddenCaseIds([...hidden].filter((h) => h !== id));
          hidden.delete(id);
        }
        if (existingNew) {
          await store.deleteOverride(id);
          overrides.delete(id);
        } else {
          const tombstone = { isDeleted: true, updatedAt: new Date().toISOString() };
          await store.saveOverride(id, tombstone);
          overrides.set(id, tombstone);
        }
      } catch (e) {
        console.error('Deleting case study failed', e);
        throw new OpError(500, 'Deleting failed on the server. Please try again.');
      }
      onChange();
      return { deleted: true };
    },

    // Hiding takes a case study off the public site (pages, sitemap, llms.txt) without deleting it.
    async setVisibility(id, hide) {
      if (!exists(id)) throw new OpError(404, 'Case study not found.');
      const ids = hide ? [...new Set([...hidden, id])] : [...hidden].filter((h) => h !== id);
      try {
        await store.saveHiddenCaseIds(ids);
      } catch (e) {
        console.error('Changing visibility failed', e);
        throw new OpError(500, 'Saving failed on the server. Please try again.');
      }
      if (hide) hidden.add(id); else hidden.delete(id);
      onChange();
      return { hidden: hide };
    },

    // A new category: listed on the home page in the chosen section (or a new section), with its
    // own page, and selectable for any case study. Stored apart from data.js, like every other edit.
    async createCategory(body) {
      const data = valid(() => cleanCategory(body));
      const allGroups = [...originalGroups, ...siteCats.groups];
      const groupKeys = new Set(allGroups.map((g) => g.key));
      let group = null;
      if (data.newGroup) {
        // A "new" section with the same name as an existing one just uses that section.
        const taken = allGroups.find((g) => g.title.toLowerCase() === data.newGroup.toLowerCase());
        if (taken) data.group = taken.key;
        else {
          const base = slugify(data.newGroup, 'section');
          let key = base;
          for (let n = 2; groupKeys.has(key); n++) key = `${base}-${n}`;
          group = { key, title: data.newGroup };
          data.group = key;
        }
      } else if (!groupKeys.has(data.group)) {
        throw new OpError(400, 'Pick the section the category goes in.');
      }
      const base = slugify(data.name, 'category');
      let slug = base;
      for (let n = 2; categorySlugs.has(slug); n++) slug = `${base}-${n}`;
      const category = { slug, icon: data.icon, group: data.group, name: data.name, description: data.description };
      if (data.tint) category.tint = data.tint;
      if (data.logoFile) category.logoFile = data.logoFile;
      const next = {
        categories: [...siteCats.categories, category],
        groups: group ? [...siteCats.groups, group] : siteCats.groups,
      };
      try {
        await store.saveSiteCategories(next);
      } catch (e) {
        console.error('Saving category failed', e);
        throw new OpError(500, 'Saving failed on the server. Please try again.');
      }
      siteCats.categories.push(category);
      if (group) siteCats.groups.push(group);
      categorySlugs.add(slug);
      onChange();
      return { category, group };
    },

    // An image (PNG, JPG, WebP or GIF, up to 8 MB) kept by the site; returns its path for img blocks,
    // covers and category logos.
    async saveImage(buffer, ext) {
      if (!MIME_BY_EXT[ext] || !Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 8 * 1024 * 1024) {
        throw new OpError(400, 'Upload a PNG, JPG, WebP or GIF image (up to 8 MB).');
      }
      try {
        return await storeImage(buffer, ext);
      } catch (e) {
        console.error('Upload failed', e);
        throw new OpError(500, 'Upload failed on the server. Please try again.');
      }
    },

    async imageFromUrl(url) {
      if (!str(url, 4000) || !/^https?:\/\//i.test(url)) throw new OpError(400, 'That is not an image link.');
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'follow' });
        const mime = (r.headers.get('content-type') || '').split(';')[0].trim().replace('image/jpg', 'image/jpeg');
        const ext = Object.keys(MIME_BY_EXT).find((k) => MIME_BY_EXT[k] === mime);
        if (!r.ok || !ext) throw new OpError(400, 'That link did not return a PNG, JPG, WebP or GIF image.');
        if (Number(r.headers.get('content-length') || 0) > 8 * 1024 * 1024) throw new OpError(413, 'That image is over 8 MB.');
        const buffer = Buffer.from(await r.arrayBuffer());
        if (buffer.length > 8 * 1024 * 1024) throw new OpError(413, 'That image is over 8 MB.');
        return await storeImage(buffer, ext);
      } catch (e) {
        if (e instanceof OpError) throw e;
        throw new OpError(400, 'That image could not be downloaded.');
      }
    },
  };
}

module.exports = {
  adminRouter, isAdmin, createAdminOps, OpError, passwordMatches, passwordValue, signingKey, safeEqual, tooManyFailures, failures,
  BLOCK_TYPES, CALLOUT_TONES, TEXT_ALIGNMENTS, TEXT_COLORS, TABLE_STYLES, TEXT_SIZES, TABLE_WEIGHTS, CELL_ALIGNS, CATEGORY_TINTS,
};
