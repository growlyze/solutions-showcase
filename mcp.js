// MCP server, so the site can be edited from Claude (claude.ai, the desktop app or Claude Code).
//
// - POST /mcp: the MCP endpoint (Streamable HTTP, stateless, JSON responses). Every tool runs the
//   same operations as the admin editor (admin.js createAdminOps), so a change made from Claude
//   gets the same checks, is stored the same way and is live on the site straight away.
// - Sign-in is standard OAuth 2.1 with PKCE, as Claude's custom connectors expect: Claude opens
//   /oauth/authorize, the person types the admin password, and Claude gets a token. Tokens are
//   signed rather than stored, and the signing key comes from the admin password, so changing the
//   password signs every connected Claude out (like it signs out the admin).

const crypto = require('crypto');
const express = require('express');
const {
  OpError, passwordMatches, passwordValue, signingKey, safeEqual, tooManyFailures, failures,
  BLOCK_TYPES, CALLOUT_TONES, TEXT_ALIGNMENTS, TEXT_COLORS, TABLE_STYLES, TEXT_SIZES, TABLE_WEIGHTS, CELL_ALIGNS, CATEGORY_TINTS,
} = require('./admin');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 30;
const CODE_SECONDS = 300;

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const unb64 = (s) => { try { return JSON.parse(Buffer.from(s, 'base64url').toString()); } catch (e) { return null; } };
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- the guide Claude reads before writing content ----------
const CONTENT_GUIDE = `# Writing case study content

A case study has: title, description (one or two sentences, shown on its card), categories (category slugs from list_categories, at least one), content (a list of blocks), and optional cover (image path) and icon (one emoji).

## Blocks
Each block is an object with a "type":
- {"type":"heading","text":"Overview"}: section heading. Existing case studies use: Overview, The Problem, What the Automation Does, Main Work Flow, Tools and Integrations Used, The Result, Summary (or Purpose / Solution / How It Works / Tech Stack).
- {"type":"subheading","text":"Step 1: ..."}: smaller heading inside a section.
- {"type":"eyebrow","text":"..."}: small upper-case line above a heading.
- {"type":"label","text":"..."}: short bold label.
- {"type":"p","text":"..."}: paragraph.
- {"type":"list","items":["...","..."]} and {"type":"olist","items":[...]}: bullet and numbered lists. An item written "Term: explanation" shows the term in bold.
- {"type":"callout","text":"...","icon":"💡","tone":"default"}: highlighted note. tone: ${CALLOUT_TONES.join(', ')}.
- {"type":"quote","text":"...","attribution":"..."}
- {"type":"stats","items":[{"value":"3.5 days → 4 hours","label":"Quote turnaround"}]}: big numbers.
- {"type":"table","headers":["A","B"],"rows":[["1","2"]]}
- {"type":"code","text":"...","language":"js"}
- {"type":"img","file":"uploads/<name>.png","caption":"..."}: the file must be an image already on the site: upload it first with upload_image and use the path it returns.
- {"type":"divider"}

## Text formatting inside text, items, cells and captions
**bold**, *italic*, ~~strikethrough~~, \`code\`, [link text](https://example.com), and coloured words: {color:red}words{/color}. Colours: ${TEXT_COLORS.join(', ')}.

## Optional block styling
- "align": ${TEXT_ALIGNMENTS.join(', ')} (text blocks, lists, callouts, quotes).
- "color": a colour name above, for a whole text block, list or table.
- "size": ${TEXT_SIZES.join(', ')} (small, large, extra large).
- lists: "marker": colour of the bullets.
- tables: "tableStyle" (${TABLE_STYLES.join(', ')}), "tableColor", "headFill" (header background colour), "stripe" (row stripe colour or "none"), "headWeight" / "firstColWeight" (${TABLE_WEIGHTS.join(', ')}), and per-cell "headStyles"/"cellStyles" ({color, fill, strong, bold, italic, align: ${CELL_ALIGNS.join('/')}}).
Anything not on these lists is dropped when saving.

## Good practice
- Always call get_case_study before update_case_study, change only what was asked, and send the full content list back (it replaces the old one).
- Keep the existing case studies' tone: plain, specific, no hype, no em dashes.
- Every change is live on the public site (showcase.growlyze.cloud and mburhan.com) as soon as it is saved.
- Confirm with the person before deleting or hiding anything.`;

