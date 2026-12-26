/**
 * Protocol lab runner — the backend behind the wire view (public/labs.html).
 *
 * SECURITY, and the reason this file is shaped the way it is:
 * the browser sends a LAB ID, never a command. REGISTRY below is the only thing
 * that can ever be spawned, and an unknown id is refused. A page able to ask the
 * server to run arbitrary commands would be a remote-code-execution hole — which
 * is precisely the class of mistake the security domain of the exam is about.
 *
 * Directions are named from the server's point of view:
 *   'down' = client -> server   (what we send)
 *   'up'   = server -> client   (what comes back)
 */
const express = require('express');
const { spawn } = require('child_process');
const { connect } = require('net');
const path = require('path');
const crypto = require('crypto');

const router = express.Router();
const REPO_ROOT = path.join(__dirname, '..', '..');

const MODERN_REVISION = '2026-07-28';

/**
 * The whitelist. Nothing outside this list can be started.
 * The page lists labs in THIS order: 2025 protocol first, then 2026-07-28, easiest first in each.
 */
const REGISTRY = [
  {
    id: 'mcpa-stdio',
    name: 'Quiz bot',
    learn: 'Start here: the handshake, then every kind of request',
    origin: 'subprocess',
    upstream: null,
    // What this server actually uses that the spec is retiring. Note it is a FEATURE,
    // not a transport: stdio is current, logging notifications are deprecated.
    deprecated: ['logging capability + notifications/message (SEP-2577)'],
    transport: 'stdio',
    era: 'legacy',
    command: process.execPath,
    args: ['src/mcp/server.js'],
  },
  {
    id: 'weather-stdio',
    name: 'Weather, local program',
    learn: 'A live API, and a server that asks you back',
    origin: 'subprocess',
    upstream: 'api.weather.gov',
    transport: 'stdio',
    era: 'legacy',
    command: process.execPath,
    args: ['labs/weather-modern/build/index.js'],
  },
  {
    id: 'weather-http',
    name: 'Weather, over HTTP',
    learn: 'The same server without a handshake: compare the two',
    origin: 'localhost',
    port: 3001,
    startHint: 'cd labs/weather-modern && npm run build && npm run start:http',
    upstream: 'api.weather.gov',
    transport: 'http',
    era: 'modern',
    url: 'http://127.0.0.1:3001/mcp',
    // Started on demand when the port is free; an instance already listening is reused.
    command: process.execPath,
    args: ['labs/weather-modern/build/http.js'],
  },
  {
    // A third-party server on the public internet - the "real deployment" counterpart to
    // weather-http. Probed 2026-09-15: server/discover answers supportedVersions ["2026-07-28"],
    // and a 2025 initialize is still served (dual-era), unlike our strict lab.
    id: 'open-meteo-remote',
    name: 'Open-Meteo',
    learn: 'A real server on the internet, not ours',
    origin: 'remote',
    upstream: 'api.open-meteo.com',
    transport: 'http',
    era: 'modern',
    url: 'https://open-meteo.caseyjhand.com/mcp',
  },
  {
    id: 'oauth-http',
    name: 'OAuth sign-in',
    learn: 'A server that refuses you until you sign in',
    origin: 'localhost',
    port: 3003,
    startHint: 'cd labs/oauth-local && npm install && npm run build',
    upstream: 'api.weather.gov',
    transport: 'http',
    era: 'modern',
    url: 'http://127.0.0.1:3003/mcp',
    args: ['labs/oauth-local/build/resource-server.js'],
    // Its authorization server is a second whitelisted process, started first.
    auth: {
      port: 3004,
      issuer: 'http://127.0.0.1:3004',
      args: ['labs/oauth-local/build/authorization-server.js'],
      clientId: 'wire-view', // pre-registered at the AS with this app's callback URL
    },
  },
  {
    id: 'gmail-http',
    name: 'Gmail draft',
    learn: 'Writes real drafts: needs your Google account',
    origin: 'localhost',
    port: 3002,
    startHint: 'cd labs/gmail-draft && npm run start:http',
    upstream: 'gmail.googleapis.com',
    transport: 'http',
    era: 'modern',
    url: 'http://127.0.0.1:3002/mcp',
    command: process.execPath,
    args: ['labs/gmail-draft/build/http.js'],
  },
];

