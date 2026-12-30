/* Server mabar Tendangan Senja.
   Tugasnya dua: membagikan file game, dan meneruskan pesan antara dua pemain dalam satu room.
   Pertandingannya dihitung di perangkat pembuat room, jadi server ini ringan. */
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), os = require('os'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DIR = path.join(__dirname, 'public');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/aset.js': ['aset.js', 'text/javascript; charset=utf-8'],
  '/three.min.js': ['three.min.js', 'text/javascript; charset=utf-8'],
  '/suara.js': ['suara.js', 'text/javascript; charset=utf-8'],
  '/manifest.json': ['manifest.json', 'application/manifest+json; charset=utf-8'],
  '/ikon-180.png': ['ikon-180.png', 'image/png'],
  '/ikon-192.png': ['ikon-192.png', 'image/png'],
  '/ikon-512.png': ['ikon-512.png', 'image/png'],
};
const cache = {};
function ambil(nama) {
  if (!cache[nama]) {
    const isi = fs.readFileSync(path.join(DIR, nama));
    cache[nama] = { isi, gz: zlib.gzipSync(isi), tag: '"' + crypto.createHash('sha1').update(isi).digest('hex').slice(0, 16) + '"' };
  }
  return cache[nama];
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  if (url === '/online.js') { // memberi tahu game bahwa server mabar ada di alamat yang sama
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end("window.SENJA_SERVER='asal';");
    return;
  }
  if (url === '/sehat') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); return; }
  const f = FILES[url];
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Tidak ada'); return; }
  const c = ambil(f[0]);
  const h = { 'Content-Type': f[1], 'Cache-Control': 'no-cache', ETag: c.tag, 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === c.tag) { res.writeHead(304, h).end(); return; }
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (gz) h['Content-Encoding'] = 'gzip';
  res.writeHead(200, h).end(req.method === 'HEAD' ? undefined : gz ? c.gz : c.isi);
});

/* room: kode -> { s: [socket0, socket1], tok: [token0, token1], kosong: waktu ditinggal } */
const rooms = new Map(), MAKS_ROOM = 500, TUNGGU = 90000, HURUF = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024, perMessageDeflate: false });
const kirim = (s, o) => { if (s && s.readyState === 1) s.send(JSON.stringify(o)); };
const kodeBaru = () => { let k; do { k = Array.from({ length: 5 }, () => HURUF[crypto.randomInt(HURUF.length)]).join(''); } while (rooms.has(k)); return k; };

function duduk(ws, k, p) {
  const r = rooms.get(k), lama = r.s[p];
  r.s[p] = ws; r.kosong = 0; ws.k = k; ws.p = p;
  if (lama && lama !== ws) { lama.k = null; lama.close(4000, 'diganti'); }
  const teman = r.s[1 - p];
  kirim(ws, { t: 'room', k, tok: r.tok[p], p, ada: !!teman });
  kirim(teman, { t: 'teman', ada: true });
}
function pergi(ws, sengaja) {
  const r = rooms.get(ws.k); if (!r || r.s[ws.p] !== ws) return;
  r.s[ws.p] = null; if (sengaja) r.tok[ws.p] = crypto.randomUUID();
  kirim(r.s[1 - ws.p], { t: 'teman', ada: false, sengaja: !!sengaja });
  if (!r.s[0] && !r.s[1]) r.kosong = Date.now();
  ws.k = null;
}

wss.on('connection', ws => {
  ws.hidup = true; ws.n = 0; ws.salah = 0;
  ws.on('pong', () => { ws.hidup = true; });
  ws.on('error', () => {});
  ws.on('close', () => pergi(ws, false));
  ws.on('message', (data, biner) => {
    if (biner || ++ws.n > 400) { ws.close(1008, 'terlalu banyak pesan'); return; } // batas per detik
    const teks = data.toString();
    if (ws.k) { // sudah di dalam room: teruskan apa adanya ke teman
      if (teks === '{"t":"keluar"}') { pergi(ws, true); return; }
      const r = rooms.get(ws.k), o = r && r.s[1 - ws.p];
      if (o && o.readyState === 1) o.send(teks);
      return;
    }
    let m; try { m = JSON.parse(teks); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'buat') {
      if (rooms.size >= MAKS_ROOM) { kirim(ws, { t: 'gagal', m: 'Server sedang penuh. Coba lagi nanti.' }); return; }
      const k = kodeBaru(); rooms.set(k, { s: [null, null], tok: [crypto.randomUUID(), crypto.randomUUID()], kosong: 0 }); duduk(ws, k, 0); return;
    }
    if (m.t !== 'masuk' && m.t !== 'balik') return;
    if (++ws.salah > 12) { ws.close(1008, 'terlalu banyak percobaan'); return; }
    const k = String(m.k || '').toUpperCase().slice(0, 8), r = rooms.get(k);
    if (!r) { kirim(ws, { t: 'gagal', m: 'Room tidak ditemukan. Cek lagi kodenya.', hilang: 1 }); return; }
    if (m.t === 'balik') { const p = r.tok.indexOf(m.tok); if (p >= 0) { duduk(ws, k, p); return; } }
    const p = r.s[0] ? (r.s[1] ? -1 : 1) : 0;
    if (p < 0) { kirim(ws, { t: 'gagal', m: 'Room itu sudah berisi dua pemain.' }); return; }
    duduk(ws, k, p);
  });
});

setInterval(() => { for (const ws of wss.clients) ws.n = 0; }, 1000).unref();
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.hidup) { ws.terminate(); continue; } ws.hidup = false; ws.ping(); }
  for (const [k, r] of rooms) if (r.kosong && Date.now() - r.kosong > TUNGGU) rooms.delete(k);
}, 15000).unref();

server.listen(PORT, () => {
  console.log('\nTendangan Senja siap dimainkan.\n  Di laptop ini : http://localhost:' + PORT);
  for (const l of Object.values(os.networkInterfaces())) for (const a of l || []) if (a.family === 'IPv4' && !a.internal) console.log('  Satu Wi-Fi    : http://' + a.address + ':' + PORT);
  console.log('\nBiarkan jendela ini terbuka selama main.\n');
});
