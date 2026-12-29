/* Server mabar Tendangan Senja untuk Cloudflare Workers.
   File game di folder public dibagikan otomatis oleh Cloudflare. Kode ini hanya meneruskan
   pesan antara dua pemain dalam satu room. Aturannya sama dengan server.js. */
import { DurableObject } from 'cloudflare:workers';

const MAKS_ROOM = 500, TUNGGU = 90000, DIAM = 100000, HURUF = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/sehat') return new Response('ok');
    if (url.pathname !== '/ws') return new Response('Tidak ada', { status: 404 });
    if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return new Response('Butuh WebSocket', { status: 426 });
    const id = env.LOBI.idFromName('utama');
    return env.LOBI.get(id, { locationHint: 'apac' }).fetch(req);
  },
};

const kirim = (s, o) => { if (s && s.readyState === 1) try { s.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) {} };
const acak = n => { const m = Math.floor(256 / n) * n, b = new Uint8Array(1); do crypto.getRandomValues(b); while (b[0] >= m); return b[0] % n; };

export class Lobi extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map(); // kode -> { s: [socket0, socket1], tok: [token0, token1], kosong: waktu ditinggal }
    this.klien = new Set();
    this.jam = null;
  }
  async fetch() {
    const [ujung, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const c = { ws, k: null, p: 0, n: 0, detik: 0, salah: 0, akhir: Date.now() };
    this.klien.add(c);
    if (!this.jam) this.jam = setInterval(() => this.bersih(), 15000);
    const tutup = () => { this.pergi(c, false); this.klien.delete(c); if (!this.klien.size) { clearInterval(this.jam); this.jam = null; } };
    ws.addEventListener('message', e => this.pesan(c, e.data));
    ws.addEventListener('close', () => { tutup(); try { ws.close(); } catch (e) {} });
    ws.addEventListener('error', tutup);
    return new Response(null, { status: 101, webSocket: ujung });
  }
  bersih() {
    const t = Date.now();
    for (const c of this.klien) if (t - c.akhir > DIAM) { this.pergi(c, false); this.klien.delete(c); try { c.ws.close(1001, 'tidak aktif'); } catch (e) {} }
    for (const [k, r] of this.rooms) if (r.kosong && t - r.kosong > TUNGGU) this.rooms.delete(k);
  }
  duduk(c, k, p) {
    const r = this.rooms.get(k), lama = r.s[p];
    r.s[p] = c; r.kosong = 0; c.k = k; c.p = p;
    if (lama && lama !== c) { lama.k = null; try { lama.ws.close(4000, 'diganti'); } catch (e) {} }
    const teman = r.s[1 - p];
    kirim(c.ws, { t: 'room', k, tok: r.tok[p], p, ada: !!teman });
    if (teman) kirim(teman.ws, { t: 'teman', ada: true });
  }
  pergi(c, sengaja) {
    const r = c.k && this.rooms.get(c.k); if (!r || r.s[c.p] !== c) return;
    r.s[c.p] = null; if (sengaja) r.tok[c.p] = crypto.randomUUID();
    const teman = r.s[1 - c.p];
    if (teman) kirim(teman.ws, { t: 'teman', ada: false, sengaja: !!sengaja }); else r.kosong = Date.now();
    c.k = null;
  }
  pesan(c, teks) {
    const t = Date.now(), d = Math.floor(t / 1000); c.akhir = t;
    if (c.detik !== d) { c.detik = d; c.n = 0; }
    if (typeof teks !== 'string' || teks.length > 16384 || ++c.n > 400) { c.ws.close(1008, 'pesan tidak wajar'); return; }
    if (c.k) { // sudah di dalam room: teruskan apa adanya ke teman
      if (teks === '{"t":"keluar"}') { this.pergi(c, true); return; }
      const r = this.rooms.get(c.k), o = r && r.s[1 - c.p];
      if (o) kirim(o.ws, teks);
      return;
    }
    let m; try { m = JSON.parse(teks); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'buat') {
      if (this.rooms.size >= MAKS_ROOM) { kirim(c.ws, { t: 'gagal', m: 'Server sedang penuh. Coba lagi nanti.' }); return; }
      let k; do k = Array.from({ length: 5 }, () => HURUF[acak(HURUF.length)]).join(''); while (this.rooms.has(k));
      this.rooms.set(k, { s: [null, null], tok: [crypto.randomUUID(), crypto.randomUUID()], kosong: 0 }); this.duduk(c, k, 0); return;
    }
    if (m.t !== 'masuk' && m.t !== 'balik') return;
    if (++c.salah > 12) { c.ws.close(1008, 'terlalu banyak percobaan'); return; }
    const k = String(m.k || '').toUpperCase().slice(0, 8), r = this.rooms.get(k);
    if (!r) { kirim(c.ws, { t: 'gagal', m: 'Room tidak ditemukan. Cek lagi kodenya.', hilang: 1 }); return; }
    if (m.t === 'balik') { const p = r.tok.indexOf(m.tok); if (p >= 0) { this.duduk(c, k, p); return; } }
    const p = r.s[0] ? (r.s[1] ? -1 : 1) : 0;
    if (p < 0) { kirim(c.ws, { t: 'gagal', m: 'Room itu sudah berisi dua pemain.' }); return; }
    this.duduk(c, k, p);
  }
}
