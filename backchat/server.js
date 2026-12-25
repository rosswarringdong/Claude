'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Room, GameError } = require('./game');

const PORT = Number(process.env.PORT) || 3000;
const SPEED = Number(process.env.SPEED) || 1; // testing only: SPEED=5 runs timers five times faster
const PUBLIC = path.join(__dirname, 'public');
const MAX_ROOMS = 500;
const EMPTY_ROOM_MS = 10 * 60 * 1000;

// ---------- static files: loaded once, so there are no paths to escape from ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
const files = new Map();
const load = (url, file) => files.set(url, { body: fs.readFileSync(file), type: TYPES[path.extname(file)] || 'application/octet-stream' });
for (const f of fs.readdirSync(PUBLIC, { recursive: true, withFileTypes: true })) {
  if (!f.isFile()) continue;
  const full = path.join(f.parentPath, f.name);
  load('/' + path.relative(PUBLIC, full).split(path.sep).join('/'), full);
}
load('/qrcode.js', path.join(path.dirname(require.resolve('qrcode-generator')), 'qrcode.js'));

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  // "/", and "/ABCD" for join links, both serve the app.
  const file = files.get(url === '/' || /^\/[a-z]{4}$/i.test(url) ? '/index.html' : url);
  if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Nothing perched here.'); }
  res.writeHead(200, {
    'Content-Type': file.type,
    'Cache-Control': file.type === 'font/woff2' ? 'public, max-age=604800' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
  });
  res.end(req.method === 'HEAD' ? undefined : file.body);
});

// ---------- rooms ----------
const rooms = new Map();
const sockets = new Map(); // person id -> socket

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so codes can't spell anything regrettable
function newCode() {
  for (;;) {
    const code = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
    if (!rooms.has(code)) return code;
  }
}
const send = (ws, data) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(data)); };

const dirty = new Set();
function onChange(room) {
  // Several changes can happen in one tick; send each person only the final picture.
  if (dirty.has(room)) return;
  dirty.add(room);
  setImmediate(() => {
    dirty.delete(room);
    for (const p of room.people) if (p.connected) send(sockets.get(p.id), room.view(p.id));
  });
}

function seat(ws, room, person) {
  const old = sockets.get(person.id);
  if (old && old !== ws) { old.person = null; old.close(4001, 'Opened somewhere else'); }
  ws.room = room;
  ws.person = person.id;
  sockets.set(person.id, ws);
  send(ws, { type: 'seated', code: room.code, token: person.token });
  send(ws, room.view(person.id));
}

function handle(ws, msg) {
  if (msg.type === 'create' || msg.type === 'join' || msg.type === 'rejoin') {
    if (ws.person) return;
    let room;
    if (msg.type === 'create') {
      if (rooms.size >= MAX_ROOMS) throw new GameError('The server is full right now. Try again shortly.');
      room = new Room(newCode(), { onChange, speed: SPEED });
      const person = room.join({ name: msg.name, screen: msg.screen === true }); // throws before the room is stored
      rooms.set(room.code, room);
      return seat(ws, room, person);
    }
    room = rooms.get(String(msg.code || '').toUpperCase());
    if (msg.type === 'rejoin') {
      const person = room?.rejoin(String(msg.token));
      return person ? seat(ws, room, person) : send(ws, { type: 'gone' });
    }
    if (!room) throw new GameError('No game with that code. Check the four letters.');
    return seat(ws, room, room.join({ name: msg.name, screen: msg.screen === true }));
  }
  if (!ws.person) return;
  const { room, person } = ws;
  if (msg.type === 'leave') {
    sockets.delete(person);
    ws.person = null;
    return room.remove(person);
  }
  if (msg.type === 'kick' && typeof msg.id === 'string') {
    room.act(person, msg);
    if (!room.find(msg.id)) {
      const target = sockets.get(msg.id);
      sockets.delete(msg.id);
      if (target && target.room === room) { target.person = null; send(target, { type: 'gone', kicked: true }); }
    }
    return;
  }
  room.act(person, msg);
}

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', (ws) => {
  ws.alive = true;
  ws.budget = 40;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    if (--ws.budget < 0) return ws.close(4008, 'Too chatty');
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') return send(ws, { type: 'pong' });
    try { handle(ws, msg); } catch (err) {
      if (!(err instanceof GameError)) console.error(err);
      send(ws, { type: 'error', message: err instanceof GameError ? err.message : 'Something went wrong there. Try again.' });
    }
  });
  ws.on('close', () => {
    if (!ws.person || sockets.get(ws.person) !== ws) return;
    sockets.delete(ws.person);
    ws.room.disconnect(ws.person);
  });
});

setInterval(() => { for (const ws of wss.clients) ws.budget = Math.min(40, ws.budget + 10); }, 1000).unref();
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
  for (const [code, room] of rooms) {
    if (!room.people.some((p) => p.connected) && Date.now() - room.touched > EMPTY_ROOM_MS) { room.destroy(); rooms.delete(code); }
  }
}, 20000).unref();

server.listen(PORT, () => {
  console.log(`Backchat is up: http://localhost:${PORT}`);
  if (!process.env.RENDER) {
    for (const nets of Object.values(os.networkInterfaces())) for (const n of nets) {
      if (n.family === 'IPv4' && !n.internal) console.log(`Same wifi:        http://${n.address}:${PORT}`);
    }
  }
});
