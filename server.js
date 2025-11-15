
// server.js - Extended prototype with roles, kick/ban, multi-peer signaling, Docker-ready env
require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');
const bcrypt = require('bcrypt');
const session = require('express-session');
const multer = require('multer');
const fs = require('fs');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const PORT = process.env.PORT || 3000;
const OPENAI_KEY = process.env.OPENAI_API_KEY || "";
const TURN_HOST = process.env.TURN_HOST || 'turn';
const TURN_PORT = process.env.TURN_PORT || 3478;
const TURN_USER = process.env.TURN_USER || 'turnuser';
const TURN_PASS = process.env.TURN_PASS || 'turnpass';

// DB (sqlite)
const db = new Database(process.env.DB_PATH || 'chat.sqlite');
db.pragma('journal_mode = WAL');

db.prepare(`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT, email TEXT UNIQUE, password_hash TEXT, role TEXT DEFAULT 'member', created_at INTEGER
)`).run();

db.prepare(`CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT, created_at INTEGER
)`).run();

db.prepare(`CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, room_id TEXT, user_id TEXT, user_name TEXT, text TEXT, attachments TEXT, timestamp INTEGER, edited INTEGER DEFAULT 0, reply_to TEXT
)`).run();

// sessions
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(require('cookie-parser')());
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change',
  resave: false, saveUninitialized: false,
  cookie: { maxAge: 1000*60*60*24 }
}));

// uploads
const upload = multer({ dest: path.join(__dirname,'uploads'), limits: { fileSize: 40*1024*1024 } });
app.use('/uploads', express.static(path.join(__dirname,'uploads')));
app.use(express.static('public'));

// helper: get user from session
function getSessionUser(req){
  if(!req.session.userId) return null;
  return db.prepare('SELECT id,name,role FROM users WHERE id = ?').get(req.session.userId);
}

// auth
app.post('/api/register', async (req,res)=>{
  const { name, email, password } = req.body;
  if(!email || !password) return res.status(400).json({ error:'Missing' });
  const id = uuidv4();
  const hash = await bcrypt.hash(password, 10);
  try {
    db.prepare('INSERT INTO users (id,name,email,password_hash,created_at) VALUES (?,?,?,?,?)').run(id, name||email.split('@')[0], email, hash, Date.now());
    req.session.userId = id;
    return res.json({ ok:true, id, name: name||email.split('@')[0] });
  } catch (e) {
    return res.status(400).json({ error: 'Email used' });
  }
});

app.post('/api/login', async (req,res)=>{
  const { email, password } = req.body;
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if(!row) return res.status(401).json({ error: 'Invalid' });
  const ok = await bcrypt.compare(password, row.password_hash);
  if(!ok) return res.status(401).json({ error: 'Invalid' });
  req.session.userId = row.id;
  res.json({ ok:true, id:row.id, name:row.name, role: row.role });
});

app.post('/api/logout', (req,res)=> { req.session.destroy(()=>res.json({ok:true})); });

app.get('/api/me', (req,res)=> {
  const u = getSessionUser(req);
  res.json({ user: u });
});

// rooms
app.post('/api/rooms', (req,res)=>{
  const id = uuidv4().slice(0,8);
  db.prepare('INSERT INTO rooms (id,name,created_at) VALUES (?,?,?)').run(id, req.body.name||id, Date.now());
  res.json({ id });
});

app.get('/api/rooms/:id', (req,res)=>{
  const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(req.params.id);
  if(!room) return res.status(404).json({ error: 'No room' });
  const messages = db.prepare('SELECT * FROM messages WHERE room_id = ? ORDER BY timestamp ASC').all(req.params.id);
  res.json({ room, messages });
});

// upload
app.post('/api/upload', upload.single('file'), (req,res)=>{
  if(!req.file) return res.status(400).json({ error:'No file' });
  res.json({ url: '/uploads/' + path.basename(req.file.path), originalname: req.file.originalname });
});

// ai
app.post('/api/ai', async (req,res)=>{
  const { prompt } = req.body;
  if(!prompt) return res.status(400).json({ error:'Missing' });
  if(!OPENAI_KEY) return res.json({ reply: `AI mock: ${prompt.slice(0,120)} (set OPENAI_API_KEY)` });
  try {
    const payload = { model: 'gpt-4o-mini', messages:[{role:'system',content:'You are a helpful assistant.'},{role:'user',content:prompt}], max_tokens:400 };
    const r = await axios.post('https://api.openai.com/v1/chat/completions', payload, { headers: { Authorization: `Bearer ${OPENAI_KEY}` }});
    const reply = r.data?.choices?.[0]?.message?.content || '(no reply)';
    res.json({ reply });
  } catch (e) {
    console.error(e?.message || e);
    res.status(500).json({ error:'AI error' });
  }
});

// admin actions: promote/demote, kick, ban
app.post('/api/rooms/:id/role', (req,res)=>{
  const user = getSessionUser(req);
  if(!user) return res.status(401).json({ error:'Auth' });
  // only allow if user is 'admin' in users table
  if(user.role !== 'admin') return res.status(403).json({ error:'Forbidden' });
  const { targetId, role } = req.body;
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, targetId);
  res.json({ ok:true });
});