const INSTRUCTIONS = `This server edits the Growlyze Solutions Showcase (https://showcase.growlyze.cloud, also https://mburhan.com): a public portfolio of case studies grouped into categories. Changes are live immediately on both domains. Use search_case_studies to find case studies (ids look like "contract-intake-tool"), get_case_study to read one, then create/update tools to change them. Read get_content_format before writing content. Upload images with upload_image before using them. Ask the person before deleting or hiding anything.`;

// ---------- tools ----------
const blocksSchema = { type: 'array', description: 'Content blocks; see get_content_format.', items: { type: 'object', properties: { type: { type: 'string', enum: BLOCK_TYPES } }, required: ['type'] } };
const TOOLS = [
  { name: 'get_content_format', title: 'How to write content', description: 'Explains the case study fields, the content block types and the text formatting the site supports. Read this before creating or editing content.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'list_categories', title: 'List categories', description: 'Lists every category (slug, name, description, home-page section, number of case studies) and the home-page sections.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  {
    name: 'search_case_studies', title: 'Search case studies',
    description: 'Finds case studies by words in the title, description, tools, categories or text. With no query, lists them all. Returns id, title, description, categories, status (shown/hidden) and public link.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'Words to look for (all must match). Leave empty to list everything.' },
      category: { type: 'string', description: 'Only case studies in this category slug.' },
      status: { type: 'string', enum: ['all', 'shown', 'hidden'], description: 'Default all.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.' },
    } },
    annotations: { readOnlyHint: true },
  },
  { name: 'get_case_study', title: 'Read a case study', description: 'Returns one case study in full: title, description, categories, cover, icon, every content block, and whether it is shown or hidden.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true } },
  {
    name: 'create_case_study', title: 'Create a case study',
    description: 'Creates a new case study. It is live on the public site straight away unless hidden is true.',
    inputSchema: { type: 'object', properties: {
      title: { type: 'string' }, description: { type: 'string' },
      categories: { type: 'array', items: { type: 'string' }, description: 'Category slugs (at least one).' },
      content: blocksSchema,
      cover: { type: 'string', description: 'Optional cover image path from upload_image.' },
      icon: { type: 'string', description: 'Optional emoji.' },
      hidden: { type: 'boolean', description: 'Create it hidden from the public site. Default false.' },
    }, required: ['title', 'description', 'categories', 'content'] },
  },
  {
    name: 'update_case_study', title: 'Edit a case study',
    description: 'Changes an existing case study. Only the fields you send change; content, if sent, replaces all blocks, so read the case study first and send the full list. Saved and live straight away.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' },
      categories: { type: 'array', items: { type: 'string' } }, content: blocksSchema,
      cover: { type: 'string', description: 'Image path, or "" to remove the cover.' },
      icon: { type: 'string', description: 'Emoji, or "" to remove it.' },
    }, required: ['id'] },
    annotations: { idempotentHint: true },
  },
  { name: 'set_case_study_visibility', title: 'Show or hide a case study', description: 'Shows a case study on the public site, or hides it (it stays in the admin and can be shown again).', inputSchema: { type: 'object', properties: { id: { type: 'string' }, visible: { type: 'boolean' } }, required: ['id', 'visible'] }, annotations: { idempotentHint: true } },
  { name: 'revert_case_study', title: 'Revert to the original', description: 'Throws away every edit made on the site to one of the original case studies (from data.js) and restores its original text.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { destructiveHint: true } },
  { name: 'delete_case_study', title: 'Delete a case study', description: 'Permanently removes a case study from the site. Cannot be undone. Only use after the person has explicitly confirmed; set confirm to true.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, confirm: { type: 'boolean', description: 'Must be true.' } }, required: ['id', 'confirm'] }, annotations: { destructiveHint: true } },
  {
    name: 'create_category', title: 'Create a category',
    description: 'Adds a category to the home page (in an existing section, or a new one) with its own page.',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string' }, description: { type: 'string' },
      section: { type: 'string', description: 'Key of an existing home-page section (see list_categories).' },
      new_section: { type: 'string', description: 'Or the title of a new section to create.' },
      icon: { type: 'string', description: 'One emoji. Default 📁.' },
      colour: { type: 'string', enum: CATEGORY_TINTS, description: 'Icon tile colour.' },
      logo: { type: 'string', description: 'Optional logo image path from upload_image, shown instead of the emoji.' },
    }, required: ['name'] },
  },
  {
    name: 'upload_image', title: 'Upload an image',
    description: 'Stores an image on the site (PNG, JPG, WebP or GIF, up to 8 MB) from a public link or base64 data, and returns the path to use in img blocks, covers or category logos.',
    inputSchema: { type: 'object', properties: {
      url: { type: 'string', description: 'Public https link to the image.' },
      base64: { type: 'string', description: 'Or the image data, base64 encoded.' },
      type: { type: 'string', enum: ['png', 'jpg', 'webp', 'gif'], description: 'Image type when sending base64.' },
    } },
  },
];

