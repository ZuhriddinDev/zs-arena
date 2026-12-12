const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const OWNER_EMAIL = 'szuhriddin39@gmail.com';
const DATA_DIR = path.join(__dirname, 'data');
const LB_FILE = path.join(DATA_DIR, 'leaderboard.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
let leaderboard = [];
const bannedUids = new Set();
try {
  if (fs.existsSync(LB_FILE)) leaderboard = JSON.parse(fs.readFileSync(LB_FILE, 'utf8'));
} catch { leaderboard = []; }

function saveLb() {
  try { fs.writeFileSync(LB_FILE, JSON.stringify(leaderboard.slice(0, 50), null, 2)); } catch {}
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => res.json({ ok: true, game: 'ZS ARENA', studio: 'ZS GAMES', rooms: rooms.size, players: wss.clients.size }));
app.get('/api/config', (_req, res) => res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' }));

app.post('/api/auth/google', (req, res) => {
  try {
    const cred = String(req.body.credential || '');
    const parts = cred.split('.');
    if (parts.length !== 3) return res.status(400).json({ ok: false });
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload.email) return res.status(400).json({ ok: false });
    res.json({ ok: true, email: payload.email.toLowerCase(), name: payload.name || payload.email.split('@')[0], isOwner: payload.email.toLowerCase() === OWNER_EMAIL });
  } catch { res.status(400).json({ ok: false }); }
});

app.get('/api/leaderboard', (_req, res) => {
  res.json(leaderboard.slice().sort((a, b) => b.rp - a.rp).slice(0, 20));
});

app.post('/api/leaderboard', (req, res) => {
  const { uid, name, email, rp, win, mvp } = req.body || {};
  if (!name) return res.status(400).json({ ok: false });
  const key = (uid || email || name).toLowerCase();
  let row = leaderboard.find(r => (r.uid || r.email || r.name).toLowerCase() === key);
  if (!row) { row = { uid: uid || '', name: String(name).slice(0, 20), email: email || '', rp: 100, wins: 0, mvp: 0 }; leaderboard.push(row); }
  row.name = String(name).slice(0, 20);
  if (typeof rp === 'number') row.rp = Math.max(0, Math.round(rp));
  if (win) row.wins = (row.wins || 0) + 1;
  if (mvp) row.mvp = (row.mvp || 0) + 1;
  leaderboard.sort((a, b) => b.rp - a.rp);
  saveLb();
  res.json({ ok: true });
});

app.get('/api/admin/overview', (req, res) => {
  if (String(req.query.email || '').toLowerCase() !== OWNER_EMAIL) return res.status(403).json({ error: 'Forbidden' });
  res.json({ ok: true, rooms: rooms.size, players: wss.clients.size, lbCount: leaderboard.length, banned: bannedUids.size });
});

app.post('/api/admin/broadcast', (req, res) => {
  const { email, text } = req.body || {};
  if (String(email || '').toLowerCase() !== OWNER_EMAIL) return res.status(403).json({ error: 'Forbidden' });
  const raw = JSON.stringify({ type: 'broadcast', text: String(text || '').slice(0, 140) });
  for (const c of wss.clients) if (c.readyState === 1) c.send(raw);
  res.json({ ok: true });
});

app.post('/api/admin/grant', (req, res) => {
  const { email, uid, amount } = req.body || {};
  if (String(email || '').toLowerCase() !== OWNER_EMAIL) return res.status(403).json({ error: 'Forbidden' });
  const raw = JSON.stringify({ type: 'grant', uid: String(uid || '').toUpperCase(), amount: Number(amount) || 0 });
  for (const c of wss.clients) if (c.readyState === 1) c.send(raw);
  res.json({ ok: true });
});

app.post('/api/admin/ban', (req, res) => {
  const { email, uid } = req.body || {};
  if (String(email || '').toLowerCase() !== OWNER_EMAIL) return res.status(403).json({ error: 'Forbidden' });
  const target = String(uid || '').toUpperCase();
  if (target) bannedUids.add(target);
  for (const c of wss.clients) if (c.uid === target) try { c.close(4003, 'Banned'); } catch {}
  res.json({ ok: true });
});

app.post('/api/admin/reset-lb', (req, res) => {
  if (String((req.body && req.body.email) || '').toLowerCase() !== OWNER_EMAIL) return res.status(403).json({ error: 'Forbidden' });
  leaderboard = [];
  saveLb();
  res.json({ ok: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const rooms = new Map();
let nextId = 1;

function broadcast(roomCode, payload, excludeWs = null) {
  const set = rooms.get(roomCode);
  if (!set) return;
  const raw = JSON.stringify(payload);
  for (const client of set) {
    if (client !== excludeWs && client.readyState === 1) client.send(raw);
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const roomCode = (url.searchParams.get('room') || 'LOBBY').toUpperCase().slice(0, 8);
  const uid = (url.searchParams.get('uid') || '').toUpperCase().slice(0, 12);
  if (uid && bannedUids.has(uid)) { ws.close(4003, 'Banned'); return; }
  const id = `P${nextId++}`;
  ws.clientId = id;
  ws.uid = uid;
  ws.roomCode = roomCode;
  ws.ready = false;

  if (!rooms.has(roomCode)) rooms.set(roomCode, new Set());
  const set = rooms.get(roomCode);
  set.add(ws);

  ws.send(JSON.stringify({ type: 'welcome', id, room: roomCode, count: set.size }));
  broadcast(roomCode, { type: 'roster', room: roomCode, count: set.size }, ws);

  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    msg.id = id;
    if (msg.type === 'draft') {
      ws.ready = !!msg.ready;
      const allReady = set.size >= 2 && [...set].every(c => c.ready);
      broadcast(roomCode, { type: 'draft', bans: msg.bans || [], allReady });
      return;
    }
    if (['state', 'start', 'join', 'ping', 'chat', 'emote', 'skill', 'hit', 'pad', 'padState'].includes(msg.type)) {
      broadcast(roomCode, msg, ws);
    }
  });

  ws.on('close', () => {
    const s = rooms.get(roomCode);
    if (!s) return;
    s.delete(ws);
    if (s.size === 0) rooms.delete(roomCode);
    else broadcast(roomCode, { type: 'roster', room: roomCode, count: s.size });
  });
});

server.listen(PORT, () => console.log(`ZS ARENA (ZS GAMES) server listening on port ${PORT}`));