const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_LOG_ENTRIES = 500;

/** sessionId -> session */
const sessions = new Map();

function findLab(id) {
  return REGISTRY.find((lab) => lab.id === id);
}

function publicLab(lab) {
  const running = [...sessions.values()].find((s) => s.labId === lab.id && s.alive);
  return {
    id: lab.id,
    name: lab.name,
    learn: lab.learn,
    transport: lab.transport,
    era: lab.era,
    // Transport is not locality: origin says where the server process runs, upstream says
    // what *it* calls out to - the genuinely external part.
    origin: lab.origin,
    upstream: lab.upstream ?? null,
    deprecated: lab.deprecated ?? [],
    port: lab.port ?? null,
    pending: lab.pending ?? null,
    auth: Boolean(lab.auth),
    // Deliberately NOT exposing command/args: the UI has no business knowing them.
    running: Boolean(running),
    sessionId: running ? running.id : null,
  };
}

function emit(session, event) {
  const entry = { ...event, ts: Date.now() };
  session.log.push(entry);
  if (session.log.length > MAX_LOG_ENTRIES) session.log.shift();
  const payload = `data: ${JSON.stringify(entry)}\n\n`;
  for (const client of session.clients) {
    try {
      client.write(payload);
    } catch {
      session.clients.delete(client);
    }
  }
}

function validMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.jsonrpc !== '2.0') return false;
  // A request/notification needs a method; a response needs an id.
  if (typeof message.method === 'string') return true;
  return message.id !== undefined && message.id !== null;
}

function sizeOf(message) {
  return Buffer.byteLength(JSON.stringify(message), 'utf8');
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(1000, () => done(false));
  });
}

function pipeStderr(session, child) {
  child.stderr.on('data', (chunk) => {
    emit(session, { direction: 'stderr', text: chunk.toString().trimEnd() });
  });
  child.on('exit', (code) => {
    // A dead stdio child ends the session; for HTTP a failed POST reports it instead.
    if (session.transport === 'stdio') session.alive = false;
    emit(session, { direction: 'system', text: `process exited with code ${code}` });
  });
}

/**
 * The modern revision has no initialize: every request carries its own envelope.
 * A hand-written message without one is completed here, and the transcript shows the
 * message exactly as it went on the wire.
 */
function withModernEnvelope(message) {
  if (typeof message.method !== 'string') return { message, added: false };
  const params = message.params || {};
  if (params._meta && params._meta['io.modelcontextprotocol/protocolVersion']) return { message, added: false };
  return {
    added: true,
    message: {
      ...message,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN_REVISION,
          'io.modelcontextprotocol/clientInfo': { name: 'wire-view', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': { elicitation: {} },
          ...(params._meta || {}),
        },
      },
    },
  };
}

/** Headers the Streamable HTTP transport requires, derived from the body. */
function modernHeaders(message) {
  const params = message.params || {};
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': params._meta?.['io.modelcontextprotocol/protocolVersion'] || MODERN_REVISION,
    'Mcp-Method': message.method || '',
  };
  // Mcp-Name mirrors params.name (tools/call, prompts/get) or params.uri (resources/read).
  const name = typeof params.name === 'string' ? params.name : typeof params.uri === 'string' ? params.uri : null;
  if (name !== null) headers['Mcp-Name'] = name;
  return headers;
}

// ---------------------------------------------------------------- MCP Inspector
//
// The Inspector is a better general client than this page will ever be: panes for tools,
// resources and prompts, its own history, its own OAuth debugger. What it cannot do is start
// our lab servers. So we start them, then hand the Inspector our config file.
//
// It connects as ITS OWN client: its traffic appears in its history, not in our transcript.