function mcpRouter({ ops, getData, adminPassword }) {
  const router = express.Router();
  const key = () => crypto.createHmac('sha256', signingKey(adminPassword)).update('mcp-oauth').digest();
  const sig = (s) => crypto.createHmac('sha256', key()).update(s).digest('base64url');
  const seal = (prefix, obj) => { const body = `${prefix}.${b64(obj)}`; return `${body}.${sig(body)}`; };
  const open = (prefix, token) => {
    const parts = String(token || '').split('.');
    if (parts.length !== 3 || parts[0] !== prefix || !safeEqual(parts[2], sig(`${parts[0]}.${parts[1]}`))) return null;
    const obj = unb64(parts[1]);
    return obj && (!obj.e || obj.e > Date.now()) ? obj : null;
  };
  const base = (req) => `${req.protocol}://${req.get('host')}`;
  const usedCodes = new Map();

  // Tools are called with a bearer token; no cookies, so other sites may call these endpoints.
  const cors = (req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id',
      'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
    });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };

  // ---------- discovery ----------
  const resourceMeta = (req, res) => res.set('Cache-Control', 'no-store').json({
    resource: `${base(req)}/mcp`,
    authorization_servers: [base(req)],
    bearer_methods_supported: ['header'],
    resource_name: 'Growlyze Solutions Showcase',
  });
  router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], cors, resourceMeta);
  router.options(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server'], cors);
  router.get('/.well-known/oauth-authorization-server', cors, (req, res) => res.set('Cache-Control', 'no-store').json({
    issuer: base(req),
    authorization_endpoint: `${base(req)}/oauth/authorize`,
    token_endpoint: `${base(req)}/oauth/token`,
    registration_endpoint: `${base(req)}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['showcase'],
  }));

  // ---------- client registration ----------
  // The client id carries its own redirect addresses, signed, so nothing has to be stored.
  const okRedirect = (u) => {
    try {
      const x = new URL(u);
      if (x.hash) return false;
      return x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname));
    } catch (e) { return false; }
  };
  const clientFrom = (clientId) => {
    const parts = String(clientId || '').split('~');
    if (parts.length !== 2 || !safeEqual(parts[1], sig(`client.${parts[0]}`))) return null;
    return unb64(parts[0]);
  };
  router.options('/oauth/register', cors);
  router.post('/oauth/register', cors, express.json({ limit: '20kb' }), (req, res) => {
    const body = req.body || {};
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length <= 500 && okRedirect(u))) {
      return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https (or http on localhost) addresses.' });
    }
    const name = String(body.client_name || 'Claude').slice(0, 80);
    const payload = b64({ u: uris, n: name });
    const clientId = `${payload}~${sig(`client.${payload}`)}`;
    res.status(201).set('Cache-Control', 'no-store').json({
      client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    });
  });

  // ---------- sign-in page ----------
  const authParams = (src) => ({
    response_type: src.response_type, client_id: src.client_id, redirect_uri: src.redirect_uri, state: src.state || '',
    code_challenge: src.code_challenge, code_challenge_method: src.code_challenge_method, scope: src.scope || '', resource: src.resource || '',
  });
  const checkAuthRequest = (p) => {
    const client = clientFrom(p.client_id);
    if (!client) return { error: 'This connection request is not valid (unknown client). Remove the connector in Claude and add it again.' };
    if (!client.u.includes(p.redirect_uri)) return { error: 'This connection request is not valid (unexpected return address).' };
    if (p.response_type !== 'code' || p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge || '')) return { error: 'This connection request is not valid (missing PKCE).', client };
    return { client };
  };
  const page = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
:root{--bg:#f4efe6;--surface:#fffaf2;--text:#140827;--muted:#5c5468;--border:#e5dccd;--accent:#f55809}
@media (prefers-color-scheme:dark){:root{--bg:#120825;--surface:#1b1033;--text:#fff;--muted:#d0ced3;--border:#413951;--accent:#e3632c}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--text);font:16px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.box{width:100%;max-width:420px;padding:32px 28px;border:1px solid var(--border);border-radius:20px;background:var(--surface);box-shadow:0 10px 40px -20px rgba(20,8,39,.35)}
.logo{width:44px;height:44px;margin-bottom:16px}h1{margin:0 0 8px;font-size:22px}p{margin:0 0 18px;color:var(--muted);font-size:15px}
label{display:block;margin-bottom:6px;font-size:13px;font-weight:600}input{width:100%;padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--text);font:inherit}
input:focus{outline:2px solid var(--accent);outline-offset:1px}button{width:100%;margin-top:18px;padding:12px;border:0;border-radius:999px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
.err{margin:12px 0 0;color:#ef4444;font-size:14px}.small{margin:16px 0 0;font-size:13px}
</style></head><body><main class="box"><img class="logo" src="/favicon.svg" alt="">${inner}</main></body></html>`;
  const signInPage = (p, client, error) => page('Connect Claude | Solutions Showcase', `
<h1>Connect Claude to the Solutions Showcase</h1>
<p><strong>${esc(client.n)}</strong> is asking to read and edit the case studies and categories on this site. Changes it makes go live straight away.</p>
<form method="post" action="/oauth/authorize">
${Object.entries(p).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('\n')}
<label for="pw">Admin password</label><input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<button type="submit">Allow access</button>
</form>
<p class="small">Use the same password as the admin panel. Changing that password disconnects every connected Claude.</p>`);
  const errorPage = (msg) => page('Cannot connect | Solutions Showcase', `<h1>Cannot connect</h1><p>${esc(msg)}</p>`);

  router.get('/oauth/authorize', (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    const p = authParams(req.query);
    const { error, client } = checkAuthRequest(p);
    if (error) return res.status(400).send(errorPage(error));
    if (!passwordValue(adminPassword)) return res.status(503).send(errorPage('Editing is switched off on this site.'));
    res.send(signInPage(p, client));
  });

  router.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '20kb' }), (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    const p = authParams(req.body || {});
    const { error, client } = checkAuthRequest(p);
    if (error) return res.status(400).send(errorPage(error));
    if (tooManyFailures(req.ip)) return res.status(429).send(signInPage(p, client, 'Too many attempts. Try again in 15 minutes.'));
    if (!passwordMatches(String((req.body && req.body.password) || ''), adminPassword)) {
      failures.get(req.ip).push(Date.now());
      return res.status(401).send(signInPage(p, client, 'Wrong password.'));
    }
    const code = seal('code', { c: p.client_id, r: p.redirect_uri, ch: p.code_challenge, e: Date.now() + CODE_SECONDS * 1000, n: crypto.randomBytes(8).toString('hex') });
    const to = new URL(p.redirect_uri);
    to.searchParams.set('code', code);
    if (p.state) to.searchParams.set('state', p.state);
    res.redirect(302, to.toString());
  });

  // ---------- tokens ----------
  const issue = (clientId) => ({
    access_token: seal('at', { c: crypto.createHash('sha256').update(clientId).digest('hex').slice(0, 16), e: Date.now() + ACCESS_SECONDS * 1000 }),
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: seal('rt', { c: clientId, e: Date.now() + REFRESH_DAYS * 864e5, n: crypto.randomBytes(8).toString('hex') }),
    scope: 'showcase',
  });
  router.options('/oauth/token', cors);
  router.post('/oauth/token', cors, express.urlencoded({ extended: false, limit: '20kb' }), express.json({ limit: '20kb' }), (req, res) => {
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    const b = req.body || {};
    const bad = (error, description) => res.status(400).json({ error, error_description: description });
    if (b.grant_type === 'authorization_code') {
      const code = open('code', b.code);
      if (!code) return bad('invalid_grant', 'The code is invalid or has expired.');
      for (const [c, exp] of usedCodes) if (exp < Date.now()) usedCodes.delete(c);
      if (usedCodes.has(b.code)) return bad('invalid_grant', 'The code was already used.');
      if (code.c !== b.client_id || code.r !== b.redirect_uri) return bad('invalid_grant', 'The code was issued to another client.');
      const challenge = crypto.createHash('sha256').update(String(b.code_verifier || '')).digest('base64url');
      if (!b.code_verifier || !safeEqual(challenge, code.ch)) return bad('invalid_grant', 'PKCE check failed.');
      usedCodes.set(b.code, code.e);
      return res.json(issue(code.c));
    }
    if (b.grant_type === 'refresh_token') {
      const rt = open('rt', b.refresh_token);
      if (!rt || !clientFrom(rt.c) || (b.client_id && b.client_id !== rt.c)) return bad('invalid_grant', 'The refresh token is invalid or has expired.');
      return res.json(issue(rt.c));
    }
    return bad('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  });

  // ---------- the MCP endpoint ----------
  const requireToken = (req, res, next) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    if (passwordValue(adminPassword) && m && open('at', m[1].trim())) return next();
    res.set('WWW-Authenticate', `Bearer resource_metadata="${base(req)}/.well-known/oauth-protected-resource"${m ? ', error="invalid_token"' : ''}`);
    res.status(401).json({ error: 'invalid_token', error_description: 'Sign in to the Solutions Showcase to use these tools.' });
  };
  router.options('/mcp', cors);
  router.get('/mcp', cors, (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST.' }));
  router.post('/mcp', cors, requireToken, express.json({ limit: '15mb' }), async (req, res) => {
    const msgs = Array.isArray(req.body) ? req.body : [req.body];
    const replies = [];
    for (const msg of msgs) {
      if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        replies.push({ jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: -32600, message: 'Invalid request' } });
        continue;
      }
      if (msg.id === undefined) continue; // a notification: nothing to answer
      try {
        replies.push({ jsonrpc: '2.0', id: msg.id, result: await handle(msg, req) });
      } catch (e) {
        replies.push({ jsonrpc: '2.0', id: msg.id, error: { code: e.rpcCode || -32603, message: e.rpcCode ? e.message : 'Internal error' } });
        if (!e.rpcCode) console.error('MCP request failed', e);
      }
    }
    if (!replies.length) return res.status(202).end();
    res.json(Array.isArray(req.body) ? replies : replies[0]);
  });
  router.use('/mcp', (err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large (15 MB at most).' } });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    next(err);
  });

  const rpcError = (code, message) => Object.assign(new Error(message), { rpcCode: code });

  async function handle(msg, req) {
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params && msg.params.protocolVersion;
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'growlyze-solutions-showcase', title: 'Growlyze Solutions Showcase', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        };
      }
      case 'ping': return {};
      case 'tools/list': return { tools: TOOLS };
      case 'tools/call': {
        const name = msg.params && msg.params.name;
        if (!TOOLS.some((t) => t.name === name)) throw rpcError(-32602, `Unknown tool: ${name}`);
        try {
          const out = await callTool(name, (msg.params && msg.params.arguments) || {}, base(req));
          return { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] };
        } catch (e) {
          if (e instanceof OpError || e.toolError) return { content: [{ type: 'text', text: e.message }], isError: true };
          throw e;
        }
      }
      default: throw rpcError(-32601, `Method not found: ${msg.method}`);
    }
  }

  // ---------- what each tool does ----------
  const fail = (message) => { throw Object.assign(new Error(message), { toolError: true }); };
  const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const text = (v) => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(text).join(' ')
    : typeof v === 'object' ? Object.keys(v).filter((k) => k !== 'type' && k !== 'file').map((k) => text(v[k])).join(' ') : String(v));

  function findCase(data, id) {
    const cs = data.cases.find((c) => c.id === id);
    if (!cs) fail(`No case study with id "${id}". Use search_case_studies to find the right id.`);
    return cs;
  }
  const summary = (data, cs, site) => ({
    id: cs.id,
    title: cs.title,
    description: cs.description,
    categories: cs.tags,
    status: data.hidden.has(cs.id) ? 'hidden' : 'shown',
    createdOnSite: Boolean(cs.isNew),
    link: `${site}/case/${cs.id}`,
  });

  async function callTool(name, a, site) {
    const data = getData();
    switch (name) {
      case 'get_content_format': return CONTENT_GUIDE;

      case 'list_categories': return {
        sections: data.groups.map((g) => ({ key: g.key, title: g.title })),
        categories: data.categories.map((c) => ({
          slug: c.slug, name: c.name, description: c.description, section: c.group,
          caseStudies: data.cases.filter((cs) => cs.tags.includes(c.slug)).length,
        })),
      };

      case 'search_case_studies': {
        const words = fold(a.query).split(/\s+/).filter(Boolean);
        const status = ['shown', 'hidden'].includes(a.status) ? a.status : 'all';
        const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 200);
        const catName = new Map(data.categories.map((c) => [c.slug, c.name]));
        const found = data.cases.filter((cs) => {
          if (a.category && !cs.tags.includes(a.category)) return false;
          if (status !== 'all' && (data.hidden.has(cs.id) ? 'hidden' : 'shown') !== status) return false;
          if (!words.length) return true;
          const hay = fold(`${cs.id} ${cs.title} ${cs.description} ${(cs.tools || []).join(' ')} ${cs.tags.map((t) => catName.get(t) || t).join(' ')} ${text(cs.content)}`);
          return words.every((w) => hay.includes(w));
        });
        const title = (cs) => fold(cs.title);
        if (words.length) found.sort((x, y) => words.filter((w) => title(y).includes(w)).length - words.filter((w) => title(x).includes(w)).length);
        return { total: found.length, showing: Math.min(found.length, limit), caseStudies: found.slice(0, limit).map((cs) => summary(data, cs, site)) };
      }

      case 'get_case_study': {
        const cs = findCase(data, a.id);
        return {
          ...summary(data, cs, site),
          editedOnSite: data.edited.has(cs.id),
          tools: cs.tools || [],
          cover: cs.cover || '',
          icon: cs.icon || '',
          content: cs.content || [],
        };
      }

      case 'create_case_study': {
        const { caseStudy } = await ops.createCase({ title: a.title, description: a.description || '', tags: a.categories, content: a.content, cover: a.cover || '', icon: a.icon || '' });
        if (a.hidden === true) await ops.setVisibility(caseStudy.id, true);
        return { created: true, id: caseStudy.id, status: a.hidden === true ? 'hidden' : 'shown', link: `${site}/case/${caseStudy.id}` };
      }

      case 'update_case_study': {
        const cs = findCase(data, a.id);
        const pick = (k, cur) => (a[k] !== undefined ? a[k] : cur);
        const changed = ['title', 'description', 'categories', 'content', 'cover', 'icon'].filter((k) => a[k] !== undefined);
        if (!changed.length) fail('Nothing to change: send at least one of title, description, categories, content, cover or icon.');
        await ops.updateCase(cs.id, {
          title: pick('title', cs.title),
          description: pick('description', cs.description || ''),
          tags: pick('categories', cs.tags),
          content: pick('content', cs.content || []),
          cover: pick('cover', cs.cover || ''),
          icon: pick('icon', cs.icon || ''),
        });
        return { saved: true, id: cs.id, changed, link: `${site}/case/${cs.id}` };
      }

      case 'set_case_study_visibility': {
        if (typeof a.visible !== 'boolean') fail('Send visible: true to show it or false to hide it.');
        const cs = findCase(data, a.id);
        await ops.setVisibility(cs.id, !a.visible);
        return { id: cs.id, status: a.visible ? 'shown' : 'hidden' };
      }

      case 'revert_case_study': {
        const cs = findCase(data, a.id);
        if (cs.isNew) fail('This case study was created on the site, so it has no original version to go back to.');
        await ops.revertCase(cs.id);
        return { reverted: true, id: cs.id, link: `${site}/case/${cs.id}` };
      }

      case 'delete_case_study': {
        if (a.confirm !== true) fail('Not deleted: ask the person to confirm, then call again with confirm: true.');
        const cs = findCase(data, a.id);
        await ops.deleteCase(cs.id);
        return { deleted: true, id: cs.id, title: cs.title };
      }

      case 'create_category': {
        const { category, group } = await ops.createCategory({
          name: a.name, description: a.description || '', icon: a.icon || '', tint: a.colour || '', logoFile: a.logo || '',
          group: a.new_section ? '' : (a.section || ''), newGroup: a.new_section || '',
        });
        return { created: true, slug: category.slug, section: category.group, newSection: group ? group.title : null, link: `${site}/tag/${category.slug}` };
      }

      case 'upload_image': {
        if (a.url) return { path: await ops.imageFromUrl(a.url) };
        if (a.base64) {
          const ext = a.type === 'jpeg' ? 'jpg' : a.type;
          if (!['png', 'jpg', 'webp', 'gif'].includes(ext)) fail('Say which type the image is: png, jpg, webp or gif.');
          const data64 = String(a.base64).replace(/^data:[^,]*,/, '');
          return { path: await ops.saveImage(Buffer.from(data64, 'base64'), ext) };
        }
        return fail('Send either url or base64.');
      }
    }
    return fail(`Unknown tool: ${name}`);
  }

  return router;
}

module.exports = { mcpRouter, TOOLS };