app.post('/api/rooms/:id/action', (req,res)=>{
  const user = getSessionUser(req);
  if(!user) return res.status(401).json({ error:'Auth' });
  if(user.role !== 'admin' && user.role !== 'moderator') return res.status(403).json({ error:'Forbidden' });
  const { action, targetId } = req.body;
  // store bans in simple file (for demo)
  if(action === 'kick' || action === 'ban') {
    // notify via socket.io
    io.to(req.params.id).emit('adminAction', { action, targetId });
    return res.json({ ok:true });
  }
  res.json({ ok:false });
});

// Socket.IO: keep mapping of rooms -> {users: {userId: {socketId,name,role}}}
const ROOMS = {};

io.on('connection', socket => {
  console.log('socket', socket.id);

  socket.on('join', ({ roomId, userId, name, isAdmin })=>{
    if(!roomId) roomId = 'lobby';
    socket.join(roomId);
    ROOMS[roomId] = ROOMS[roomId] || { users: {} };
    // fetch role from DB if exists
    let role = 'member';
    try {
      const row = db.prepare('SELECT role FROM users WHERE id = ?').get(userId);
      if(row) role = row.role || 'member';
    } catch(e){}
    ROOMS[roomId].users[userId] = { socketId: socket.id, name: name || userId, role, userId };
    // send list of peers to this socket
    const others = Object.values(ROOMS[roomId].users).filter(u=>u.socketId !== socket.id);
    socket.emit('peers', others.map(o=>({ socketId: o.socketId, userId: o.userId, name: o.name, role: o.role })));
    // notify others of new peer
    socket.to(roomId).emit('peer-joined', { socketId: socket.id, userId, name: name||userId, role });
    // presence
    io.to(roomId).emit('presence', Object.values(ROOMS[roomId].users).map(u=>({ name:u.name, online:true, role:u.role })));
    // send history
    const msgs = db.prepare('SELECT * FROM messages WHERE room_id = ? ORDER BY timestamp ASC').all(roomId);
    socket.emit('init', msgs);
  });

  // sendMessage persists
  socket.on('sendMessage', (msg) => {
    const id = msg.id || uuidv4();
    db.prepare('INSERT INTO messages (id,room_id,user_id,user_name,text,attachments,timestamp,edited,reply_to) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, msg.roomId, msg.userId, msg.name, msg.text || '', msg.attachments || null, msg.timestamp || Date.now(), msg.edited?1:0, msg.replyTo || null);
    io.to(msg.roomId).emit('message', { id, roomId: msg.roomId, userId: msg.userId, name: msg.name, text: msg.text, attachments: msg.attachments, timestamp: Date.now(), edited:false, replyTo: msg.replyTo || null });
  });

  socket.on('editMessage', ({ roomId, msgId, newText })=>{
    db.prepare('UPDATE messages SET text = ?, edited = 1 WHERE id = ?').run(newText, msgId);
    const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId);
    io.to(roomId).emit('messageEdited', m);
  });

  socket.on('deleteMessage', ({ roomId, msgId })=>{
    db.prepare('DELETE FROM messages WHERE id = ?').run(msgId);
    io.to(roomId).emit('messageDeleted', { id: msgId });
  });

  socket.on('typing', ({ roomId, userId, name })=> {
    socket.to(roomId).emit('typing', { userId, name });
  });

  socket.on('react', ({ roomId, msgId, emoji, userId })=> {
    io.to(roomId).emit('reactionUpdated', { msgId, emoji, userId });
  });

  socket.on('read', ({ roomId, userId, messageId })=> {
    io.to(roomId).emit('read', { roomId, userId, messageId });
  });

  // Multi-peer WebRTC signaling:
  // Direct offers/answers between peers by socket id
  socket.on('webrtc-offer', ({ toSocketId, offer, meta })=>{
    io.to(toSocketId).emit('webrtc-offer', { fromSocket: socket.id, offer, meta });
  });
  socket.on('webrtc-answer', ({ toSocketId, answer })=>{
    io.to(toSocketId).emit('webrtc-answer', { fromSocket: socket.id, answer });
  });
  socket.on('webrtc-ice', ({ toSocketId, candidate })=>{
    io.to(toSocketId).emit('webrtc-ice', { fromSocket: socket.id, candidate });
  });

  // admin action via socket
  socket.on('admin-kick', ({ roomId, targetUserId })=>{
    // find socketId for that user in room
    const room = ROOMS[roomId];
    if(room && room.users[targetUserId]){
      const targetSock = room.users[targetUserId].socketId;
      io.to(targetSock).emit('kicked', { reason: 'kicked by admin' });
      io.to(roomId).emit('adminAction', { action:'kick', targetUserId });
    }
  });

  socket.on('disconnecting', () => {
    const rooms = Array.from(socket.rooms || []);
    rooms.forEach(rid => {
      if(ROOMS[rid]){
        for(const uid in ROOMS[rid].users){
          if(ROOMS[rid].users[uid].socketId === socket.id){
            delete ROOMS[rid].users[uid];
          }
        }
        io.to(rid).emit('presence', Object.values(ROOMS[rid].users).map(u=>({ name:u.name, online:false })));
        io.to(rid).emit('peer-left', { socketId: socket.id });
      }
    });
  });
});

server.listen(PORT, ()=> console.log('Server listening on', PORT));
