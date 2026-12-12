// Servidor repetidor de Norhaven: empareja dos jugadores con un código y pasa los mensajes entre ellos.
// Sin dependencias (solo Node).
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const LETRAS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_MSG = 4096;
const salas = new Map();      // código -> { host, guest, v }
const clientes = new Set();

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Norhaven sala OK\n');
});

function frame(opcode, data) {
  const len = data.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len])
    : Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]);
  return Buffer.concat([head, data]);
}
function enviar(c, obj) {
  if (c && !c.socket.destroyed) c.socket.write(frame(1, Buffer.from(JSON.stringify(obj))));
}
function codigoNuevo() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => LETRAS[crypto.randomInt(LETRAS.length)]).join('');
  } while (salas.has(code));
  return code;
}
function salir(c) {
  const sala = c.code && salas.get(c.code);
  if (!sala) return;
  const otro = sala.host === c ? sala.guest : sala.host;
  salas.delete(c.code);
  c.code = null;
  if (otro) { otro.code = null; enviar(otro, { t: 'left' }); }
}
function mensaje(c, texto) {
  let m;
  try { m = JSON.parse(texto); } catch { return; }
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'ping') return;
  if (m.t === 'create') {
    salir(c);
    if (salas.size >= 500) return enviar(c, { t: 'error', why: 'lleno' });
    c.code = codigoNuevo();
    salas.set(c.code, { host: c, guest: null, v: String(m.v) });
    return enviar(c, { t: 'room', code: c.code });
  }
  if (m.t === 'join') {
    salir(c);
    const code = String(m.code || '').toUpperCase();
    const sala = salas.get(code);
    if (!sala) return enviar(c, { t: 'error', why: 'no_existe' });
    if (sala.guest) return enviar(c, { t: 'error', why: 'ocupada' });
    if (sala.v !== String(m.v)) return enviar(c, { t: 'error', why: 'version' });
    sala.guest = c;
    c.code = code;
    enviar(c, { t: 'joined' });
    return enviar(sala.host, { t: 'joined' });
  }
  const sala = c.code && salas.get(c.code);
  if (!sala) return;
  enviar(sala.host === c ? sala.guest : sala.host, m);
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'
    + 'Connection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const c = { socket, code: null, buf: Buffer.alloc(0), vivo: true };
  clientes.add(c);
  const fin = () => { if (clientes.delete(c)) salir(c); socket.destroy(); };
  socket.on('error', fin);
  socket.on('close', fin);
  socket.on('end', fin);
  socket.on('data', (chunk) => {
    c.vivo = true;
    c.buf = Buffer.concat([c.buf, chunk]);
    while (c.buf.length >= 2) {
      const fin_ = c.buf[0] & 0x80, op = c.buf[0] & 0x0f, masked = c.buf[1] & 0x80;
      let len = c.buf[1] & 0x7f, off = 2;
      if (len === 126) {
        if (c.buf.length < 4) return;
        len = c.buf.readUInt16BE(2); off = 4;
      }
      if (!fin_ || !masked || len === 127 || len > MAX_MSG) return fin();
      if (c.buf.length < off + 4 + len) return;
      const mask = c.buf.subarray(off, off + 4);
      const data = Buffer.from(c.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      c.buf = c.buf.subarray(off + 4 + len);
      if (op === 1) mensaje(c, data.toString('utf8'));
      else if (op === 8) return fin();
      else if (op === 9 && data.length < 126) socket.write(frame(10, data));
    }
  });
});

// Quita a los que dejaron de responder.
setInterval(() => {
  for (const c of clientes) {
    if (!c.vivo) { c.socket.destroy(); continue; }
    c.vivo = false;
    c.socket.write(frame(9, Buffer.alloc(0)));
  }
}, 25000).unref();

server.listen(PORT, () => console.log('Norhaven sala en el puerto ' + PORT));