const INSPECTOR_UI_PORT = 6274;
const INSPECTOR_CONFIG = 'labs/mcp-inspector.config.json';
// Pinned per app run, so the URL we hand out actually opens (the Inspector otherwise mints a
// random token per launch and prints it only on its own stdout).
const INSPECTOR_TOKEN = crypto.randomBytes(24).toString('hex');
let inspectorChild = null;

router.post('/inspector/start', async (req, res) => {
  const { labId } = req.body || {};

  // An HTTP lab must already listen before the Inspector can connect to it; stdio entries the
  // Inspector spawns itself.
  const lab = labId ? findLab(labId) : null;
  const notes = [];
  if (lab && lab.transport === 'http' && lab.port && !lab.pending && lab.origin !== 'remote') {
    if (!(await portInUse(lab.port))) {
      const session = { id: crypto.randomUUID(), labId: lab.id, transport: 'http', alive: true, clients: new Set(), log: [], child: null, children: [] };
      sessions.set(session.id, session);
      const processes = lab.auth ? [{ label: 'authorization server', port: lab.auth.port, args: lab.auth.args }, { label: lab.name, port: lab.port, args: lab.args }] : [{ label: lab.name, port: lab.port, args: lab.args }];
      for (const proc of processes) {
        const failure = await ensureListening(session, proc);
        if (failure) return res.status(502).json({ error: failure });
      }
      notes.push(`started ${lab.name} so the Inspector can connect to it`);
    } else {
      notes.push(`${lab.name} was already listening on :${lab.port}`);
    }
  }

  if (await portInUse(INSPECTOR_UI_PORT)) {
    const ours = Boolean(inspectorChild && inspectorChild.exitCode === null);
    return res.json({
      url: ours ? `http://127.0.0.1:${INSPECTOR_UI_PORT}/?MCP_INSPECTOR_API_TOKEN=${INSPECTOR_TOKEN}` : `http://127.0.0.1:${INSPECTOR_UI_PORT}/`,
      reused: true,
      notes: [...notes, ours ? 'reusing the Inspector this app started' : 'an Inspector was already running here - it will ask for its own session token'],
    });
  }

  // Fixed command and config: the browser never names a command, same rule as the lab whitelist.
  inspectorChild = spawn('npx', ['-y', '@modelcontextprotocol/inspector', '--config', INSPECTOR_CONFIG], {
    cwd: REPO_ROOT,
    env: { ...process.env, MCP_INSPECTOR_API_TOKEN: INSPECTOR_TOKEN, MCP_AUTO_OPEN_ENABLED: 'false', CLIENT_PORT: String(INSPECTOR_UI_PORT) },
    stdio: ['ignore', 'ignore', 'pipe'],
    shell: true, // npx is a .cmd on Windows
  });
  let stderr = '';
  inspectorChild.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const deadline = Date.now() + 90_000; // first run downloads the Inspector through npx
  while (Date.now() < deadline) {
    if (inspectorChild.exitCode !== null) {
      return res.status(502).json({ error: 'the Inspector exited: ' + (stderr.trim().split('\n').pop() || 'no output') });
    }
    if (await portInUse(INSPECTOR_UI_PORT)) {
      return res.json({
        url: `http://127.0.0.1:${INSPECTOR_UI_PORT}/?MCP_INSPECTOR_API_TOKEN=${INSPECTOR_TOKEN}`,
        reused: false,
        notes: [...notes, 'started the Inspector with ' + INSPECTOR_CONFIG],
      });
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (inspectorChild.exitCode === null) inspectorChild.kill();
  return res.status(504).json({ error: 'the Inspector did not start within 90s. Run it yourself: npx @modelcontextprotocol/inspector --config ' + INSPECTOR_CONFIG });
});

router.post('/inspector/stop', (req, res) => {
  if (inspectorChild && inspectorChild.exitCode === null) inspectorChild.kill();
  inspectorChild = null;
  res.json({ ok: true });
});

// ---------------------------------------------------------------- routes

router.get('/', (req, res) => {
  res.json({ labs: REGISTRY.map(publicLab) });
});

router.post('/:id/start', async (req, res) => {
  const lab = findLab(req.params.id);
  if (!lab) return res.status(404).json({ error: 'unknown lab id' });
  if (lab.pending) return res.status(409).json({ error: lab.name + ' is pending: ' + lab.pending });

  const existing = [...sessions.values()].find((s) => s.labId === lab.id && s.alive);
  if (existing) return res.json({ sessionId: existing.id, reused: true });

  const session = {
    id: crypto.randomUUID(),
    labId: lab.id,
    transport: lab.transport,
    alive: true,
    clients: new Set(),
    log: [],
    child: null,
  };
  sessions.set(session.id, session);

  if (lab.transport === 'stdio') {
    const child = spawn(lab.command, lab.args, { cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    session.child = child;
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (!line.trim()) continue;
        try {
          emit(session, { direction: 'up', message: JSON.parse(line) });
        } catch {
          // Not JSON: this is exactly the stdout-corruption failure case, so show it raw.
          emit(session, { direction: 'up', raw: line, note: 'stdout is not valid JSON-RPC' });
        }
      }
    });
    pipeStderr(session, child);
    return res.json({ sessionId: session.id, reused: false });
  }

  if (lab.origin === 'remote') {
    emit(session, {
      direction: 'system',
      text: `MCP endpoint: ${lab.url} (someone else's server - nothing starts here, each message is one HTTPS POST)` +
        (lab.upstream ? ` · the server itself calls ${lab.upstream}` : ''),
    });
    return res.json({ sessionId: session.id, reused: false });
  }

  // Say which URL is which: the MCP endpoint a client talks to, vs what that server calls itself.
  emit(session, {
    direction: 'system',
    text: [
      `MCP endpoint: ${lab.url} (this lab's own server)`,
      lab.auth ? `authorization server: ${lab.auth.issuer}` : null,
      lab.upstream ? `the server itself calls ${lab.upstream}` : null,
    ].filter(Boolean).join(' · '),
  });

  // An OAuth lab is two processes: its authorization server starts first.
  const processes = [{ label: lab.name, port: lab.port, args: lab.args }];
  if (lab.auth) processes.unshift({ label: 'authorization server', port: lab.auth.port, args: lab.auth.args });
  session.children = [];
  for (const proc of processes) {
    const failure = await ensureListening(session, proc);
    if (failure) {
      session.alive = false;
      for (const child of session.children) if (child.exitCode === null) child.kill();
      return res.status(502).json({ error: `${failure} ${lab.startHint || ''}`.trim() });
    }
  }
  session.child = session.children[0] || null;
  return res.json({ sessionId: session.id, reused: false });
});

router.post('/:id/send', async (req, res) => {
  const lab = findLab(req.params.id);
  if (!lab) return res.status(404).json({ error: 'unknown lab id' });

  const { sessionId, message } = req.body || {};
  const session = sessions.get(sessionId);
  if (!session || session.labId !== lab.id || !session.alive) {
    return res.status(409).json({ error: 'no live session for that lab - start it first' });
  }
  if (!validMessage(message)) {
    return res.status(400).json({ error: 'not a JSON-RPC message (needs jsonrpc:"2.0" plus a method or an id)' });
  }
  if (sizeOf(message) > MAX_MESSAGE_BYTES) {
    return res.status(413).json({ error: 'message too large' });
  }

  if (lab.transport === 'stdio') {
    if (!session.child || session.child.exitCode !== null) {
      return res.status(409).json({ error: 'the stdio process is not running' });
    }
    emit(session, { direction: 'down', message });
    session.child.stdin.write(JSON.stringify(message) + '\n');
    return res.json({ ok: true });
  }

  // HTTP lab: one POST per message, shaped as the modern revision requires.
  const { message: sent, added } = withModernEnvelope(message);
  const headers = modernHeaders(sent);
  if (session.oauth && session.oauth.token) headers.authorization = `Bearer ${session.oauth.token}`;
  // The HTTP details come after the message they carried; `about` is its id (null: a notification).
  const about = sent.id ?? null;
  emit(session, { direction: 'down', message: sent });
  if (added) {
    emit(session, { direction: 'system', about, text: 'added the per-request _meta envelope - the modern era has no initialize, every request carries it' });
  }
  emit(session, {
    direction: 'system',
    about,
    text: `POST ${lab.url}  ` + ['MCP-Protocol-Version', 'Mcp-Method', 'Mcp-Name']
      .filter((key) => headers[key] !== undefined)
      .map((key) => `${key}: ${headers[key]}`)
      .join(' · ') +
      (lab.auth ? (headers.authorization ? ` · Authorization: Bearer ${redactToken(session.oauth.token)}` : ' · (no Authorization header)') : ''),
  });

  try {
    const response = await fetch(lab.url, { method: 'POST', headers, body: JSON.stringify(sent) });
    const text = await response.text();
    emit(session, {
      direction: 'system',
      about,
      text: response.status === 202
        ? 'HTTP 202 Accepted - no body: a notification gets no JSON-RPC reply'
        : `HTTP ${response.status} ${response.headers.get('content-type') || ''}`.trim(),
    });
    const challenge = response.headers.get('www-authenticate');
    if (challenge) {
      emit(session, { direction: 'http', about, text: `WWW-Authenticate: ${challenge}` });
      if (session.oauth) session.oauth.lastChallenge = challenge;
      else if (lab.auth) session.oauth = { token: null, grantedScopes: [], lastChallenge: challenge, prm: null, asMetadata: null, lastFlow: null, lastCode: null };
    }
    for (const line of text.split('\n')) {
      const payload = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
      if (!payload || line.startsWith('event:') || line.startsWith('id:')) continue;
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        emit(session, { direction: 'up', raw: payload, replyTo: sent.id ?? null });
        continue;
      }
      if (parsed && parsed.jsonrpc === '2.0') {
        emit(session, { direction: 'up', message: parsed });
      } else {
        // Not JSON-RPC: the HTTP layer answered before MCP ran (an OAuth 401/403 body, for one).
        emit(session, {
          direction: 'http',
          text: `← HTTP ${response.status}${parsed && parsed.error ? ' ' + parsed.error : ''} - refused before MCP ran, so there is no JSON-RPC reply`,
          body: parsed,
          replyTo: sent.id ?? null,
          status: response.status,
        });
      }
    }
    return res.json({ ok: true, status: response.status });
  } catch (error) {
    emit(session, { direction: 'system', about, text: `request failed: ${error.message}` });
    return res.status(502).json({
      error:
        'could not reach the local MCP endpoint ' + lab.url + ': ' + error.message +
        (lab.startHint ? ' - start it with: ' + lab.startHint : ''),
    });
  }
});

