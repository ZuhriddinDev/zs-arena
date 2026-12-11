const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, game: 'NEXUS ARENA PRO', rooms: rooms.size }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const rooms = new Map();
let nextId = 1;

function broadcast(roomCode, payload, excludeWs = null) {
  const set = rooms.get(roomCode);
  if (!set) return;
  const raw = JSON.stringify(payload);
  for (const client of set) {
    if (client !== excludeWs && client.readyState === 1) {
      client.send(raw);
    }
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const roomCode = (url.searchParams.get('room') || 'LOBBY').toUpperCase().slice(0, 8);
  const id = `P${nextId++}`;
  ws.clientId = id;
  ws.roomCode = roomCode;

  if (!rooms.has(roomCode)) rooms.set(roomCode, new Set());
  const set = rooms.get(roomCode);
  set.add(ws);

  ws.send(JSON.stringify({ type: 'welcome', id, room: roomCode, count: set.size }));
  broadcast(roomCode, { type: 'roster', room: roomCode, count: set.size }, ws);

  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    msg.id = id;
    if (msg.type === 'state' || msg.type === 'start' || msg.type === 'join' || msg.type === 'ping') {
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

server.listen(PORT, () => {
  console.log(`NEXUS ARENA PRO server listening on port ${PORT}`);
});