router.get('/:id/events', (req, res) => {
  const session = sessions.get(req.query.sessionId);
  if (!session || session.labId !== req.params.id) {
    return res.status(404).json({ error: 'unknown session' });
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  for (const entry of session.log) res.write(`data: ${JSON.stringify(entry)}\n\n`);

  session.clients.add(res);
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  req.on('close', () => {
    clearInterval(heartbeat);
    session.clients.delete(res);
  });
});

router.post('/:id/stop', (req, res) => {
  const session = sessions.get((req.body || {}).sessionId);
  if (!session) return res.status(404).json({ error: 'unknown session' });
  session.alive = false;
  if (session.child && session.child.exitCode === null) session.child.kill();
  for (const child of session.children || []) if (child.exitCode === null) child.kill();
  emit(session, { direction: 'system', text: 'session stopped' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- processes + OAuth client
//
// For a lab with `auth`, the web app plays the MCP CLIENT's OAuth role one step at a time, so
// every HTTP exchange lands in the transcript. The authorize step needs a real browser: the
// page opens the consent URL, and the authorization server redirects back to
// /api/labs/oauth/callback below.

/** Start one whitelisted process on its port, or reuse what already listens there. */
async function ensureListening(session, proc) {
  if (await portInUse(proc.port)) {
    emit(session, { direction: 'system', text: `port ${proc.port} already listening - reusing that ${proc.label}` });
    return null;
  }
  // PORT must be the lab's own: the web app's PORT is in our environment and would be inherited.
  const child = spawn(process.execPath, proc.args, {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(proc.port) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  session.children.push(child);
  pipeStderr(session, child);
  emit(session, { direction: 'system', text: `started ${proc.label} on :${proc.port} (pid ${child.pid}); stopped with the session` });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    if (await portInUse(proc.port)) return null;
    await new Promise((r) => setTimeout(r, 150));
  }
  if (child.exitCode === null) child.kill();
  return `${proc.label} did not start listening on port ${proc.port}. Is it built?`;
}

/** state -> the pending authorization, so the callback finds its session and refuses strangers. */
const pendingAuthorizations = new Map();
/** A second MCP server the lab's AS issues tokens for - used only to reproduce the audience failure. */
const OTHER_RESOURCE_URL = 'http://127.0.0.1:3999/mcp';

const base64url = (buffer) => buffer.toString('base64url');
const redactToken = (token) => (token ? `${token.slice(0, 12)}…(${token.length} chars)` : token);
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function challengeParam(challenge, name) {
  const match = (challenge || '').match(new RegExp(`${name}="([^"]*)"`));
  return match ? match[1] : null;
}

/** One HTTP exchange, with both halves in the transcript (tokens redacted). */
async function httpExchange(session, label, url, init = {}) {
  const method = init.method || 'GET';
  emit(session, { direction: 'http', text: `→ ${label}: ${method} ${url}`, body: init.shown });
  const response = await fetch(url, { method, headers: init.headers, body: init.body, redirect: 'manual' });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const shown = json && json.access_token ? { ...json, access_token: redactToken(json.access_token) } : json ?? text.slice(0, 500);
  emit(session, { direction: 'http', text: `← ${label}: HTTP ${response.status}${json && json.error ? ' ' + json.error : ''}`, body: shown });
  return { status: response.status, json, text };
}

function oauthContext(req, res) {
  const lab = findLab(req.params.id);
  const session = sessions.get((req.body || {}).sessionId);
  if (!lab || !lab.auth) {
    res.status(404).json({ error: 'not an OAuth lab' });
    return null;
  }
  if (!session || session.labId !== lab.id || !session.alive) {
    res.status(409).json({ error: 'no live session for that lab - start it first' });
    return null;
  }
  session.oauth = session.oauth || { token: null, grantedScopes: [], lastChallenge: null, prm: null, asMetadata: null, lastFlow: null, lastCode: null };
  return { lab, session };
}

function wellKnownMetadataUrl(resourceUrl) {
  const url = new URL(resourceUrl);
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname === '/' ? '' : url.pathname}`;
}

async function readResourceMetadata(lab, session) {
  const fromChallenge = challengeParam(session.oauth.lastChallenge, 'resource_metadata');
  if (!fromChallenge) emit(session, { direction: 'system', text: 'no 401 challenge seen yet - using the RFC 9728 well-known URL for ' + lab.url });
  const reply = await httpExchange(session, 'protected resource metadata (RFC 9728)', fromChallenge || wellKnownMetadataUrl(lab.url));
  if (reply.status === 200 && reply.json) session.oauth.prm = reply.json;
  return reply;
}

async function readAuthorizationServerMetadata(lab, session) {
  if (!session.oauth.prm) await readResourceMetadata(lab, session);
  const servers = (session.oauth.prm && session.oauth.prm.authorization_servers) || [];
  const issuer = servers[0] || lab.auth.issuer;
  const reply = await httpExchange(session, 'authorization server metadata (RFC 8414)', `${issuer}/.well-known/oauth-authorization-server`);
  if (reply.status === 200 && reply.json) session.oauth.asMetadata = reply.json;
  return reply;
}

function tokenRequest(session, flow, label, code, verifier) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: flow.redirectUri,
    client_id: flow.clientId,
    code_verifier: verifier,
    resource: flow.resource,
  });
  return httpExchange(session, label, flow.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    shown: { ...Object.fromEntries(form), code: code.slice(0, 8) + '…', code_verifier: verifier.slice(0, 8) + '…' },
  });
}

router.post('/:id/oauth/:step', async (req, res) => {
  const context = oauthContext(req, res);
  if (!context) return;
  const { lab, session } = context;
  const options = (req.body || {}).options || {};
  const oauth = session.oauth;

  try {
    switch (req.params.step) {
      case 'resource-metadata': {
        const reply = await readResourceMetadata(lab, session);
        return res.json({ ok: reply.status === 200 });
      }
      case 'as-metadata': {
        const reply = await readAuthorizationServerMetadata(lab, session);
        return res.json({ ok: reply.status === 200 });
      }
      case 'authorize': {
        if (!oauth.asMetadata) await readAuthorizationServerMetadata(lab, session);
        const meta = oauth.asMetadata;
        if (!meta) return res.status(502).json({ error: 'could not read the authorization server metadata' });

        // Scope selection, in the spec's priority: the challenge's scope, else scopes_supported.
        // Step-up keeps what was already granted (the union), so no permission is lost.
        const challenged = (challengeParam(oauth.lastChallenge, 'scope') || '').split(' ').filter(Boolean);
        const baseline = challenged.length > 0 ? challenged : (oauth.prm && oauth.prm.scopes_supported) || [];
        const scopes = [...new Set([...oauth.grantedScopes, ...baseline])];

        const verifier = base64url(crypto.randomBytes(32));
        const codeChallenge = base64url(crypto.createHash('sha256').update(verifier).digest());
        const state = base64url(crypto.randomBytes(16));
        const redirectUri = `${req.protocol}://${req.get('host')}/api/labs/oauth/callback`;
        const resource = options.variant === 'other-audience' ? OTHER_RESOURCE_URL : lab.url;

        const authorizeUrl = new URL(meta.authorization_endpoint);
        const params = {
          response_type: 'code',
          client_id: lab.auth.clientId,
          redirect_uri: redirectUri,
          scope: scopes.join(' '),
          state,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          resource,
        };
        for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, value);

        pendingAuthorizations.set(state, {
          sessionId: session.id,
          verifier,
          variant: options.variant || 'normal',
          expectedIssuer: meta.issuer, // recorded BEFORE redirecting (RFC 9207)
          issParameterSupported: meta.authorization_response_iss_parameter_supported === true,
          redirectUri,
          resource,
          tokenEndpoint: meta.token_endpoint,
          clientId: lab.auth.clientId,
        });
        const variant = options.variant && options.variant !== 'normal' ? ` [variant: ${options.variant}]` : '';
        emit(session, {
          direction: 'http',
          text: `→ authorization request, opened in a browser tab${variant}`,
          body: { url: authorizeUrl.origin + authorizeUrl.pathname, ...params, code_verifier: '(kept by the client - only its hash travels)' },
        });
        return res.json({ authorizeUrl: authorizeUrl.href });
      }
      case 'replay-code': {
        if (!oauth.lastFlow || !oauth.lastCode) return res.status(409).json({ error: 'no authorization code used yet - run step ③ first' });
        await tokenRequest(session, oauth.lastFlow, 'token request REPLAYING the last code', oauth.lastCode, oauth.lastFlow.verifier);
        return res.json({ ok: true });
      }
      case 'tamper-token': {
        if (!oauth.token) return res.status(409).json({ error: 'no token yet - run step ③ first' });
        const [header, payload, signature] = oauth.token.split('.');
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
        claims.scope = 'weather:read weather:alerts';
        claims.exp += 86400; // always a real change, even when the token already carried both scopes
        oauth.token = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
        emit(session, { direction: 'system', text: 'token payload edited to claim "weather:read weather:alerts" and a day-longer expiry - the signature was NOT recomputed' });
        return res.json({ ok: true });
      }
      case 'forget-token': {
        oauth.token = null;
        oauth.grantedScopes = [];
        oauth.lastChallenge = null;
        emit(session, { direction: 'system', text: 'token forgotten - the next request carries no Authorization header' });
        return res.json({ ok: true });
      }
      default:
        return res.status(404).json({ error: 'unknown OAuth step' });
    }
  } catch (error) {
    emit(session, { direction: 'system', text: `OAuth step failed: ${error.message}` });
    return res.status(502).json({ error: error.message });
  }
});

function callbackPage(title, text, closeSoon) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f6f6;padding:48px 16px;color:#1f2a2a}main{max-width:480px;margin:auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 4px 18px rgba(0,0,0,.08)}</style>
</head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main>${closeSoon ? '<script>setTimeout(() => window.close(), 1500)</script>' : ''}</body></html>`;
}

router.get('/oauth/callback', async (req, res) => {
  const { state, code, error, error_description: description, iss } = req.query;
  const flow = pendingAuthorizations.get(String(state || ''));
  pendingAuthorizations.delete(String(state || ''));
  if (!flow) {
    return res.status(400).send(callbackPage('Unknown state', 'This redirect does not match an authorization request started from the Protocol Lab, so it is refused - that is the CSRF protection state provides. It also happens innocently when the app restarted between step 3 and your approval: the pending request lives in memory only. Start step 3 again.'));
  }
  const session = sessions.get(flow.sessionId);
  if (!session || !session.oauth) return res.status(410).send(callbackPage('Session gone', 'The lab session that started this request has ended.'));

  emit(session, {
    direction: 'http',
    text: `← redirect back to the client: ${code ? 'code' : 'error=' + error}, state matches, iss=${iss || '(absent)'}`,
    body: { ...req.query, ...(code ? { code: String(code).slice(0, 8) + '…' } : {}) },
  });

  // RFC 9207: compare iss with the issuer recorded before redirecting - catches authorization server mix-up.
  if (iss ? iss !== flow.expectedIssuer : flow.issParameterSupported) {
    emit(session, { direction: 'system', text: `iss check FAILED: expected ${flow.expectedIssuer}, got ${iss || '(absent)'} - the code is not used` });
    return res.status(400).send(callbackPage('Issuer mismatch', 'The response did not come from the expected authorization server.'));
  }
  if (error) {
    emit(session, { direction: 'system', text: `authorization not granted: ${error}${description ? ' - ' + description : ''}` });
    return res.send(callbackPage('Authorization not granted', `${error}: ${description || ''}`));
  }

  let verifier = flow.verifier;
  if (flow.variant === 'bad-verifier') {
    verifier = base64url(crypto.randomBytes(32));
    emit(session, { direction: 'system', text: 'variant: sending a code_verifier that does not hash to the code_challenge' });
  }
  const reply = await tokenRequest(session, flow, 'token request (code + PKCE code_verifier)', String(code), verifier);
  session.oauth.lastFlow = flow;
  session.oauth.lastCode = String(code);

  if (reply.status !== 200 || !reply.json || !reply.json.access_token) {
    const reason = reply.json ? `${reply.json.error}: ${reply.json.error_description || ''}` : `HTTP ${reply.status}`;
    return res.status(400).send(callbackPage('Token request refused', reason));
  }

  session.oauth.token = reply.json.access_token;
  session.oauth.grantedScopes = String(reply.json.scope || '').split(' ').filter(Boolean);
  session.oauth.lastChallenge = null;
  let claims = null;
  try {
    claims = JSON.parse(Buffer.from(reply.json.access_token.split('.')[1], 'base64url').toString());
  } catch {
    /* opaque token */
  }
  emit(session, {
    direction: 'http',
    text: `token stored - MCP requests now carry Authorization: Bearer (scope: ${reply.json.scope})`,
    body: { decoded_claims: claims, note: 'decoded for display only - the resource server verifies the signature, issuer, audience and expiry' },
  });
  res.send(callbackPage('Token received', 'Close this tab and go back to the Protocol Lab - the next MCP request carries the token.', true));
});

// Lab processes are children of the web app: they must not outlive it.
process.on('exit', () => {
  if (inspectorChild && inspectorChild.exitCode === null) inspectorChild.kill();
  for (const session of sessions.values()) {
    if (session.child && session.child.exitCode === null) session.child.kill();
    for (const child of session.children || []) if (child.exitCode === null) child.kill();
  }
});

module.exports = router;
