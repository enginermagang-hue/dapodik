// ============================================================================
// VERSI BERKOMENTAR dari ats_dashboard_v2.js — hanya penambahan komentar //
// Kode tidak diubah sama sekali (setiap baris kode identik dengan file asli).
// Komentar per baris menjelaskan fungsi baris tersebut untuk keperluan belajar.
// ============================================================================
// ats_dashboard_v2.js — dashboard overlay ATS v2 (list + filter + detail + export)
// BASIS: https://ats.data.kemendikdasmen.go.id/hasil-verifikasi/progres (paste di halaman itu, sudah login).
// Filter jenjang SMA/SMK/SLB = server-side via parameter sekolah_id (daftar sekolah dari direktori lokal SEK_DIR).
// Endpoint siswa mengabaikan param jenjang/bentuk, tetapi menerima sekolah_id (GUID) yang memfilter akurat.
// Cache hibrida TTL 7 hari: in-memory + localStorage (wilayah) + IndexedDB (list siswa, detail-anak).
// Cache key berversi + ter-scope user (sub/hash token) agar PII tidak bocor antar-akun.
// Pagination per-chunk 20 halaman (mode sekolah: budget 20 fetch halaman per chunk).
// IIFE pembungkus: seluruh kode berjalan di scope lokal agar tidak mencemari global.
(() => {
  // Bila overlay sudah ada (script dijalankan ulang), hapus overlay lama dulu.
  if (document.getElementById('__atsdash')) { document.getElementById('__atsdash').remove(); }
  // Hapus semua elemen style sisa pemasangan sebelumnya.
  document.querySelectorAll('style[data-atsdash]').forEach(s => s.remove());
  // Konfigurasi global: wilayah default, per_page, batas laju, TTL cache, ukuran chunk, versi cache.
  const CONFIG = { KODE_WILAYAH: '240000', PER_PAGE: 100, DELAY: 300, RENDER_CHUNK: 2000, LIST_CONC: 6, LIST_RPM: 180, LIST_DELAY: 50, DET_CONC_MAX: 24, DET_CONC_MIN: 1, DET_DELAY: 0, DET_JITTER: 0, DET_RPM: 1200, DET_RPM_MIN: 30, DET_BATCH: 100, RENDER_MS: 800, WAF_STOP_HITS: 8, TTL_MS: 7 * 24 * 3600 * 1000, PAGE_CHUNK: 20, VIEW_PAGE: 200, CACHE_VER: 'v2' };
  // Ambil pesan error dari body JSON (message / meta.message), fallback ke teks bebas.
  const errMsgOf = (j, fb) => { try { const m = j && (j.message || (j.meta && j.meta.message)); if (m && String(m).trim()) return String(m).trim(); } catch {} return fb; };
  // Cari token Bearer di berbagai sumber (localStorage/sessionStorage/cookie/global).
  // Aplikasi ATS (versi SSO sekarang) menyimpan token di MEMORI SPA -> tidak ada di storage,
  // sehingga refresh/pindah halaman = logout. Di kasus itu, ambil Bearer dari DevTools Network
  // (header Authorization: Bearer eyJ...) lalu simpan manual (lihat panel token saat script jalan).
  // Regex bentuk JWT: tiga segmen base64url dipisah titik.
  const _jwtRe = /^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/;
  // Telusuri objek/string secara rekursif (maks. kedalaman 5) mencari string mirip JWT.
  const deepFind = (o, d = 0) => {
    // Hentikan rekursi bila kosong atau terlalu dalam.
    if (!o || d > 5) return '';
    // Jika berupa string, bersihkan prefix Bearer lalu uji.
    if (typeof o === 'string') {
      // Bersihkan spasi dan prefix Bearer pada string.
      const s = o.trim().replace(/^Bearer\s+/i, '');
      // Cocok pola JWT, kembalikan token.
      if (_jwtRe.test(s)) return s;
      // Jika string berisi JSON, parse lalu telusuri lagi.
      if (/^[\{\[]/.test(s)) { try { const j = JSON.parse(s); return deepFind(j, d + 1); } catch {} return ''; }
      // String bukan JWT dan bukan JSON, tidak ada token di sini.
      return '';
    // Penutup cabang string.
    }
    // Bukan objek, tidak bisa ditelusuri.
    if (typeof o !== 'object') return '';
    // Daftar kunci objek yang lazim menyimpan token.
    for (const k of ['access_token', 'accessToken', 'token', 'bearer', 'jwt', 'id_token', 'authorization', 'Authorization']) {
      // Ambil nilai kunci tersebut.
      const v = o[k];
      // String panjang (>20 karakter) dianggap kandidat token.
      if (typeof v === 'string' && v.trim().length > 20) { const t = v.trim().replace(/^Bearer\s+/i, ''); if (_jwtRe.test(t) || t.length > 20) return t; }
    // Penutup loop kunci.
    }
    // Loop semua nilai objek, telusuri rekursif.
    for (const v of Object.values(o)) { const f = deepFind(v, d + 1); if (f) return f; }
    // Kembalikan token pertama yang ditemukan, atau string kosong.
    return '';
  // Penutup deepFind.
  };
  // Fungsi utama pencarian Bearer dari berbagai sumber.
  const getBearer = () => {
    // 1) manual override (paling cepat; di-set lewat __atsSetToken / panel)
    // Sumber 1: override manual di window.__atsToken, bersihkan prefix Bearer, valid bila >20 karakter.
    try { const m = String(window.__atsToken || '').trim().replace(/^Bearer\s+/i, ''); if (m.length > 20) return m; } catch {}
    // 2) key umum di localStorage (dulu) — cek juga SEMUA key localStorage (versi aplikasi beda-beda)
    // Daftar key localStorage yang lazim menyimpan sesi.
    for (const k of ['ats-sesi', 'access_token', 'token', 'ats_token', 'ats-auth', 'auth']) {
      // Coba tiap key, parse dan telusuri isinya.
      try { const raw = localStorage.getItem(k); if (raw) { const f = deepFind(raw); if (f) return f; } } catch {}
    // Penutup loop key umum.
    }
    // Sumber 2b: pindai SEMUA key localStorage (nama key bisa beda antar versi aplikasi).
    try {
      // Loop seluruh key localStorage.
      for (let i = 0; i < localStorage.length; i++) {
        // Ambil nama key.
        const k = localStorage.key(i);
        // Lewati key tema dan key cache milik script ini (atsv2:).
        if (!k || /^(theme|atsv2:)/.test(k)) continue;
        // Baca nilai key, cari token di dalamnya.
        const raw = localStorage.getItem(k); const f = raw && deepFind(raw); if (f) return f;
      // Penutup loop pemindaian localStorage.
      }
    // Tutup blok try localStorage.
    } catch {}
    // 3) sessionStorage
    // Sumber 3: coba sessionStorage.
    try {
      // Cek key umum di sessionStorage.
      for (const k of ['ats-sesi', 'access_token', 'token']) { const raw = sessionStorage.getItem(k); if (raw) { const f = deepFind(raw); if (f) return f; } }
      // Pindai semua key sessionStorage sebagai fallback.
      for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); const raw = k && sessionStorage.getItem(k); const f = raw && deepFind(raw); if (f) return f; }
    // Tutup blok try sessionStorage.
    } catch {}
    // 4) cookie (non-httpOnly)
    // Sumber 4: cari token di cookie non-httpOnly.
    try { const f = deepFind(document.cookie); if (f) return f; } catch {}
    // Tidak ada token di sumber mana pun, kembalikan string kosong.
    return '';
  // Penutup getBearer.
  };
  // Token aktif saat ini (diambil sekali saat script dimuat).
  let TOKEN = getBearer();
  // Scope cache = identitas akun dari JWT (sub/uid/email) atau hash token; mencegah PII bocor antar-akun.
  // Hitung scope unik dari token: sub/uid/email JWT, atau hash FNV token.
  const tokenScope = (t) => {
    // Siapkan id akun.
    let id = '';
    // Try baca payload JWT.
    try {
      // Ambil payload JWT (segmen kedua).
      const p = String(t || '').split('.')[1];
      // Bila payload ada, decode base64url menjadi base64 standar.
      if (p) {
        // Ganti karakter base64url (-,_) ke base64 (+,/).
        const b64 = p.replace(/-/g, '+').replace(/_/g, '/');
        // Tambahkan padding '=' agar panjang kelipatan 4.
        const padded = b64 + '='.repeat((4 - b64.length % 4) % 4);
        // Decode base64 menjadi string biner.
        const bin = atob(padded);
        // Default hasil decode = string biner.
        let dec = bin;
        // Coba decode UTF-8 untuk nama/email non-ASCII.
        try { dec = new TextDecoder('utf-8').decode(Uint8Array.from(bin, c => c.charCodeAt(0))); } catch {}
        // Parse payload JSON.
        const j = JSON.parse(dec);
        // Ambil identifier akun dari klaim yang tersedia.
        id = String(j.sub || j.user_id || j.uid || j.id || j.email || j.username || '');
      // Tutup if payload.
      }
    // Tutup try (payload rusak/tidak ada, pakai fallback hash).
    } catch {}
    // Jika id ditemukan, hash FNV-1a 32-bit lalu beri prefix 'u'.
    if (id) { let h = 2166136261; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); } return 'u' + (h >>> 0).toString(36); }
    // Mulai hash FNV untuk token penuh.
    let h = 2166136261; const s = String(t || '');
    // Loop karakter token.
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    // Kembalikan 't' + hash token (fallback bila JWT tak terbaca).
    return 't' + (h >>> 0).toString(36);
  // Penutup tokenScope.
  };
  // Scope cache aktif (dihitung dari token saat ini).
  let SCOPE = tokenScope(TOKEN);
  // Set token saat runtime (dari panel atau console). Berlaku untuk panggilan fetch berikutnya.
  // Simpan token baru saat runtime dan perbarui scope cache.
  const setToken = (t) => {
    // Bersihkan spasi dan prefix Bearer.
    t = String(t || '').trim().replace(/^Bearer\s+/i, '');
    // Tolak token yang terlalu pendek (<20 karakter).
    if (t.length < 20) return false;
    // Simpan scope lama untuk mendeteksi ganti akun.
    const prevScope = SCOPE;
    // Set token ke variabel dan window.__atsToken.
    TOKEN = t; try { window.__atsToken = t; } catch {}
    // Persist ke localStorage 'ats-sesi' agar terbaca saat reload.
    try { localStorage.setItem('ats-sesi', JSON.stringify({ access_token: t })); } catch {}
    // Hitung ulang scope dari token baru.
    SCOPE = tokenScope(TOKEN);
    // Ganti akun -> isolasi cache: data in-memory lama dibuang; key cache baru otomatis berbeda.
    // Jika scope berubah, reset data in-memory (key cache baru otomatis berbeda).
    if (prevScope !== SCOPE) { try { resetData(); } catch {} }
    // Kembalikan true = token diterima.
    return true;
  // Penutup setToken.
  };
  // Ekspos setToken ke console sebagai __atsSetToken.
  try { window.__atsSetToken = setToken; } catch {}
  // sleep: jeda berbasis Promise yang bisa dibatalkan lewat AbortSignal.
  const sleep = (ms, signal) => new Promise((res, rej) => {
    // Jika signal sudah dibatalkan, langsung tolak dengan AbortError.
    if (signal && signal.aborted) return rej(new DOMException('aborted', 'AbortError'));
    // Siapkan handler abort opsional.
    let onAbort = null;
    // Jadwalkan resolve setelah ms; bila selesai, lepas listener abort.
    const t = setTimeout(() => { if (signal && onAbort) signal.removeEventListener('abort', onAbort); res(); }, ms);
    // Daftarkan listener abort: batalkan timer dan tolak promise.
    if (signal) { onAbort = () => { clearTimeout(t); rej(new DOMException('aborted', 'AbortError')); }; signal.addEventListener('abort', onAbort, { once: true }); }
  // Penutup sleep.
  });
  // Deteksi error abort (nama AbortError atau pesan mengandung abort).
  const isAbort = (e) => !!e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
  // Batalkan SEMUA aktivitas (list + detail), dipakai saat reset/restart penuh.
  const abortRun = () => { try { if (state.ac) state.ac.abort(); } catch {} try { if (state.detAc) state.detAc.abort(); } catch {} };
  // Batalkan hanya aktivitas list.
  const abortList = () => { try { if (state.ac) state.ac.abort(); } catch {} };
  // Batalkan hanya aktivitas detail.
  const abortDet = () => { try { if (state.detAc) state.detAc.abort(); } catch {} };
  // Format satu sel CSV: netralkan formula injection, escape kutip/koma/baris baru.
  const csvCell = v => { if (v == null) return ''; let s = String(v).replace(/\r?\n/g, ' '); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",;\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  // State global aplikasi: data, filter, pagination, status loading, cache, mode sekolah/kab.
  const state = { rows: [], page: 0, total: 0, totalPages: 0, listDone: false, ids: new Set(), vp: 0, vpSize: CONFIG.VIEW_PAGE, vpTotal: 0, perPage: CONFIG.PER_PAGE, listLoading: false, detLoading: false, runId: 0, stop: false, stopList: false, detStop: false, runSkip: false, q: '', kat: '', stat: '', sort: 'nama', jj: { sma: false, smk: false, slb: false }, cache: { hit: 0, miss: 0, oldest: 0 }, detMissing: 0, rowsRev: 0, detRev: 0, view: [], jjKey: '', ac: null, detAc: null, sekMode: false, sekTotal: 0, sekDone: 0, sekPages: 0, sekCtx: null, kabMode: false, kabTotal: 0, kabDone: 0, kabPages: 0, kabCtx: null, recon: null };
  // Antrean detail eager: semua baris yang masuk langsung diambil detailnya (paralel, bukan lazy).
  // Array antrean baris yang menunggu diambil detailnya.
  const detQueue = [];
  // Penanda antrean (Set id), status drain berjalan, generasi, jumlah worker aktif.
  let detQueued = new Set(), detRunning = false, detGen = 0, detActive = 0;
  // --- Cache hibrida (TTL 7 hari) ---
  // Waktu sekarang dalam milidetik (satu pintu agar mudah diuji).
  const nowMs = () => Date.now();
  // Format umur timestamp cache menjadi 'X hari'.
  const ageDays = (t) => t ? ((nowMs() - t) / 86400000).toFixed(1) + ' hari' : '-';
  // Key cache: prefix versi + scope user (localStorage & IndexedDB).
  // ck: gabungkan prefix versi + scope + key (buang prefix atsv2: lama).
  const ck = (k) => `atsv2:${CONFIG.CACHE_VER}:${SCOPE}:${String(k).replace(/^atsv2:/, '')}`;
  // lsGet: baca record dari localStorage dengan cek TTL.
  const lsGet = (k) => {
    // Coba baca; kegagalan storage diabaikan.
    try {
      // Ambil raw JSON dari localStorage.
      const raw = localStorage.getItem(k);
      // Tidak ada data, kembalikan null.
      if (!raw) return null;
      // Parse JSON.
      const j = JSON.parse(raw);
      // Record masih dalam TTL, kembalikan record.
      if (j && nowMs() - j.t < CONFIG.TTL_MS) return j;
      // Record kedaluwarsa, hapus dari localStorage.
      localStorage.removeItem(k); // buang record basi
    // Tutup blok try.
    } catch {}
    // Tidak valid, kembalikan null.
    return null;
  // Penutup lsGet.
  };
  // lsSet: tulis record {t, v} ke localStorage (kegagalan diabaikan).
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify({ t: nowMs(), v })); } catch {} };
  // Cache IndexedDB: instance db dan promise pembukaannya.
  let _idb = null, _idbP = null;
  // idb: buka (atau pakai ulang) database IndexedDB 'atsdash-v2'.
  const idb = () => {
    // Jika koneksi sudah ada, kembalikan langsung.
    if (_idb) return Promise.resolve(_idb);
    // Jika pembukaan masih berjalan, pakai promise yang sama.
    if (_idbP) return _idbP;
    // Buat promise pembukaan database.
    _idbP = new Promise((res, rej) => {
      // Try buat request open; error ditangkap.
      try {
        // Buka DB versi 1.
        const rq = indexedDB.open('atsdash-v2', 1);
        // Saat upgrade, buat object store list dan detail bila belum ada.
        rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains('list')) db.createObjectStore('list'); if (!db.objectStoreNames.contains('detail')) db.createObjectStore('detail'); };
        // Sukses: simpan koneksi dan resolve.
        rq.onsuccess = () => { _idb = rq.result; res(_idb); };
        // Gagal: reset promise dan reject error.
        rq.onerror = () => { _idbP = null; rej(rq.error); };
        // Callback blocked (tab lain menahan upgrade) diabaikan.
        rq.onblocked = () => {};
      // Tangkap error sinkron saat membuka DB.
      } catch (e) { _idbP = null; rej(e); }
    // Penutup promise.
    });
    // Kembalikan promise pembukaan DB.
    return _idbP;
  // Penutup idb.
  };
  // idbRec: baca satu record dari IndexedDB dengan cek TTL.
  const idbRec = async (store, key) => {
    // Try baca; error diabaikan.
    try {
      // Pastikan DB terbuka.
      const db = await idb();
      // Bentuk key cache ber-scope.
      const sk = ck(key);
      // Ambil record via satu transaksi read-only.
      const r = await new Promise((res, rej) => { const q = db.transaction(store).objectStore(store).get(sk); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      // Record masih dalam TTL, kembalikan.
      if (r && nowMs() - r.t < CONFIG.TTL_MS) return r;
      // Record kedaluwarsa: jadwalkan hapus (tidak ditunggu).
      if (r) idbDel(store, key); // record basi: jadwalkan hapus
    // Tutup try.
    } catch {}
    // Tidak ada atau gagal, kembalikan null.
    return null;
  // Penutup idbRec.
  };
  // idbDel: hapus satu key dari IndexedDB (error diabaikan).
  const idbDel = async (store, key) => { try { const db = await idb(); key = ck(key); await new Promise((res, rej) => { const q = db.transaction(store, 'readwrite').objectStore(store).delete(key); q.onsuccess = () => res(); q.onerror = () => rej(q.error); }); } catch {} };
  // Cache tanpa batas entri: record tumbuh sampai TTL 7 hari (dibersihkan idbSweep).
  // Tidak ada index/eviction; cukup tulis/baca record biasa di IndexedDB.
  // idbSetCap: tulis satu record (nama historis 'Cap', kini tanpa batas).
  const idbSetCap = async (store, key, v) => { await idbSetCapMany(store, [[key, v]]); };
  // idbSetCapMany: tulis banyak record sekaligus dalam satu transaksi.
  const idbSetCapMany = async (store, entries) => {
    // Tidak ada entri, tidak perlu menulis.
    if (!entries.length) return;
    // Try tulis; error diabaikan.
    try {
      // Pastikan DB terbuka.
      const db = await idb();
      // Timestamp tunggal untuk semua record batch ini.
      const t = nowMs();
      // Satu transaksi readwrite untuk semua entri.
      await new Promise((res, rej) => {
        // Buka transaksi tulis.
        const tx = db.transaction(store, 'readwrite');
        // Ambil object store.
        const os = tx.objectStore(store);
        // Tulis tiap record {t, v} dengan key ber-scope.
        for (const [k, v] of entries) os.put({ t, v }, ck(k));
        // Selesaikan promise saat transaksi complete; reject saat error/abort.
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      // Tutup transaksi.
      });
    // Tutup try.
    } catch {}
  // Penutup idbSetCapMany.
  };
  // idbGetMany: baca banyak record sekaligus, kembalikan Map key -> record.
  const idbGetMany = async (store, keys) => {
    // Siapkan hasil berupa Map.
    const out = new Map();
    // Tidak ada key, kembalikan Map kosong.
    if (!keys.length) return out;
    // Try baca; error diabaikan.
    try {
      // Pastikan DB terbuka.
      const db = await idb();
      // Timestamp pembanding TTL.
      const t = nowMs();
      // Ubah semua key menjadi key ber-scope.
      const sk = keys.map(ck);
      // Satu transaksi read-only untuk semua get.
      const rows = await new Promise((res, rej) => {
        // Buka transaksi baca.
        const tx = db.transaction(store, 'readonly');
        // Ambil object store.
        const os = tx.objectStore(store);
        // Tampung hasil [keyAsli, record, keyScoped].
        const r = [];
        // Loop semua key, kirim request get.
        for (let i = 0; i < sk.length; i++) { const k = sk[i]; const q = os.get(k); q.onsuccess = () => { if (q.result) r.push([keys[i], q.result, k]); }; }
        // Saat selesai, kumpulkan hasil; reject saat error/abort.
        tx.oncomplete = () => res(r); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      // Tutup transaksi.
      });
      // Proses hasil baca.
      for (const [k, rec, skey] of rows) {
        // Record valid (dalam TTL), masukkan ke Map.
        if (rec && t - rec.t < CONFIG.TTL_MS) out.set(k, rec);
        // Record basi, jadwalkan hapus.
        else if (rec) idbDel(store, k);
      // Tutup loop hasil.
      }
    // Tutup try.
    } catch {}
    // Kembalikan Map hasil.
    return out;
  // Penutup idbGetMany.
  };
  // Sweep sekali per 24 jam: hapus record kedaluwarsa (TTL 7 hari) dari kedua store.
  // idbSweep: pembersihan record kedaluwarsa, maksimal sekali per 24 jam.
  const idbSweep = async () => {
    // Try sweep; error diabaikan.
    try {
      // Baca timestamp sweep terakhir.
      const last = Number(localStorage.getItem(ck('sweep')) || 0);
      // Jika belum 24 jam sejak sweep terakhir, lewati.
      if (last && nowMs() - last < 86400000) return;
      // Pastikan DB terbuka.
      const db = await idb();
      // Sweep kedua store: list dan detail.
      for (const store of ['list', 'detail']) {
        // Bungkus sweep satu store dalam Promise.
        await new Promise((res) => {
          // Transaksi readwrite untuk hapus record.
          const tx = db.transaction(store, 'readwrite');
          // Ambil object store.
          const os = tx.objectStore(store);
          // Buka cursor atas semua record.
          const rq = os.openCursor();
          // Handler saat cursor bergerak.
          rq.onsuccess = () => {
            // Ambil cursor saat ini.
            const cur = rq.result;
            // Cursor habis, selesai.
            if (!cur) return;
            // Ambil record dari cursor.
            const rec = cur.value;
            // Hapus bila record tidak valid atau sudah lewat TTL.
            if (!rec || nowMs() - rec.t >= CONFIG.TTL_MS) cur.delete();
            // Lanjut ke record berikutnya.
            cur.continue();
          // Tutup handler cursor.
          };
          // Selesaikan promise saat transaksi selesai (error pun dianggap selesai).
          tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res();
        // Tutup promise sweep store.
        });
      // Tutup loop store.
      }
      // Tandai selesai hanya bila sweep benar-benar sukses.
      // Simpan timestamp sweep (error kuota diabaikan).
      try { localStorage.setItem(ck('sweep'), String(nowMs())); } catch {}
    // Tutup try.
    } catch {}
  // Penutup idbSweep.
  };
  // idbClearAll: hapus seluruh cache (IndexedDB + wilayah + key localStorage milik script).
  const idbClearAll = async () => {
    // Kosongkan object store list dan detail.
    try { const db = await idb(); for (const s of ['list', 'detail']) await new Promise((res, rej) => { const q = db.transaction(s, 'readwrite').objectStore(s).clear(); q.onsuccess = () => res(); q.onerror = () => rej(q.error); }); } catch {}
    // Kosongkan cache wilayah in-memory.
    wilCache.clear();
    // Hapus key localStorage atsv2:wil:* dan atsv2:<versi>:* (termasuk sweep/scope).
    for (let i = localStorage.length - 1; i >= 0; i--) { try { const k = localStorage.key(i); if (k && (k.indexOf('atsv2:wil:') === 0 || k.indexOf('atsv2:' + CONFIG.CACHE_VER + ':') === 0)) localStorage.removeItem(k); } catch {} }
  // Penutup idbClearAll.
  };
  // noteHit: catat cache hit dan perbarui umur record tertua yang dipakai.
  const noteHit = (t) => { state.cache.hit++; if (t && (!state.cache.oldest || t < state.cache.oldest)) state.cache.oldest = t; };
  // Filter jenjang (basis: ref/jenjang + ref/bentuk-pendidikan + sampel detail; bentuk lowercase).
  // SMA = bentuk sma | SMK = bentuk smk | SLB = grup {slb,sdlb,smplb,smlb} + fallback nama.
  // Kelompok bentuk SLB (SDLB/SMPLB/SMLB dianggap SLB).
  const SLB_GROUP = ['slb', 'sdlb', 'smplb', 'smlb'];
  // Set bentuk pendidikan asing yang ditemui (untuk peringatan di UI).
  const _unknownBentuk = new Set();
  // detOf: ambil objek detail yang sudah dinormalisasi pada baris.
  const detOf = x => x._det || {};
  // flatOf: ratakan respons detail-anak menjadi field ringkas untuk tabel/filter.
  const flatOf = (j) => { const v = (j || {}).data || {}, s = (v.pendidikan || {}).sekolah_terakhir || {}, idn = v.identitas || {}, w = v.wilayah || {}; return { bentuk: (s.bentuk || '').toLowerCase(), jenjang: (s.jenjang || '').toLowerCase(), nama: s.nama || '', tingkat: s.tingkat || '', ibu: idn.nama_ibu || '', ayah: idn.nama_ayah || '', alamat: idn.alamat_jalan || '', rt: idn.rt ?? '', rw: idn.rw ?? '', lintang: idn.lintang ?? '', bujur: idn.bujur ?? '', d_desa: w.desa || '', d_kec: w.kecamatan || '', d_kab: w.kabupaten || '', d_prov: w.provinsi || '' }; };
  // esc: escape HTML karakter berbahaya untuk mencegah XSS.
  const esc = v => v == null ? '' : String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // normId: normalisasi id menjadi string (null/undefined jadi string kosong).
  const normId = v => String(v ?? '');
  // matchJj: cek apakah baris cocok dengan filter jenjang aktif.
  const matchJj = (x) => {
    // Ambil status filter jenjang.
    const on = state.jj;
    // Tidak ada jenjang aktif, semua baris cocok.
    if (!on.sma && !on.smk && !on.slb) return true;
    // Jalur server-side: jenjang sudah diketahui dari sekolah_id yang di-query (tanpa detail).
    // Bila baris ditandai _sek, pakai jenjang sekolahnya (jalur server-side).
    if (x._sek) {
      // Ambil jenjang dari _sek.
      const j = x._sek.jenjang;
      // SMA aktif dan jenjang SMA, cocok.
      if (on.sma && j === 'SMA') return true;
      // SMK aktif dan jenjang SMK, cocok.
      if (on.smk && j === 'SMK') return true;
      // SLB aktif dan jenjang SLB, cocok.
      if (on.slb && j === 'SLB') return true;
      // Jenjang lain, tidak cocok.
      return false;
    // Tutup cabang _sek.
    }
    // Ambil detail baris.
    const d = detOf(x);
    // Detail belum ada dan tidak ada nama sekolah, belum bisa dinilai.
    if (!d.bentuk && !d.nama) return false;
    // Ambil bentuk (lowercase).
    const b = (d.bentuk || '').toLowerCase();
    // Ambil nama sekolah (uppercase) untuk fallback.
    const nm = (d.nama || '').toUpperCase();
    // SMA: bentuk sma, atau nama mengandung SMA tapi bukan SMK.
    if (on.sma && (b === 'sma' || (b === '' && /\bSMA\b/.test(nm) && !/SMK/.test(nm)))) return true;
    // SMK: bentuk smk, atau nama mengandung SMK.
    if (on.smk && (b === 'smk' || (b === '' && /SMK/.test(nm)))) return true;
    // SLB: bentuk grup SLB, atau nama mengandung SLB/LB.
    if (on.slb && (SLB_GROUP.includes(b) || (b === '' && /S?LB/.test(nm)))) return true;
    // Catat bentuk asing yang belum dikenal ke console (sekali per bentuk).
    if (b && !['sma', 'smk', ...SLB_GROUP].includes(b) && !_unknownBentuk.has(b)) { _unknownBentuk.add(b); console.warn('[ATS] bentuk tak dikenal:', b, nm); }
    // Tidak cocok.
    return false;
  // Penutup matchJj.
  };
  // --- Direktori sekolah: pilih sekolah yang cocok dengan wilayah + jenjang aktif ---
  // Kedua sekolah yang dulu hilang (npsn 75982307 SLB BINA MANDIRI, 74785376 SMK CINTA DAMAI
  // KOTA KOMBA) sudah dimasukkan ke SEK_DIR dengan sid final -> SEK_DIR kini 1054 (633/371/50).
  // SEK_PENDING dibiarkan kosong: masih dipakai mekanisme pending/__atsAddSid kalau nanti ada
  // sekolah tanpa sid (dilewati tapi DILAPORKAN, jangan hilang diam-diam).
  // SEK_PENDING: daftar sekolah tanpa sid (saat ini kosong, mekanisme tetap disiapkan).
  const SEK_PENDING = [];
  // Map npsn -> sid untuk sekolah pending (diisi via __atsAddSid).
  if (!window.__atsPendingSid) window.__atsPendingSid = {};   // { npsn: sid }
  // pendingResolved: ambil sid hasil override npsn bila ada, fallback ke sid bawaan.
  const pendingResolved = (p) => (window.__atsPendingSid || {})[p.npsn] || p.sid;
  // normKec: normalisasi nama kecamatan (buang prefix Kec., lowercase, trim).
  const normKec = s => String(s || '').replace(/^kec(amatan)?\.?\s*/i, '').trim().toLowerCase();
  // sekForKab: kumpulkan sekolah untuk kab tertentu (atau seluruh provinsi).
  const sekForKab = (kab) => {
    // Siapkan array hasil.
    const out = [];
    // add: ratakan direktori {jenjang: [[sid, nama, kec], ...]} menjadi objek sekolah.
    const add = (dir, kabKey) => { for (const j in dir) for (const [sid, nama, kec] of dir[j]) out.push({ sid, nama, jenjang: j, kec, kab: kabKey }); };
    // Bila kab provinsi (240000), gabungkan semua kab di SEK_DIR.
    if (kab === '240000') { for (const k in SEK_DIR) add(SEK_DIR[k], k); }
    // Selain itu, ambil kab yang diminta bila ada di direktori.
    else if (SEK_DIR[kab]) add(SEK_DIR[kab], kab);
    // Tambahkan sekolah pending yang relevan.
    for (const p of SEK_PENDING) {
      // Filter pending sesuai kab (kecuali cakupan provinsi).
      if (kab !== '240000' && p.kab !== kab) continue;
      // Resolve sid pending.
      const sid = pendingResolved(p);
      // Masukkan sekolah pending ke hasil (tandai pending bila sid belum ada).
      out.push({ sid, nama: p.nama, jenjang: p.jenjang, kec: p.kec, kab: p.kab, npsn: p.npsn, pending: !sid });
    // Tutup loop pending.
    }
    // Kembalikan daftar sekolah.
    return out;
  // Penutup sekForKab.
  };
  // sekForActive: pilih sekolah yang cocok dengan kab + kec + jenjang aktif.
  const sekForActive = () => {
    // Ambil kab terpilih (default provinsi).
    const kab = ($('#__kab') && $('#__kab').value) || CONFIG.KODE_WILAYAH;
    // Ambil status filter jenjang.
    const on = state.jj;
    // Siapkan daftar jenjang yang diminta.
    const want = [];
    // Isi daftar jenjang sesuai checkbox aktif.
    if (on.sma) want.push('SMA'); if (on.smk) want.push('SMK'); if (on.slb) want.push('SLB');
    // Ambil elemen select kecamatan.
    const kecSel = $('#__kec');
    // Ambil nama kecamatan terpilih (dinormalisasi).
    const kecName = kecSel && kecSel.value && kecSel.selectedIndex >= 0 ? normKec(kecSel.options[kecSel.selectedIndex].textContent) : '';
    // Ambil sekolah di kab lalu saring sesuai jenjang.
    const base = sekForKab(kab).filter(s => want.includes(s.jenjang));
    // Tanpa filter kecamatan, kembalikan semua sekolah kab yang cocok jenjang.
    if (!kecName) return base;
    // Saring sekolah yang nama kecamatannya cocok.
    const byKec = base.filter(s => normKec(s.kec) === kecName);
    // Fallback: nama kecamatan di direktori bisa beda ejaan dari referensi wilayah.
    // Pakai semua sekolah kab, server tetap mengiris lewat kode_wilayah (kec/desa).
    // Kembalikan hasil saring kecamatan bila ada, else semua sekolah kab.
    return byKec.length ? byKec : base;
  // Penutup sekForActive.
  };
  // jjActive: true bila minimal satu filter jenjang (SMA/SMK/SLB) aktif.
  const jjActive = () => state.jj.sma || state.jj.smk || state.jj.slb;
  // KABUPATEN: daftar 22 kabupaten/kota Provinsi NTT (kode_wilayah + nama).
  const KABUPATEN = [{"kode_wilayah":"240600","nama":"Kab. Alor"},{"kode_wilayah":"240500","nama":"Kab. Belu"},{"kode_wilayah":"240900","nama":"Kab. Ende"},{"kode_wilayah":"240700","nama":"Kab. Flores Timur"},{"kode_wilayah":"240100","nama":"Kab. Kupang"},{"kode_wilayah":"241400","nama":"Kab. Lembata"},{"kode_wilayah":"242200","nama":"Kab. Malaka"},{"kode_wilayah":"241100","nama":"Kab. Manggarai"},{"kode_wilayah":"241600","nama":"Kab. Manggarai Barat"},{"kode_wilayah":"242000","nama":"Kab. Manggarai Timur"},{"kode_wilayah":"241700","nama":"Kab. Nagekeo"},{"kode_wilayah":"241000","nama":"Kab. Ngada"},{"kode_wilayah":"241500","nama":"Kab. Rote Ndao"},{"kode_wilayah":"242100","nama":"Kab. Sabu Raijua"},{"kode_wilayah":"240800","nama":"Kab. Sikka"},{"kode_wilayah":"241300","nama":"Kab. Sumba Barat"},{"kode_wilayah":"241900","nama":"Kab. Sumba Barat Daya"},{"kode_wilayah":"241800","nama":"Kab. Sumba Tengah"},{"kode_wilayah":"241200","nama":"Kab. Sumba Timur"},{"kode_wilayah":"240300","nama":"Kab. Timor Tengah Selatan"},{"kode_wilayah":"240400","nama":"Kab. Timor Tengah Utara"},{"kode_wilayah":"246000","nama":"Kota Kupang"}];

  // SEK_DIR: direktori sekolah per kab -> jenjang -> [sid, nama, kecamatan]; data besar, jangan diedit manual.
  const SEK_DIR = {"242000":{"SMK":[["57CEA101-A656-465B-B152-106E7D5ECC33","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI 1 POCO RANAKA","Lamba Leda Selatan (Poco Ranaka)"],["BC65944A-A300-4B30-9711-652481375DD8","SMK CINTA DAMAI","Rana Mese"],["F669EA4F-6E9D-47C7-8988-1BB352C05686","SMK MUHAMMADIYAH MANGGARAI TIMUR","Sambi Rampas"],["3B4DD725-1057-4B2D-8A25-4ADFD2D48C3A","SMK NEGERI 3 ELAR","Elar"],["E17FFDFF-113B-4C11-8695-F71A262BE333","SMK ST. BARTHOLOMEUS","Lamba Leda"],["0FCA7AE2-FF8D-475A-B587-1F0ACE4EFFB3","SMK TIARA NUSA","Borong"],["8210320D-EB4D-4C6C-B879-F9A7ED4E9E7F","SMKN 1 BORONG","Borong"],["2C0E7F4C-2F65-4E07-A2BC-CB956C813376","SMKN 1 ELAR","Elar Selatan"],["ED0D741B-858B-4E9D-93B6-8A8F5DB818F8","SMKN 1 KOTA KOMBA","Kota Komba"],["DF2CB773-E732-4BA1-8D3A-2B4D3346A537","SMKN 1 LAMBALEDA","Lamba Leda Utara"],["6D6A45BC-8BA6-4956-9E14-A6C5F4A90A22","SMKN 1 SAMBI RAMPAS","Congkar"],["F3EF5B27-D6C8-435B-A54E-222F5AA7CF60","SMKN 2 ELAR","Elar Selatan"],["494753E4-FFC2-47EF-AFFE-05FD4575553B","SMKN 2 Kota Komba","Kota Komba"],["8E2CD63B-4B05-4B3B-93A1-0D811A52B58E","SMKN 2 Lamba Leda","Lamba Leda"],["A7B3C406-B0DC-4234-9D10-C6DA83B5E992","SMK SWASTA CINTA DAMAI KOTA KOMBA","Kota Komba"]],"SMA":[["F26C1F8D-2DED-4CE6-ACB9-55D182AB2D0E","SMA NEGERI 10 BORONG","Borong"],["B8E23BAE-8E72-4552-A574-971406781A8B","SMA Negeri 5 Lamba Leda","Lamba Leda Utara"],["92BBC81D-E438-42F1-9B4E-C8A72C7434E5","SMA NEGERI PLUS KOPI COLOL","Lamba Leda Timur (Poco Ranaka Timur)"],["4AC52099-1238-4484-9957-542EEA687D2A","SMAN 1 BORONG","Rana Mese"],["392E97A0-0D78-414E-B5E4-10E249C98736","SMAN 1 ELAR","Elar"],["76C66FF0-FA21-48BA-B492-74BAAF20A9C1","SMAN 1 KOTA KOMBA","Kota Komba"],["6F8D8DF5-6C8B-4B57-B626-B270B66067AA","SMAN 1 LAMBA LEDA","Lamba Leda"],["1FD9F377-A352-4484-947A-472A7E8A394C","SMAN 1 POCO RANAKA","Lamba Leda Selatan (Poco Ranaka)"],["1EA5AE13-0894-4305-ABC1-3E6595B6193C","SMAN 1 SAMBI RAMPAS","Congkar"],["4E7709B1-0ECB-437D-8E92-3BD5E29B0C4D","SMAN 2 BORONG","Borong"],["A1BBB0AE-6932-4DBD-BDEB-41BBD53FC10D","SMAN 2 ELAR","Elar Selatan"],["17CB6825-6624-41AE-97DA-CE01E64DC945","SMAN 2 KOTA KOMBA","Kota Komba"],["03BF12FE-B29B-4EAC-87A8-7AA6BD3CF614","SMAN 2 LAMBA LEDA","Lamba Leda Utara"],["2D83025D-B7AE-4886-97FC-D9CB89A680E3","SMAN 2 SAMBI RAMPAS","Sambi Rampas"],["5E256AFC-1A58-4659-A51C-EC87E7159D14","SMAN 3 BORONG","Borong"],["41945BB3-9880-4FB9-B13C-9B53FAAEEA98","SMAN 3 ELAR","Elar Selatan"],["A626401B-FBB2-4240-AD03-2AFF5ADF5930","SMAN 3 KOTA KOMBA","Kota Komba Utara"],["F0E78275-6603-4EDC-A83C-8675DC75F952","SMAN 3 LAMBA LEDA","Lamba Leda"],["F9FB8B75-9E92-40B4-85DE-51C0CA93AE21","SMAN 3 POCO RANAKA","Lamba Leda Timur (Poco Ranaka Timur)"],["36DE4B3A-96FC-45EB-B62C-1222F5CB618F","SMAN 3 SAMBI RAMPAS","Congkar"],["E6D361BE-7EA6-4593-AD95-47E7E0F8C1E3","SMAN 4 BORONG","Borong"],["5E77634B-0896-4FF8-9CC0-347165E54DEC","SMAN 4 ELAR","Elar Selatan"],["BAA24EAC-44F7-4E81-A844-007C1C4A3C61","SMAN 4 KOTA KOMBA","Kota Komba Utara"],["CC3ECE27-4DDC-4941-AB86-3EF9809B9AF1","SMAN 4 LAMBA LEDA","Lamba Leda Utara"],["58941FAC-E67D-496D-9BDE-25F06B87FB4B","SMAN 4 POCO RANAKA","Lamba Leda Selatan (Poco Ranaka)"],["B0C650E8-BA1F-47BE-8F51-796F0D91DC80","SMAN 4 SAMBI RAMPAS","Congkar"],["4B0F5EA4-95B4-44C9-8967-D2DD7BDDEE89","SMAN 5 BORONG","Borong"],["D502D5F8-1145-482D-ABE2-43E84A549859","SMAN 5 ELAR","Elar Selatan"],["419C9DAD-81E4-4F98-96D5-C9F61BD2753B","SMAN 5 KOTA KOMBA","Kota Komba Utara"],["A6C968B0-2970-4FAC-BCE0-3038FB26E39A","SMAN 5 POCO RANAKA","Lamba Leda Selatan (Poco Ranaka)"],["BF3D5DD4-A758-4F03-B425-503DAB465DB8","SMAN 6 BORONG","Rana Mese"],["79B6D1D1-60B4-4176-83AB-EAB5C13250D7","SMAN 6 Elar","Elar"],["36F8A8C0-77B6-45A0-A3DF-81A952C2A9C5","SMAN 6 KOTA KOMBA","Kota Komba"],["D0C655FE-8C57-4BDB-9FF4-CE8A2BCA0E7D","SMAN 6 POCO RANAKA","Lamba Leda Selatan (Poco Ranaka)"],["5B8E5508-FBD8-4A2A-8E48-386F3B98518C","SMAN 7 BORONG","Borong"],["71DBE0B2-5E2D-4541-916C-9D3331B4216C","SMAN 7 Elar","Elar"],["6D382DAA-D6DA-438C-87EE-AB031EB81C57","SMAN 7 KOTA KOMBA","Kota Komba"],["6835761C-39CC-4311-9CC9-CB23B4A2C598","SMAN 7 Poco Ranaka","Lamba Leda Timur (Poco Ranaka Timur)"],["2F93A12E-5DD5-4B29-85F5-BCFBD3364AB1","SMAN 8 BORONG","Borong"],["E361847C-27F8-43AB-975A-C6B24088CA60","SMAN 8 Kota Komba","Kota Komba Utara"],["48DBE4AC-1EDE-4294-84D1-8CC7A4F789A9","SMAN 8 Poco Ranaka","Lamba Leda Selatan (Poco Ranaka)"],["D317DDB7-A951-4A57-A697-8F10244B2A0E","SMAN 9 BORONG","Rana Mese"],["A42D4D0C-5166-4247-8D61-321594223982","SMAS K PANCASILA BORONG","Borong"],["2A1B09A6-9D94-4E5C-8EC9-D0B976BDAC50","SMAS K ST ARNOLDUS MUKUN","Kota Komba Utara"],["99E354C3-5341-4AED-B727-55696929349A","SMAS SEMINARI PIUS XII KISOL","Kota Komba"],["0909A157-44FA-4CFA-8297-2B69E7909420","SMAS ST MAXMILIAN KOLBE","Elar Selatan"]],"SLB":[["D0A328B6-367A-E211-B8F8-1B29A9A6F095","SLB NEGERI BORONG","Borong"],["1364EFED-2ACE-4C76-9176-75F312D4EDB1","SLB ST. ELISABETH PUPUNG","Rana Mese"]]},"241400":{"SMK":[["1F838504-A16C-40D8-AE8A-85C103B47CF0","SMK GENOVA PASIR PUTIH","Naga Wutung"],["F216A404-A8F5-497A-9306-AD0BA33CF1D7","SMK MUHAMMADIYAH WALANGSAWA","Omesuri"],["46507ABC-4649-42C6-8F65-6BF0BE5FEBB8","SMK Negeri  1 Atadei","Atadei"],["7383D32B-4B00-4D63-8296-80DDFAF09198","SMK SWASTA PARIWISATA MANISEN DHIRA","Ile Ape"],["EDB5DC42-C9AC-4017-B61F-A772A76D44BC","SMK SWASTA RESTORASI SONATA","Nubatukan"],["10CE08BE-2BA9-41C3-8DF5-1F9E02795B70","SMKN 1 BUYASURI","Buyasuri"],["AA6BFF1F-5736-4969-9330-803011635680","SMKN 1 ILE APE","Ile Ape"],["2BAE1CA9-15FE-40DC-8EA2-58F6A6BFDD19","SMKN 1 LAMALERA","Wulandoni"],["62F28040-8234-4E1F-B217-82A4778CADD4","SMKN 1 LEWOLEBA","Nubatukan"],["88A3A576-9ECB-4D90-9D6A-DC4576431023","SMKS ILELEWOTOLOK","Nubatukan"],["98E0F603-E7E3-4614-96DF-BD0D2012DE31","SMKS KAWULA KARYA","Nubatukan"],["E20937B9-0EBC-46CD-8792-8A4D57DB9E81","SMKS KUSUMA BAKTI","Nubatukan"],["E47B47A8-A653-455D-B709-101CE3C6165B","SMKS SANCTUS LEWOLEBA","Nubatukan"]],"SLB":[["B03BE33A-033C-E111-9120-5BC97DDD5989","SLB NEGERI LEWOLEBA","Nubatukan"],["D58EB24B-3336-4E96-A749-376232D31506","SLB NEGERI TUNA GRAHITA (C) NUBATUKAN","Nubatukan"],["CC87B4FC-D84F-4473-AFD3-4A580A56D80F","SLB PEDULI KASIH","Naga Wutung"]],"SMA":[["B02C697B-03D6-44FD-ABB0-D878D4A9B03E","SMA  SWASTA ANUGERAH KASIH","Nubatukan"],["C0B1F349-29D7-4E38-97C3-E6FA227344FA","SMA Negeri  1 BALAURING","Omesuri"],["F834302F-D2C1-4E82-AD93-1E4625BE24EF","SMA Negeri  1 ILE APE","Ile Ape"],["67D693A1-BCE2-4E1B-9017-2DB5AA65DCFA","SMA NEGERI 1 BUYASURI","Buyasuri"],["C2A10E9B-36FA-44AA-977D-C96C19A51AAF","SMA NEGERI 1 ILE APE TIMUR","Ile Ape Timur"],["FD9A1D1B-58CC-4185-836C-8169F8CBD2C8","SMA NEGERI 1 LEBATUKAN","Lebatukan"],["46738CBC-0012-45D6-8C66-000745E989B9","SMA NEGERI 1 WULANDONI","Wulandoni"],["C4B26D67-5217-4C16-9F83-214866823C1E","SMA SWASTA KEBERBAKATAN OLAHRAGA SAN BERNARDINO","Nubatukan"],["D0C44800-0DB1-4887-A8B9-59EF5CFB6553","SMAN 1 NAGAWUTUNG","Naga Wutung"],["2C5ED04C-6E58-4716-8075-4FD55B11848A","SMAN 1 NUBATUKAN","Nubatukan"],["BE6DD36B-157F-4207-B225-B55BCD26EB9A","SMAN 2 NUBATUKAN","Nubatukan"],["3A397E05-27A6-44F9-B9D2-16115CA0CF5B","SMAS FRATER DON BOSCO","Nubatukan"],["9A34536E-99BC-45D3-B0CF-1100AFAF22E8","SMAS ILE APE","Ile Ape"],["1C6F6D4E-0D32-4D54-8684-9003403AAEF7","SMAS PGRI SWASTHIKA","Nubatukan"]]},"241300":{"SMK":[["B7EC65E6-C953-4BEB-9D8B-C8EFA277E8F7","SEKOLAH MENENGAH KEJURUAN NEGERI 2 LOLI","Loli"],["150DC3BA-E0C2-413F-8048-C2CD31F019EF","SMK NEGERI 2 LAMBOYA","Lamboya"],["ECF16794-4F62-4A4E-A7BB-43B2CBBA4320","SMKN 1 LAMBOYA","Laboya Barat"],["E22AB213-4D8C-4FC8-A0E9-E0BF0E6C05DA","SMKN 1 LOLI","Loli"],["ABBA8927-B5DA-40A3-9C7B-9FE8702D618F","SMKN 1 TANA RIGHU","Tana Righu"],["F6CFAF4B-411E-48B3-98CF-2F81BB406480","SMKN 1 WAIKABUBAK","Kota Waikabubak"],["AFCA00B4-ECF3-4D8F-B814-9309ECA59473","SMKN 1 WANUKAKA","Wanokaka"]],"SLB":[["20E7A50F-11FF-E111-85F5-29ACD1863747","SLB C NEGERI WAIKABUBAK","Loli"],["0028E33A-033C-E111-9900-23CB3FF9508B","SLB N WAIKABUBAK","Loli"]],"SMA":[["5BBE4ABB-AE51-481C-9266-E87DD73CE445","SEKOLAH MENENGAH ATAS NEGERI 1 WAIKABUBAK","Kota Waikabubak"],["45DC9A13-23FC-45A3-AA5D-0551CEF0FCB2","SMA DUTA SUMBA","Tana Righu"],["A3AD0912-60EA-4BCD-9289-2909F3367446","SMA KAREKA NDUKU","Tana Righu"],["6BD5D125-474F-49F5-9AEC-5F9A43C51975","SMA KATOLIK SINT JOHN WANOKAZA","Tana Righu"],["489B4744-A26D-4240-95D5-355F9C9F38AA","SMA KATOLIK ST. AGUSTINUS TANA MALLI","Lamboya"],["A9465832-30DA-4B1E-B0E7-BB2E69A92F40","SMA NEGERI 1 LABOYA BARAT","Lamboya"],["94C2FF69-73B7-48C9-BF58-B9830883B9E0","SMA NEGERI 1 LOLI","Loli"],["DE48FFF2-2D06-4351-AF3E-DDF07D337616","SMA NEGERI 1 WANUKAKA","Wanokaka"],["59CE69F2-7846-43E5-B255-14CBB2CE261D","SMAN 1 LAMBOYA","Lamboya"],["97BBF626-69A7-419F-BD0B-FB67FCA41341","SMAN 1 TANA RIGHU","Tana Righu"],["61B4F6D5-BD70-406B-8529-A2EB6E23B444","SMAS KARANU WAIKABUBAK","Kota Waikabubak"],["BD0003AB-1764-471A-9055-6ADA0C707367","SMAS KATOLIK SINT PIETER WAIKABUBAK","Loli"],["A25C6668-24E6-4D78-924B-E192E4777066","SMAS KRISTEN WAIKABUBAK","Kota Waikabubak"],["75E2A391-EDF4-4E3E-B07D-CA9206DE6AF6","SMAS KRISTEN WEE KAROU","Loli"]]},"241900":{"SMK":[["B18F3AB7-300A-44F4-B461-8769704DE6BF","SEKOLAH MENENGAH KEJURUAN (SMK) ICEYA NDAHA","Kodi Utara"],["3244B1A0-639D-4AF9-86C5-458B2545B8E0","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI 1 WEWEWA BARAT","Wewewa Barat"],["6C9D4076-5DE2-49DB-BC69-DFA1066D8385","SEKOLAH MENENGAH KEJURUAN (SMK) SWASTA PANCASILA TAMBOLAKA","Kota Tambolaka"],["7BBE9F02-8F93-4BCE-B7A4-260494F94C4B","SEKOLAH MENENGAH KEJURUAN BAKTI LUHUR","Kota Tambolaka"],["FB139204-87E7-4604-8A09-41EB41EA42A9","SEKOLAH MENENGAH KEJURUAN NEGERI 1 KOTA TAMBOLAKA","Kota Tambolaka"],["82C61373-8148-4536-93C1-B2FBE36F3648","SMK DEO GLORIAM WANNO MUTTU","Wewewa Barat"],["6E3DE411-5016-41D5-AC9C-0961A8E27229","SMK DON BOSCO","Kota Tambolaka"],["CC5439DB-25D5-4680-9150-042D1532228C","SMK EFATA","Wewewa Timur"],["2A389069-BDDB-4587-B26B-5BDAF772B63C","SMK EKAPATA","Wewewa Utara"],["F5C494FB-AECC-4B73-8067-A9C670F71F57","SMK KALAKI KAMBE","Wewewa Utara"],["DEEC3964-B92B-4943-A8EC-3D9476A64BA3","SMK KANELU","Wewewa Tengah"],["A2F13DF1-E53D-4C16-B240-33C0E1BB63C6","SMK KASIMO","Kota Tambolaka"],["E7DB9A52-2D10-4F58-9DC5-F553DF74C300","SMK KESEHATAN BAKTI SUMBA","Kota Tambolaka"],["3F2CC8AD-34C9-4EF8-8DD8-5327485D4F2E","SMK MANU TOGHI","Kodi Balaghar"],["4D390423-7146-47E8-A858-33183753AA3A","SMK MAREDA WUNI","Wewewa Tengah"],["071ABA5C-A855-4614-9970-F5819781996E","SMK MATA LOKO","Kodi Utara"],["C8FB690F-31BD-4288-AC60-F3E6868FCBE4","SMK MAWODANA","Wewewa Timur"],["771C9D2E-9F95-4F18-8EEC-D5D00E309F5E","SMK NEGERI 1 KODI BALAGHAR","Kodi Balaghar"],["8E2EA84D-1968-4A4E-A4A3-A7C677867F5C","SMK NEGERI 1 WEWEWA TENGAH","Wewewa Tengah"],["07506A64-86CE-4072-A825-B3E46AF0BB05","SMK NEGERI 2 KOTA TAMBOLAKA","Kota Tambolaka"],["9D66C2F2-C663-4406-99A3-57027F10453E","SMK NEGERI 3 WEWEWA BARAT","Wewewa Barat"],["44CF002C-583D-407A-A45D-39DA908835EC","SMK NGAMBA DETA","Wewewa Timur"],["8F9EF434-4BF2-416F-970E-3BCB7FDD47A2","SMK NYURA LELE","Wewewa Timur"],["B7EE61FA-F991-401E-8433-7792F0E1C592","SMK PANENGGO EDE","Kodi"],["517EA9D2-B80B-4D2A-B9C8-561A7F76BDD2","SMK PELITA OLE MILLA","Wewewa Barat"],["1550E6E6-06B7-43F0-B68B-7F1259AB384E","SMK PERTANIAN DAN PETERNAKAN WEWEWA SELATAN","Wewewa Selatan"],["0A44DCB1-C676-48D4-95A9-5AF874B55192","SMK RADA PAMBA","Kodi Utara"],["DB7C1999-99EE-48B4-BFA5-7857F3BB5FD2","SMK SAN JOSE TAMBOLAKA","Loura"],["A0987144-8B73-46F1-9F67-531106D16507","SMK SENANG HATI BERKARYA","Wewewa Tengah"],["38514711-0378-4E6E-AF45-651A749C6E71","SMK SOLID","Wewewa Barat"],["44875C11-5887-4659-BDAC-72ADEB228304","SMK SOLMIN LOURA","Loura"],["5856D801-5C9E-44D9-85D8-5C23D2F2DC10","SMK STA. MARIA DE LOURDES","Kodi Bangedo"],["59E9B2DC-69CF-47CE-BD8D-B967910845B6","SMK TAMERA","Wewewa Selatan"],["077F8C11-9BEC-4E47-98BB-F1B66AF47A69","SMK TAWO RARA","Kota Tambolaka"],["E5C5AFD8-D2D7-4733-8D86-38D238738DA3","SMK TUNAS TIMUR IYA TEKKI","Wewewa Barat"],["46D16494-1605-4C7C-BDD9-D780D248D210","SMK WEE PABOBA","Kota Tambolaka"],["BE7C1713-5AEF-4183-B2F1-E2FB53C167FE","SMK WEE TOMBO","Wewewa Selatan"],["24FC2963-4125-408F-8CAC-D872509A39C0","SMKN 1 KODI","Kodi"],["1306A403-5332-44AA-BC0F-D809DF8EE307","SMKN 1 KODI BANGEDO","Kodi Bangedo"],["E7F40DAC-9D5F-4A12-BB5F-B323D72463A4","SMKN 1 KODI UTARA","Kodi Utara"],["3A6A82A6-3237-4CB8-8634-E677D50CE1C0","SMKN 1 WEWEWA TIMUR","Wewewa Timur"],["DDD04066-9A41-4CA4-9EDE-1FD33A8B0747","SMKN 2 WEWEWA BARAT","Wewewa Barat"],["FB79D520-EE1E-4F64-A0C2-B6C2F87AF28F","SMKS KESEHATAN TUNAS TIMUR","Wewewa Timur"]],"SLB":[["EAFDF109-9625-48FC-BF51-F5B4F130F4AE","SLB Negeri Loura","Loura"]],"SMA":[["CDA3CECC-3554-4E01-9471-3C91BC1FB0E7","SEKOLAH MENENGAH ATAS (SMA) ICEYA NDAHA","Kodi Utara"],["7C6F0DD4-3E03-460D-9381-BECAE2A6CDAB","SEKOLAH MENENGAH ATAS (SMA) NEGERI 2 KODI UTARA","Kodi Utara"],["01C04271-948D-4E08-A03D-77B735D2528C","SEKOLAH MENENGAH ATAS SWASTA  BUKAMBERO","Kodi Utara"],["D36E781D-0AA2-497F-A9F2-EFDF0616EE94","SMA GENERASI PENERUS EDE","Wewewa Selatan"],["645CFAF3-ACFA-43D5-98E9-106D5E8EDAB6","SMA KATOLIK HATI KUDUS YESUS WEE KOMBAKA","Wewewa Barat"],["8733A5C1-AE45-4EE2-B967-2AF5FF8331E5","SMA KATOLIK SANTA  CLARA WAIMARAMA","Kodi Bangedo"],["9BD426ED-D259-4E1E-A1E2-78DB44FC8767","SMA KATOLIK ST. GERARDUS MAYELLA","Wewewa Barat"],["B2F90E88-F8F6-47A9-B203-72A222BD586E","SMA KATOLIK ST. JOSEF FREINADEMETZ","Loura"],["74FCABCF-B65E-49F3-883D-BFBDDF5C5F92","SMA Katolik St. Maria Homba Karipit","Kodi Utara"],["12B595B6-2875-4690-B562-9475D9CF20C7","SMA KRISTEN AIR HIDUP","Wewewa Tengah"],["38ED8FDF-0BB3-4D56-989F-55DA9CCBBEC0","SMA KRISTEN ALFA OMEGA","Wewewa Utara"],["EC17E101-ED21-45A3-BAC7-6A52363889D1","SMA KRISTEN EDE","Wewewa Selatan"],["49596D6A-72E7-4C59-B538-DB33C7D77E34","SMA Negeri 1 Kodi Balaghar","Kodi Bangedo"],["F81DE118-88D3-4815-BAB3-FCA49CAA0CDB","SMA NEGERI 1 KODI UTARA","Kodi Utara"],["4C7F646F-4B10-41DB-BFA4-73F7DC6802D9","SMA NEGERI 1 KOTA TAMBOLAKA","Kota Tambolaka"],["2920387B-A0E7-4E59-847A-70000109364F","SMA NEGERI 1 WEWEWA BARAT","Wewewa Barat"],["D849C137-ACC5-45C3-8379-28B3159CAEF1","SMA NEGERI 2 KODI","Kodi"],["5A6BE897-9C4D-4D7B-B9B4-B7D5AD31FB12","SMA NEGERI 2 WEWEWA TIMUR","Wewewa Timur"],["3B264825-E094-4441-B3CC-7E700FA37F69","SMA PGRI TAMBOLAKA","Kota Tambolaka"],["6FE32F91-89EC-440C-9EED-877F15807E3D","SMA PLUS UMMA KATUKKU","Wewewa Timur"],["58A5CC28-4CAF-453B-AD29-3CAE1F1FA29E","SMA RADA PAMBA","Kodi Utara"],["52F90E06-B739-4637-AA7D-920BB05C4F77","SMA RARA","Wewewa Selatan"],["FFCE100C-B27A-4C35-8F4E-92DAB79765D8","SMA ROSO","Kodi"],["58FFA3E0-DB34-4F81-9717-E51944AF74EF","SMA SWASTA KRISTEN ELOPADA","Wewewa Timur"],["BDD809BD-5842-4FDE-9847-08C2C867EECE","SMA Swasta Marapati","Kota Tambolaka"],["888CE608-D40B-412F-A948-BA4A22AD0B72","SMA Swasta Taman Siswa Kodi Bangedo","Kodi Bangedo"],["B7374FDD-421E-47EA-8989-9B8448D73C5C","SMA TAMAN SISWA KODI MAREHA","Kodi"],["9024CA06-A55C-4B08-B805-F5769B16B362","SMA WAILANGIRA","Kodi Bangedo"],["A767C88D-5BE4-4518-9083-4AF63AD11B80","SMA WAIMANGURA","Wewewa Barat"],["188816E5-ABE5-4505-AC7B-848D7ACB8660","SMA WALI ATE","Wewewa Barat"],["DD4C7ACB-08FD-4A15-A694-71C4CA2C7251","SMAN 1 KODI","Kodi"],["C3AAD451-C6B9-44F2-ADA0-F6A8E70DA088","SMAN 1 LOURA","Loura"],["6BBD0693-3A14-4066-A6F6-93349A0259CA","SMAN 1 WEWEWA SELATAN","Wewewa Selatan"],["2EF1626F-DFDE-4561-A5D7-0572FD7F8AEF","SMAN 1 WEWEWA TIMUR","Wewewa Tengah"],["378F411A-0821-46E8-B2EA-1E30072665C3","SMAN 1 WEWEWA UTARA","Wewewa Utara"],["4CC2AA4C-021D-4256-BCFD-A862403B8923","SMAS KATHOLIK ST ALFONSUS","Kota Tambolaka"],["7D948E99-F9B2-4A8D-B9D8-008FE6275274","SMAS MANDA ELU","Loura"],["DF1738DF-B995-4418-BE1A-F1C83C1B9799","SMAS SEMINARI SINAR BUANA","Kota Tambolaka"],["D8AB32E6-8FC0-4AA9-BBCC-E193CE03D603","SMAS ST THOMAS AQUINAS","Kota Tambolaka"],["3A5F0C0B-DC33-4EAD-9F68-21021568DC77","SMAS TAMAN SISWA","Kodi Utara"]]},"240100":{"SMK":[["5A56A830-03B6-446B-B2B6-EBAF5DB046E8","SEKOLAH MENENGAH KEJURUAN NEGERI 1 KUPANG BARAT","Kupang Barat"],["E5A21D67-8D97-4D54-AAB9-120CA62460AF","SEKOLAH MENENGAH KEJURUAN NEGERI 1 TAKARI","Takari"],["DA23283A-178F-437E-8AB2-2CC7A1DFB9FA","SEKOLAH MENENGAH KEJURUAN SWASTA ADVENT NUSRA","Kupang Tengah"],["A115112E-8DE9-4486-9739-7DA311425B05","SEKOLAH MENENGAHKEJURUANNEGERI RESTORASI OELBANU","Amfoang Selatan"],["94A951E6-02FA-4A6A-A891-80C6A83072B9","SMK KENCANA SAKTI CAMPLONG","Fatuleu"],["CE8C1576-C6C5-4A62-98B9-0217F910712E","SMK KRISTEN ELIM NEKMESE","Amarasi Selatan"],["804B87F6-1821-41E6-B617-A322D3E9B761","SMK KRISTEN ELPIDA INFORMATIKA","Kupang Tengah"],["369DF427-B210-4D86-BB19-D3DB97234B54","SMK MARITIM NUSANTARA KUPANG","Kupang Tengah"],["F5A1ED0F-D010-4458-9D2D-C1769849A322","SMK NEGERI 1 AMARASI","Amarasi"],["1A6D050E-B0B2-4CEB-80C5-A39F77B3E0E1","SMK NEGERI 1 AMARASI BARAT","Amarasi Barat"],["BFFDA882-7DF5-4CAB-A8C8-FAFCE6F6C50E","SMK NEGERI 1 AMFOANG TENGAH","Amfoang Tengah"],["D0BB14D8-BB4B-4ACD-9EEC-9851CD5DFFFF","SMK NEGERI 1 AMFOANG UTARA","Amfoang Utara"],["210A09F2-CCF5-4068-A2ED-A3C641CD9EEA","SMK NEGERI 1 TAEBENU","Taebenu"],["E9DE453D-3F96-4975-BD35-3501A649E86C","SMK NEGERI 2 AMFOANG SELATAN","Amfoang Selatan"],["C350C7CD-A7C3-4C4C-B248-6C0979B1C3D6","SMK NEGERI 2 TAKARI","Takari"],["DAF23BBE-B816-4F26-B4EC-A21BD402A7D5","SMK NEGERI BUNGTILU SEMAU","Semau"],["E285F4CC-63EF-419A-BAE1-2566E08E3BDC","SMK PERTANIAN PEMBANGUNAN NEGERI KUPANG","Fatuleu"],["0A1D739B-37E3-43D9-B14D-E0C351399BDB","SMK SWASTA HASAEL","Amarasi Barat"],["7AFD5F0B-5E90-4EEB-B8D7-5DAEE2D5B92A","SMKN 1 AMABI OEFETO","Amabi Oefeto"],["1612B028-0598-4706-9A78-5D9A8C53825B","SMKN 1 AMABI OEFETO TIMUR","Amabi Oefeto Timur"],["867BC8F9-5EF3-46B9-AC46-733FAEE4B296","SMKN 1 AMARASI SELATAN","Amarasi Selatan"],["DA39F4BB-590C-4EFC-8D7B-F665FA8BDF09","SMKN 1 AMFOANG BARAT LAUT","Amfoang Barat Laut"],["1F401EDB-5E78-4051-8A2A-3EA9EBB39D15","SMKN 1 AMFOANG SELATAN","Amfoang Selatan"],["F1645E63-7F11-4257-A79F-17E6C5F0F433","SMKN 1 KABUPATEN KUPANG","Kupang Timur"],["3BF2D321-69F0-4E87-AFAD-E1BD864F7C46","SMKN 2 KUPANG BARAT","Kupang Barat"],["06CB9F27-D496-4BB5-B6DD-89E6FBC238AD","SMKS EFATA SULAMU","Sulamu"],["66D87022-4A1C-41F8-A111-615EB0009506","SMKS KELAUTAN MENTARI KUPANG","Kupang Barat"],["A1E611DE-205A-4E3C-8406-EB381847DDE2","SMKS PLK TITFEN","Amabi Oefeto Timur"],["37800CA3-83A7-4A44-B12C-7EDE136A6D01","SMKS REFORMASI PLUS","Kupang Tengah"],["09396681-46EA-4C95-8F69-1EE6A28C6E66","SMKS TECMATIK PLUS","Kupang Tengah"],["7E4B6811-E5B0-4200-8B70-2DC1287CE381","SMKS TUNAS ISAI","Kupang Timur"]],"SLB":[["461672D4-EE1A-4FB7-8697-4C5F6E8C5CDF","SLB BHAKTI LUHUR BAUMATA","Taebenu"],["D59DC244-4776-47B5-A25A-13A494CE5DAD","SLB NEGERI AM ROIT","Amarasi Barat"],["4F41CA8B-FC99-486C-B093-30056EC85BAA","SLB NEGERI NUSA BUNGTILU","Semau"],["6029CD38-033C-E111-B7EE-2938117AFD02","SLB NEGERI OELMASI","Fatuleu"]],"SMA":[["ADE0FE61-CD9A-4947-A2D6-5337A040810D","SEKOLAH MENENGAH ATAS (SMA) NEGERI 1 AMARASI","Amarasi"],["C4934CD6-4767-4810-BC6C-0049A51CF660","SEKOLAH MENENGAH ATAS (SMA) PLUS KRISTEN REHOBOT OEBELO","Kupang Tengah"],["7DBDC64E-9EF2-47B7-A7D5-F20AC7288178","SEKOLAH MENENGAH ATAS (SMA) TANGAN PENGHARAPAN","Kupang Tengah"],["B9115FE4-EDFB-4AB9-A0E1-09B6C77201DC","SEKOLAH MENENGAH ATAS NEGERI 1 AMABI OEFETO TIMUR","Amabi Oefeto Timur"],["CC40D2A7-4562-4D3F-B5F7-5AF1A49BAAE3","SEKOLAH MENENGAH ATAS SWASTA PELITA HATI","Taebenu"],["4F4F4613-8AF9-49C0-8C77-3C3593B0D641","SMA KRISTEN PANDHEGA JAYA","Kupang Tengah"],["95D827B6-D760-4448-B840-200A3C4A4F67","SMA NEGERI 1 AMABI OEFETO","Amabi Oefeto"],["FA6EE2DE-B1A2-4173-B4BC-72BD5C4A2092","SMA NEGERI 1 AMARASI BARAT","Amarasi Barat"],["9B747FCB-8581-4858-8EFF-1F9036696CE8","SMA NEGERI 1 AMARASI SELATAN","Amarasi Selatan"],["56E8B579-BA82-418C-AAA7-AF90487BD246","SMA NEGERI 1 AMARASI TIMUR","Amarasi Timur"],["417FE047-7010-4B3C-95A1-EEE7375914D4","SMA NEGERI 1 AMFOANG TENGAH","Amfoang Tengah"],["0F52899F-C0CF-4E25-B57F-792DB2E029C5","SMA NEGERI 1 AMFOANG TIMUR","Amfoang Timur"],["D5AA05DB-87F9-4329-8F41-5AC6FA9B4AAB","SMA NEGERI 1 AMFOANG UTARA","Amfoang Utara"],["B0BC7501-2653-4080-95A7-5B652C9D8DAD","SMA NEGERI 1 KUPANG BARAT","Kupang Barat"],["78AAE69F-CE38-4F6A-95B5-875311B43553","SMA NEGERI 1 NEKAMESE","Nekamese"],["FB38E794-A956-4721-8EB3-E97651282F6C","SMA NEGERI 1 SEMAU","Semau"],["DD384C04-0884-42BA-800A-CB33E93F8D1E","SMA NEGERI 1 SEMAU SELATAN","Semau Selatan"],["9703ED3F-2E3F-4F3C-996A-93771F7AD226","SMA NEGERI 1 TAKARI","Takari"],["76C16BBD-4DDD-4749-A595-0FBB31285DE8","SMA NEGERI 2 AMARASI BARAT","Amarasi Barat"],["2C44665E-3484-43D3-9393-368841C49831","SMA NEGERI 2 AMFOANG TIMUR","Amfoang Timur"],["72046CC3-3344-4077-84C3-4CB6C3AA6C6A","SMA NEGERI 2 NEKAMESE","Nekamese"],["5228A46B-0449-4BEB-86C3-0653BA08E56E","SMA NEGERI 2 SEMAU","Semau"],["DB809361-102D-4601-885C-4C5C7292B38B","SMA NEGERI 2 SULAMU","Sulamu"],["BA6FEB32-6AEA-4BB5-BAC6-BB3126A4AA02","SMA NEGERI 2 TAKARI","Takari"],["540AFD45-D899-4E80-B8C7-4EC98DA9934D","SMA NEGERI 3 AMABI OEFETO TIMUR","Amabi Oefeto Timur"],["480847E8-F443-4FEB-942B-70B062474E9C","SMA NEGERI 3 AMARASI SELATAN","Amarasi Selatan"],["40AB82FC-B31B-45CF-8250-70462F9B0C9F","SMA NEGERI 3 AMARASI TIMUR","Amarasi Timur"],["A56748D9-6FE6-4F9D-8476-4D1725710EA7","SMA NEGERI 3 FATULEU TENGAH","Fatuleu Tengah"],["197BEE6D-3AE1-4B07-8AE4-756FB6E3E421","SMA NEGERI 3 KUPANG TIMUR","Kupang Timur"],["6A6035EF-5225-4F2D-9513-D7EECC1986A7","SMA NEGERI 3 TAKARI","Takari"],["64E95D76-696E-4C32-9C70-4ABB94A81F6B","SMA NEGERI 4 TAKARI","Takari"],["5B16DAD0-4D3A-4552-9445-955F85C581BF","SMA PAHLAWAN BINTANG TIMUR","Fatuleu"],["2AE35095-970A-44B3-BB3F-F025AF536B44","SMA SWASTA ADVENT PONAIN","Amarasi"],["D2543145-91E4-40B5-A62D-B0D3C3FCBEDD","SMA SWASTA EFATA SULAMU","Sulamu"],["63E525D6-0C31-479A-97B7-A5B36F55A3E7","SMAN 1 AMFOANG BARAT DAYA","Amfoang Barat Daya"],["D8E6886A-5052-4222-B47E-F4AE0A66E41B","SMAN 1 AMFOANG BARAT LAUT","Amfoang Barat Laut"],["3CB100A3-F7EE-449F-A9E1-79384834F017","SMAN 1 AMFOANG SELATAN","Amfoang Selatan"],["22F036A7-76E4-4708-8BD2-C4A5B682AB28","SMAN 1 FATULEU","Fatuleu"],["999565DF-81AD-47A4-989F-48674706D7A8","SMAN 1 FATULEU BARAT","Fatuleu Barat"],["0B7ADCFF-CAD6-49A9-9AB9-7EE1305F001F","SMAN 1 FATULEU TENGAH","Fatuleu Tengah"],["00B9C2D6-40E5-4DFF-AF85-3376CD168C89","SMAN 1 KUPANG TENGAH","Kupang Tengah"],["FBB76581-FA1C-4699-9834-EEAF808764F8","SMAN 1 KUPANG TIMUR","Kupang Timur"],["C0B1897D-D0F4-4AED-A5BC-50EF8A148F14","SMAN 1 SULAMU","Sulamu"],["14765F18-2912-489A-A4E2-CBB7AC58C186","SMAN 1 TAEBENU","Taebenu"],["253B0289-F9D9-4BAA-90B0-97C2EB9630BC","SMAN 2 AMABI OEFETO TIMUR","Amabi Oefeto Timur"],["F5903BED-BA5B-4DCB-BEFE-3C72A6F169FC","SMAN 2 AMARASI","Amarasi"],["99CEDAFD-2B04-4E7D-B113-F9759FE3FCE8","SMAN 2 AMARASI SELATAN","Amarasi Selatan"],["48C8159A-72D6-47BB-9F0A-DCCC414D7BF0","SMAN 2 AMARASI TIMUR","Amarasi Timur"],["9B5A161A-CA4A-4426-A0A1-E47B29572FF6","SMAN 2 FATULEU","Fatuleu"],["E96D7539-BE1E-4A55-AE1C-98DCE16519F2","SMAN 2 FATULEU BARAT","Fatuleu Barat"],["1EAC12F4-1FFE-4E7D-A929-025AA3A3951F","SMAN 2 FATULEU TENGAH","Fatuleu Tengah"],["1FF12B80-0DDE-4439-BDA8-24CE604E7C08","SMAN 2 KUPANG BARAT","Kupang Barat"],["C454550A-CD8B-418F-896A-184A3942CBB5","SMAN 2 KUPANG TENGAH","Kupang Tengah"],["14D03B1F-87B1-43B9-B871-1F81E12AF156","SMAN 2 KUPANG TIMUR","Kupang Timur"],["DB4C60C7-E92D-4420-AFCA-FF1501C86561","SMAN 2 TAEBENU","Taebenu"],["B1B3F580-3B1F-45A5-B2B5-CA2822318489","SMAN 3 FATULEU","Fatuleu"],["B78EC7C7-948E-47A1-9020-021E2E107242","SMAS ADVENT NUSRA","Kupang Tengah"],["51BACA99-51C1-4050-A42D-00836BC673A2","SMAS ELPIDA","Kupang Tengah"],["A7EBA833-3CAC-4644-9493-94BB94559BBA","SMAS IKARASI OEKABITI","Amarasi"],["213478A1-1A33-47EA-8AF5-95F910CAFFD1","SMAS KRISTEN TARUS TENGAH","Kupang Tengah"],["881947DE-5C82-4D18-8581-3D40DF211713","SMAS KRISTEN TESBATAN","Amarasi"],["54F75BF3-5F18-4000-83EC-8DEA758E6D52","SMAS NUSA TIMOR KIUONI","Fatuleu"],["ECA1641D-87A1-47D2-BFC3-6CF86C6202EE","SMAS REFORMASI PLUS","Kupang Tengah"],["88A79BA5-3252-46CD-9E23-1933C2D14782","SMAS YASMOR PLUS OENONI","Amarasi"]]},"240700":{"SMK":[["19774036-F99E-44D4-B354-BE432AB6D21F","SEKOLAH MENENGAH KEJURUAN  KATOLIK HENDRICUS LEVEN LARANTUKA","Larantuka"],["FCA927EC-2F86-4712-AB55-4C2555BF3693","SEKOLAH MENENGAH KEJURUAN (SMK) ANCOP BERASRAMA LIKOTUDEN","Demon Pagong"],["9628F74C-D41B-4FB7-A874-E9EF9BCAF4BE","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI WITIHAMA","Witihama"],["7DB6A74C-6746-4CDA-B697-25D19A165DD7","SEKOLAH MENENGAH KEJURUAN NEGERI 1 LARANTUKA","Ile Mandiri"],["A9B5193C-C238-41E3-A3C9-E3ADAC9C283A","SEKOLAH MENENGAH KEJURUAN NEGERI I WULANGGITANG","Wulang Gitang"],["025863A9-B425-46E0-B628-625486241FA3","SEKOLAH MENENGAH KEJURUAN NEGERI SOLOR TIMUR","Solor Timur"],["ED06D627-D881-4474-B233-A93FF0DEE904","SMK NEGERI 1  ADONARA","Adonara"],["370190DC-6DFA-4B43-8121-2573A2FA4917","SMK Negeri 1 Titehena","Titehena"],["9E7237B7-9CC5-4E4C-8A42-1AA62C08C538","SMK NEGERI ADONARA BARAT","Adonara Barat"],["57D11393-DF0E-4EE1-A840-80B05008CBE7","SMK NEGERI ILE BOLENG","Ile Boleng"],["57B23C6D-1ACC-412C-B665-2B739D656CB4","SMK SURA DEWA","Larantuka"],["39908296-B69C-43F8-8216-E219E8D0D152","SMK SWASTA BINA KARYA LARANTUKA","Larantuka"],["BB5EC13F-12CF-4E40-BB0E-12E551DD4155","SMK SWASTA BUNGA TANJUNG","Lewolema"],["F79C71B0-0C8B-475A-BC09-19C15322C403","SMK SWASTA LAMAHOLOT LARANTUKA","Ile Mandiri"],["FD96DCE6-7809-4B73-B51B-63314CA22AF4","SMK SWASTA SURYA MANDALA","Adonara Timur"],["9490B513-862E-40DD-8366-57E6FF00B7DF","SMK SWASTA TELUK HADING","Lewolema"]],"SLB":[["E0C3E23A-033C-E111-92F7-7F127055A94D","SEKOLAH LUAR BIASA (SLB) NEGERI WERI","Larantuka"],["AF723CFA-60CF-4385-8F00-BF024C298431","SLB ADIMISTER DULIONAN","Ile Mandiri"]],"SMA":[["EF338073-1BC3-437B-9A1D-AE7894A6A0B1","SEKOLAH MENENGAH ATAS NEGERI 1 LARANTUKA","Larantuka"],["4441C131-B5D9-4AA8-962D-D947DD744694","SEKOLAH MENENGAH ATAS NEGERI 1 TITEHENA","Titehena"],["C03A260B-9F59-4270-81F8-3C7328A00D84","SMA NEGERI 1  LEWOLEMA","Lewolema"],["F857FC76-EF56-4A23-8B8B-F907DB83CBBF","SMA NEGERI 1 ADONARA","Adonara"],["29610A0E-D1C0-46AF-A052-A93E7A646FFC","SMA NEGERI 1 ADONARA BARAT","Adonara Barat"],["40E0F138-8EBE-491E-B601-46891E3D9CD6","SMA NEGERI 1 ADONARA TENGAH","Adonara Tengah"],["F7D52E27-6FE1-44A0-A43D-8FCEFEE3F107","SMA NEGERI 1 ADONARA TIMUR","Adonara Timur"],["B76B95C2-C91C-4C28-88A9-43301075E191","SMA NEGERI 1 DEMON PAGONG","Demon Pagong"],["430F2244-A946-43B6-B0D5-ACB3CC4FF564","SMA NEGERI 1 SOLOR SELATAN","Solor Selatan"],["C8CA9DED-6FED-4C68-B439-93575360DF6D","SMA NEGERI 1 WULANGGITANG","Wulang Gitang"],["23394687-ECB8-4D88-ACA7-B751F2C2350E","SMA NEGERI KELUBAGOLIT","Kelubagolit"],["4DEEF733-5FE7-4CED-9F68-9E4D57D3450E","SMA SWASTA ILE BOLENG","Ile Boleng"],["BFC7283F-621D-4EE6-B318-DEDDBA558071","SMA SWASTA ILE BURA","Ilebura"],["8200A8B0-617E-46FE-9A54-00762A5619C3","SMA SWASTA KATOLIK FRATERAN PODOR","Larantuka"],["852DA57C-B464-4E21-A354-0B7ADB4AF8F8","SMA SWASTA KATOLIK SANTU DARIUS","Larantuka"],["3A9E1425-E8F4-40E4-AC3C-ED84EA51762F","SMA SWASTA MUHAMMADIYAH LAMAHALA","Adonara Timur"],["D090CCFF-1855-4FC0-B4E6-2D3A3EE2C33C","SMA SWASTA PGRI LARANTUKA","Larantuka"],["1BD2FE04-A898-4986-897E-F8D3D31B5641","SMA SWASTA SURYA MANDALA","Adonara Timur"],["5C60CB76-45CE-4325-9E55-406F2666C48B","SMAN 1 SOLOR BARAT","Solor Barat"],["107A075A-2C3C-4D5C-ACB5-0BAB12FDDAAC","SMAN 1 TANJUNG BUNGA","Tanjung Bunga"],["5708E791-F3C8-48E3-9FA0-7B8A0E63FDAA","SMAS KATOLIK LAMAHOLOT","Witihama"],["B69CC7AA-8F37-4698-AFE3-E0A750878473","SMAS PGRI GELEKAT LEWO BORU","Wulang Gitang"],["89E794B6-A152-4A8B-9952-E64A3663F1BA","SMAS SEMINARI SAN DOMINGGO","Wulang Gitang"]]},"241000":{"SMK":[["BB2426DD-7CB7-45E1-962F-EA3803A07473","SEKOLAH MENENGAH KEJURUAN NEGERI BAJAWA UTARA","Bajawa Utara"],["F5D250F9-B815-4860-B0AA-74E252A8CA7C","SEKOLAH MENENGAH KEJURUAN SWASTA SANJAYA BAJAWA","Bajawa"],["A65E70CA-6675-49FB-A29C-4D90104DF775","SMK Bangun Mandiri Soa","Soa"],["E952A24A-F5AF-490E-948E-C969F7F56FCF","SMK KATOLIK St. YOSEPH SOA","Soa"],["3761D0B5-3CFD-4D8D-850E-E4656F081300","SMK NEGERI 1 RESTORASI GOLEWA","Golewa"],["BB5C005E-F7C4-4B6C-8BAE-1FDD2847E4A6","SMK NEGERI 1 WOLOMEZE","Riung Selatan (Wolomeze)"],["0D8ECEAB-D595-44D7-B0F2-9021E522916C","SMK NEGERI JEREBUU","Jerebuu"],["C876A605-B184-4350-9881-02A9F6A0425B","SMK Pelayaran Global Maritim Flores","Inerie"],["87CD69BA-7248-4771-8C87-BD232870EEE5","SMK SANTU BERTOLOMEUS","Riung Barat"],["75E072D7-243B-4337-A5C0-C6BBCCB9FE85","SMK St. AGUSTINUS GOLEWA","Golewa"],["EFDF48F3-A0AD-48A7-880B-27322572467F","SMKN 1 AIMERE","Aimere"],["E41E950F-1D71-4D23-8784-EC72D6F1EDFF","SMKN RIUNG","Riung"],["1B802A33-77E8-45E1-89B0-4781D8FF23B1","SMKS BANGUN MANDIRI","Golewa Barat"],["FC20F2EC-3140-4E41-B181-776197EF0FF4","SMKS PGRI BAJAWA","Bajawa"]],"SMA":[["FD1B807B-FB9B-4458-9775-339C1FC31DA4","SMA Citra Bakti","Golewa"],["F6ECF7A3-B532-47A0-A097-3CF948E0F961","SMA NEGERI 1 JEREBUU","Jerebuu"],["16943D49-2A5C-49F2-A2ED-E4E19A39E309","SMA NEGERI 1 RESTORASI RIUNG","Riung"],["1127E2E2-00DC-4FB5-ADBE-28FC32B67753","SMA NEGERI 2 JEREBUU","Jerebuu"],["68EBB464-2201-48A7-871E-F251D36BD086","SMA NEGERI 2 RIUNG BARAT","Riung Barat"],["48D71A97-9972-4D81-8827-1813754944C5","SMA NEGERI 2 SOA","Soa"],["C32A66DF-4099-456B-9499-85B0567B185E","SMA NEGERI I RESTORASI WOLOMEZE","Riung Selatan (Wolomeze)"],["E1AF4128-3233-49B1-8BE0-5F8CE6DB9924","SMA SEMINARI ST. YOH BERKHMANS","Golewa"],["01FC1AEC-7C18-4EB6-A5E3-701324ACA5B6","SMAN 1 AIMERE","Aimere"],["88EE6E93-5768-4DDE-8AFF-764DEC607B88","SMAN 1 BAJAWA","Bajawa"],["DF6CC67A-7157-4103-9D0E-FD87D656FC2B","SMAN 1 GOLEWA","Golewa Barat"],["30130D53-BC51-4441-A698-CFBB0286ED21","SMAN 1 GOLEWA SELATAN","Golewa Selatan"],["20ADB8C7-9893-4E0B-8D12-4A5C74A35734","SMAN 1 GOLEWA WERE","Golewa"],["09BCD706-EF52-45EA-A34A-F4E9B0D7A1BF","SMAN 1 INERIE","Inerie"],["BE28EC86-73F4-4B3A-9208-02E74FBA140E","SMAN 1 RIUNG BARAT","Riung Barat"],["EC84039B-ABA7-45F7-BDFA-8CE7A0128DF3","SMAN 1 SOA","Soa"],["9B236A26-76E3-4D12-9F5E-BF73DC7A1B1F","SMAN 2 BAJAWA","Bajawa"],["3EF426C8-2391-4EA3-B60C-B77143991A36","SMAS KATOLIK KEJORA RIUNG","Riung"],["F1128BA5-975F-4EA1-9EF7-6806A39FF57A","SMAS KATOLIK THOMAS AQUINO","Golewa"],["5D7BB3F9-6FB6-4228-A8E2-AD089C8455E7","SMAS REGINA PACIS BAJAWA","Bajawa"]],"SLB":[["50B4FAB6-07C4-E111-9BBF-3BF22623695B","SLB NEGERI BAJAWA","Bajawa"],["20A4B8D7-74E4-4BFB-9CB5-FC0978B1D671","SLB NEGERI KASIH SAYANG SOA","Soa"]]},"240300":{"SMK":[["430AEB5D-F173-4A94-B2E3-998DB4196460","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI KOLBANO","Kolbano"],["947A947C-05F3-4367-B5D8-242DCE4F1E8A","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI KUALIN","Kualin"],["E87C6F47-A104-42C0-B42E-2C820E54F476","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI OEHANI","Kualin"],["6F6D48AF-B219-429B-BBF0-E3F3A57FE280","SEKOLAH MENENGAH KEJURUAN EKFIN","Amanuban Barat"],["C01CC758-C822-4E94-8E5A-85E5F91C9C82","SEKOLAH MENENGAH KEJURUAN NEGERI 2 SOE","Kota Soe"],["F21C1F46-AA9C-4F6B-912B-9AE950BA0EC1","SEKOLAH MENENGAH KEJURUAN NEGERI BATUPUTIH","BatuPutih"],["A35D65A6-3E99-4E70-90E6-7AB86859AC33","SEKOLAH MENENGAH KEJURUAN NEGERI MOLLO TENGAH","Mollo Tengah"],["0A576057-0305-444A-A817-439CE8D2C5E2","SEKOLAH MENENGAH KEJURUAN NEGERI OELET","Amanuban Timur"],["DE73BDE7-1814-4F67-9FC5-1B8EA46E25CD","SEKOLAH MENENGAH KEJURUAN NEGERI POLEN","Polen"],["5B1D9C7E-3BFA-4949-B996-347C18464A4F","SEKOLAH MENENGAH KEJURUAN NEGERI RESTORASI MANUFUI","Santian"],["2DD15588-5EB3-49C7-B8E2-55B1B3C31AF1","SEKOLAH MENENGAH KEJURUAN NEGERI SUNU","Amanatun Selatan"],["8173366D-34A8-4D72-BBFA-DB38F920002D","SEKOLAH MENENGAH KEJURUAN NEGERI TUNUA","Mollo Utara"],["B63CBE59-0A25-4863-ADF1-62FAF269921C","SMK BERDIKARI FETOMONE","Mollo Tengah"],["D70D356B-926D-4503-97FB-81A6F9CCB111","SMK BERDIKARI PIKA","Mollo Utara"],["349B4F4F-A335-4AB4-A9BF-C479D0453D98","SMK CAHAYA LENTERA SOE","Mollo Selatan"],["4C9AEEE6-5F44-475F-BC93-EB2DF93BEEBF","SMK Kristen Belle","Kie"],["10953DC4-C418-4301-BA3E-E49743000315","SMK Kristen Huetalan","Tobu"],["29548A59-28C4-4B61-82FE-4AC5C71B50EC","SMK KRISTEN NENAS","Fatumnasi"],["2DF29FAC-C5B1-480C-8011-2DDB8F7D336D","SMK Kristen Nunain","Mollo Barat"],["0FCEFD9B-F83F-492E-B68A-2EAC92B45130","SMK NEGERI BABUIN","Kolbano"],["2C3E934E-BD51-49DC-B129-3C3508443795","SMK NEGERI BASMUTI","Kuanfatu"],["DEE302BE-E7F8-4D02-B539-1D231859A3F4","SMK NEGERI NOEBAUN","Oenino"],["D841C773-685B-49FB-9E5A-CF3EFDB34CD5","SMK NEGERI POLLO","Amanuban Selatan"],["ED8757C2-BB5A-4701-846F-8FA8CB70A52C","SMK Swasta Kencana Sakti Haumeni","Amanuban Barat"],["0E65C760-6AE1-42F9-815D-76574ED28E1B","SMK Teknologi Mahawira Mnelaanen","Amanuban Timur"],["68857554-8554-462E-9BBF-0B964E6E0DA1","SMKN 1 SOE","Kota Soe"],["DF41C0B6-57A2-407E-A6A9-38C10DC77631","SMKN BOKING","Boking"],["2A885EE5-7D48-47A1-B07C-993F3DEFAF56","SMKN OP","Nunkolo"],["BF4988FB-5E91-4CA1-A9C0-E2E0A1258659","SMKN TOIANAS","Toianas"],["CE4F55BA-61F1-4A9F-B546-9FCEE7AFEAEF","SMKS BINA KARYA TUAPAKAS","Kuanfatu"],["D311E96D-F989-4EA7-B38B-1E315D21F46F","SMKS KRISTEN FAUTMOLO","Fautmolo"],["C3F62E6B-14EA-4965-AEF9-89C1EA7AB679","SMKS KRISTEN NIKI NIKI","Amanuban Tengah"],["A47C5541-2C52-4A41-9235-8A8B451AB281","SMKS KRISTEN OINLASI","Amanatun Selatan"],["84288E3C-5D27-4B88-9DC3-834D24A1AE28","SMKS KRISTEN SOE","Kota Soe"],["C8094F92-E834-4A20-BCE0-E36CA53ABA45","SMKS MIFTAHUDDIN OE EKAM","Amanuban Timur"],["DF3B392A-D71D-4199-AE42-54A76739C89B","SMKS PGRI KILOBESA","Amanuban Barat"],["FD35C37C-3FB9-4ADB-BF19-1C9E60C592A8","SMKS TEKNIK ANUGERAH SOE","Kota Soe"]],"SLB":[["D9044AB7-C5C7-402D-9BC2-0085B7D83324","SLB NEGERI MANEKAT NIKI-NIKI","Amanuban Tengah"],["E074E23A-033C-E111-8FE4-C7C62AF4ADD8","SLBN NUNUMEU","Kota Soe"]],"SMA":[["46BEEDDD-542E-4490-9A78-BAD8D3B6D577","SEKOLAH MENENGAH ATAS NEGERI BANAT","Kolbano"],["EAC3F765-67CA-48CA-9147-1E0851F0FD7D","SEKOLAH MENENGAH ATAS NEGERI KIE","Kie"],["818B19FE-C702-4D5B-A355-FD685C44068B","Sekolah Menengah Atas Unggul Garuda Timor Tengah Selatan","Kota Soe"],["B240E481-EBDA-441A-A41D-6DDD14B80141","SMA KRISTEN KESETNANA","Mollo Selatan"],["36D1ECDC-2CD1-461B-8B72-80C6CA224270","SMA NEGERI FATUKOPA","Fatukopa"],["76D0F3EF-8EE4-4B93-9AA9-A4108B17CA95","SMA NEGERI FAUTMOLO","Fautmolo"],["86F203AB-4377-449F-B344-5B69816728D4","SMA NEGERI KIUBAAT","Amanuban Selatan"],["E0C7F138-5397-4627-8E6C-72D20DA31F05","SMA NEGERI KOTOLIN","Kot`Olin"],["F3C43862-A97A-4917-A37B-D60BDB9A993E","SMA NEGERI MATPUNU","Nunbena"],["0FBE5C4F-83E0-4A40-BBBD-A7AD928E9E9C","SMA NEGERI NIANAM","Kie"],["CCCD4308-1DB4-4CDB-A593-187B2B244F64","SMA NEGERI NOEBEBA","Noebeba"],["87D09C7F-DA32-46DC-9448-815B01FF7B5E","SMA NEGERI NUNBENA","Nunbena"],["F88EA5A4-A7AA-4B42-90B0-152D50B76DA2","SMA NEGERI NUNKOLO","Nunkolo"],["619A02F0-9A8D-4E78-B2C8-6756DD0CF9E6","SMA NEGERI PANTOLA","Kolbano"],["C03E7FFB-FD4B-445E-859F-ADCF5DFD37B9","SMA NEGERI RESTORASI FATUAT","Kot`Olin"],["3C00E3FA-4DE5-4ADA-82D3-CEBA9B51BE77","SMA NEGERI RESTORASI PILI","Kie"],["7FDBC6BB-7755-4C7F-BD0B-8B8FA44BFF69","SMA NEGERI SABUN","Boking"],["AFDC4D01-5109-4F7D-992F-F9C2C1F35196","SMA NEGERI SAENAM","Kuanfatu"],["63B4215C-4AC0-4EB6-B68F-288C47520BD4","SMA NEGERI SAHAN","Nunkolo"],["B1A774A9-B8A7-4660-AC65-4F1C1AEDA6A4","SMA NEGERI SALBAIT","Mollo Barat"],["8F66A3AF-5468-46C6-B658-5532AF67533D","SMA NEGERI SAMBET","Toianas"],["DA82593B-A6BA-48B5-B8A7-6B7968322548","SMA NEGERI TOBU","Tobu"],["EE1B0746-15CF-43A7-B055-F90D0664E887","SMA NEGERI TOINEKE","Kualin"],["ACD38D46-FB82-4FBF-9D1D-51F93A7ED971","SMA NEGERI TUPAN","BatuPutih"],["E75E5ED8-3E39-4DCB-B304-9AD0EB6F0F17","SMA NEGERI USAPIMNASI","Polen"],["A71EA9A5-D597-4C24-90E3-25A9538BD8E2","SMA PENABUR PLUS TEAS","Noebeba"],["47AA7B93-CD78-4EFB-8111-2C460FE11EDC","SMA SWASTA AGAPE NUNUSUNU","Kualin"],["9CD8D045-C796-443E-A13C-A0B15703CFF6","SMAN 1 AMANUBAN SELATAN","Amanuban Selatan"],["C9F75263-3CCF-4251-8576-5D4E74010B47","SMAN 1 AMANUBAN TENGAH","Amanuban Tengah"],["85A01833-A5C5-4CF5-A553-7C6A43DB3EB0","SMAN 1 AMANUBAN TIMUR","Amanuban Timur"],["27F55FCB-9DA7-4C55-A708-3E9A9D2A4CCD","SMAN 1 MOLLO SELATAN","Mollo Selatan"],["BDBC37E9-19AC-4860-B00B-B9AA741CE235","SMAN 1 SOE","Kota Soe"],["A381BBFE-EBCD-4F8D-B487-6CB940A3820B","SMAN AYOTUPAS","Amanatun Utara"],["87666E81-D976-4C30-8A15-2D040CBB4521","SMAN BENLUTU","BatuPutih"],["2E42DE70-F067-4897-9F72-C43416333EC4","SMAN BOKONG","Toianas"],["BA1D642C-BD0F-4622-94C1-E61DD7F3556C","SMAN KAPAN","Mollo Utara"],["C26836DE-2D75-4614-9C30-3DD232746461","SMAN Kokbaun","Kok Baun"],["325A4698-6356-4124-8C28-B4FB95F8C238","SMAN KUALIN","Kualin"],["B9576829-819B-491D-BF02-D5E85062CE63","SMAN KUANFATU","Kuanfatu"],["0744A70A-6D42-4754-998A-E4B46976695B","SMAN NOEBANA","Noebana"],["05DE852E-2CFB-44A2-880E-A1F53B9A4EA4","SMAN OELEU","Toianas"],["D4630AAC-83C7-4AC2-B961-98FB3407F4EF","SMAN OENINO","Oenino"],["0C03FD26-1D28-40B9-9258-1F72FDFA13F2","SMAN OINLASI","Amanatun Selatan"],["984B4713-1C11-4349-A8E6-E12A94F6C5BD","SMAN SANTIAN","Santian"],["672FC33D-8CF6-45BC-98C7-CD770FC5ED94","SMAS AL IKHLAS SOE","Kota Soe"],["7FB3044A-3127-43FA-B5C4-260E92F52DBF","SMAS EFATA SOE","Kota Soe"],["DD518051-91A7-4D52-991C-C6E8724866C9","SMAS KARYA SOE","Mollo Selatan"],["7CBE5769-E638-4ECF-8CC7-4B1B4C47A951","SMAS KRISTEN 1 SOE","Kota Soe"],["F3171DC2-D3CA-4F37-BD35-B4971D0BBD99","SMAS KRISTEN 2 SOE","Kota Soe"],["32399D71-5C44-4EF0-8ACF-8BE2BFF58202","SMAS KRISTEN AMANATUN SELATAN","Amanatun Selatan"],["0DCCF8B7-5E82-47A8-91F1-89CCBFD7DFC0","SMAS KRISTEN BOKING","Boking"],["3D671476-3CDF-47F3-A0DF-82E52F4F6473","SMAS KRISTEN KAPAN","Mollo Utara"],["E4945EDA-6C1B-423A-926E-9EE16C2B02CA","SMAS KRISTEN MANEKTO KUATNANA","Kuatnana"],["20211B8E-E3D0-4D8A-99E8-AC69C6109555","SMAS KRISTEN POLI","Santian"],["19E62972-8657-43A3-A061-A4CCC4C01F25","SMAS PGRI MNELALETE","Amanuban Barat"],["325DA456-D235-4252-A375-7EB25BDFCA34","SMAS PGRI OENAY","Kie"],["0EC8C054-9017-4D5E-BB13-790CC48A252A","SMAS PGRI SOE","Kota Soe"],["40DAD251-99E7-432E-A134-C153E79D3C45","SMAS STELAMARIS NIKI-NIKI","Amanuban Tengah"]]},"240800":{"SMK":[["CBD4E13F-7EC3-42BE-ADFC-B165F0FF8285","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI 1 MAUMERE","Alok"],["A0B638D3-9196-461B-BA9D-9F22C33FCD89","SEKOLAH MENENGAH KEJURUAN NEGERI HABIBOLA","Doreng"],["6F7E5A06-B2DA-4B09-BE3F-D569C793608E","SEKOLAH MENENGAHKEJURUANSWASTA BUDILUHURMAUMERE","Alok"],["041096CB-9BFF-490C-BC68-40AC64250BC2","SMK BANK SALLER","Hewokloang"],["1678828B-D1F2-435E-8664-AACFC013E292","SMK CERDAS BANGSA","Kewapante"],["8F3B9AFE-CAF4-422B-AB63-1272D767BBF4","SMK Katolik St. Markus","Paga"],["D0396891-7449-4352-A68A-97AEFBBC1665","SMK Nawa Cita Mego","Mego"],["40075F36-39B2-44D5-AA9F-A2C6AD990DED","SMK NEGERI 3 MAUMERE","Alok Timur"],["CA51F78E-F029-4304-B70D-87E0037377FE","SMK St. Fransiskus Xaverius Maumere","Alok Barat"],["1576984D-0480-48B2-ADF0-A456815D6044","SMK SWASTA KATOLIK SANTO IGNASIUS","Waigete"],["3D1650FC-78DD-4CB8-B7FC-174F762B1F81","SMK TUNAS HARAPAN NITA","Nita"],["BCEA51D6-2C91-4E5E-A9B6-04FBDC64B0DD","SMKN 2 MAUMERE","Alok Barat"],["480339F2-E7DF-4FEC-9F03-D220D22CA9D8","SMKN TALIBURA","Talibura"],["2C12E6DD-612B-4C30-859A-802BBE31F25C","SMKS BINA MARITIM MAUMERE","Nelle"],["BC2AA39E-DFAC-4765-AD44-E3280051A6C3","SMKS KASIH BUNDA","Alok Timur"],["85B42B61-4413-4CE3-BCF0-F50C3BE52F14","SMKS SANTA MATHILDA","Alok"],["5CA0B90A-95D2-48EF-BB6A-E983F2FD7680","SMKS ST ELISABETH LELA","Lela"],["DA2F457A-B21D-4745-8C6F-D4D83C9185D1","SMKS ST GABRIEL MAUMERE","Alok Timur"],["CFD18C8E-6AD9-4BB7-9991-FC3C8A02AAE4","SMKS ST THOMAS MAUMERE","Alok"],["27330091-99CC-408D-B4AE-3B7F989A34CE","SMKS TAWATANA KEWAPANTE","Kewapante"],["27C909FF-2C0B-4B4C-B17B-AC2FB6745B64","SMKS YAPEN RAYS MAUMERE","Alok Barat"],["B024F554-8797-477D-BFF0-0C86DDE54E1B","SMKS YOHANES XXIII MAUMERE","Alok Timur"]],"SMA":[["64C90AB3-6AA3-483C-A4BE-49A131BC1D2D","SMA ALVAREZ PAGA","Paga"],["78DBAA21-1DE6-4BA8-A856-AFB29FD11C43","SMA NEGERI 1 WAIGETE","Waigete"],["94CCD095-48D0-4D82-B5EF-E860B154757A","SMA NEGERI KANGAE","Kangae"],["337804C6-3EB3-48B6-B92A-973F7D3FC4C7","SMA NEGERI MAGEPANDA","Magependa"],["20E9FC1F-55A4-4A7A-9D29-7AF780090189","SMA NEGERI PEMANA","Alok"],["F4A10AC5-72F0-4D11-923F-2B278EE2C08E","SMA NEGERI RESTORASI DORENG","Doreng"],["1CF061F1-804D-4487-9E32-A22B5931578D","SMA NEGERI WAIBLAMA","Waiblama"],["40FC15CE-F626-465A-A655-1F3EAFF0396D","SMA PLK FLORESSTA MAUMERE","Alok Barat"],["94746516-B637-417D-8E9B-3B8CADE9DD40","SMAK FRATERAN MAUMERE","Alok"],["74C724C3-F56B-428F-A8FA-49886BDABD5E","SMAN 1 BOLA","Bola"],["904C248D-D9E0-43CA-ABCE-8E44964618B5","SMAN 1 MAUMERE","Alok"],["3E87E00D-5799-4113-81E2-B9D471F85463","SMAN 1 NITA","Nita"],["2633F49E-9A7D-485D-B8BD-461E2E820D64","SMAN 1 TALIBURA","Talibura"],["AF82802D-3386-4BF5-BF29-A18AE887E4C1","SMAN 2 MAUMERE","Alok"],["9D991594-AEE1-4FA3-AE31-2C2109C9BB39","SMAN ROLE DELU","Paga"],["D764955E-870A-4F44-99E0-88A9F97FB8A9","SMAS BHAKTYARSA MAUMERE","Alok Timur"],["0B1B16B7-AB23-425F-B1E6-FE3AD16852F7","SMAS KATOLIK  ST. JOHN PAUL II MAUMERE","Alok"],["46D04FA1-991F-4A2F-B05B-ADAF6546FC62","SMAS KATOLIK CARITAS","Alok"],["49C57D96-6C27-4F5D-B0AA-FAA4A8E1F37F","SMAS KATOLIK SANTA MARIA RUBIT","Hewokloang"],["0CE81E16-6BA3-4BA5-8CF8-C4E9CB1498BA","SMAS KATOLIK ST. GABRIEL MAUMERE","Alok Timur"],["5F8745F9-E4A5-4623-8A97-9E9E60A576FC","SMAS MUHAMMADIYAH MAUMERE","Alok Timur"],["74DF3AB9-FECF-4F6A-A269-DEB66684464E","SMAS PGRI MAUMERE","Alok Timur"],["B91FDC5E-D2AC-4DF0-B6BE-172154322646","SMAS SEMINARI MARIA BUNDA SEGALA BANGSA","Alok"],["A6F438D7-A790-42AE-B25E-74292C1A7548","SMAS ST PETRUS KEWAPANTE","Kewapante"],["532A0C69-BF03-4A83-AED6-0E39F057AC81","SMASK St. ANTONIUS BOGANATAR","Talibura"]],"SLB":[["14E252FD-D285-41A4-8553-C04C45B6A402","SLB BIMBINGAN KASIH","Paga"],["9002657C-BB3E-E211-B2FB-336D1CB37E63","SLB FLORESSTA MAUMERE","Alok"],["171A0943-5547-4661-B6B3-6212E2525C43","SLB KARYA ILAHI MAUMERE","Alok Timur"],["F009E43A-033C-E111-BDB0-E996E1268FFF","SLB N BERU","Alok Timur"],["90C59DDA-B7D6-E111-91B4-E9EA9F4987C2","SLB/C BHAKTY LUHUR","Alok"]]},"241100":{"SMK":[["BBD17736-2385-460A-8FAE-7BC719BFE6C8","SEKOLAH MENENGAH KEJURUAN (SMK) SWAKARSA RUTENG","Langke Rembong"],["E5182E7D-B111-43D6-8162-07C0CD3C2112","SEKOLAH MENENGAH KEJURUAN NEGERI 1 CIBAL","Cibal"],["B51B55FE-62F6-4444-9630-06E66769B631","SEKOLAH MENENGAH KEJURUAN NEGERI 2 SATARMESE","Satarmese"],["0E31811A-7739-4722-ADD8-C119ED1969F3","SEKOLAH MENENGAH KEJURUAN SWASTA SANTU ANTONIUS RUTENG","Langke Rembong"],["8F76EB2A-9F52-4806-891E-618DFC99D802","SMK Alam Lestari Ruteng","Langke Rembong"],["78AFC09A-AC09-4152-8DBF-FDB24784FD55","SMK Mutiara Bangsa Reok","Reok"],["569F40E1-2EA6-49F6-9CF4-6D27C44E2EC9","SMK NEGERI 1 RAHONG UTARA","Rahong Utara"],["EBA55EE2-092A-463F-97D4-1BA765A77F6E","SMK NEGERI 1 REOK BARAT","Reok Barat"],["4204C711-E9C1-469E-B029-52423900C04D","SMK NEGERI 1 SATARMESE","Satar Mese Barat"],["9223772D-2054-4ACD-8FAF-DEBEFAA8E985","SMK NEGERI BUNG RUTENG","Ruteng"],["D5EFBB55-9EC5-483E-90A4-27EB1FC593F1","SMK NEGERI RESTORASI TIMUNG WAE RII","Wae Ri`I"],["FC5A0B11-8A40-48A8-B49E-4CA6BD3794EB","SMK SADAR WISATA","Langke Rembong"],["44063E76-CC9F-4390-968D-B30D4FC6376D","SMK SWASTA BINTANG TIMUR","Langke Rembong"],["20A4A737-2659-4B6A-8AFB-48A0C1E67757","SMK SWASTA ST. ALOISIUS","Langke Rembong"],["574ACB79-6506-4CAA-BDB1-5087539F58E4","SMKN 1 WAE RII","Wae Ri`I"],["8A665C1B-8747-469A-8873-4B18C3A4147B","SMKS BINA KUSUMA RUTENG","Langke Rembong"],["67666DCB-F2DB-47B1-98D2-09C29C82A9F5","SMKS ELANUS RUTENG","Langke Rembong"],["65CC0DE3-122A-4264-96E6-CA44563F0767","SMKS INFORMATIKA ST PETRUS RUTENG","Langke Rembong"],["8C32EA24-0881-4347-9A5A-EB6F5B5DA2D8","SMKS KARYA RUTENG","Langke Rembong"],["D3636968-CEBE-4B7A-AAA1-1D943505D021","SMKS STA MATHILDA RUTENG","Langke Rembong"],["E1D8402A-A9F2-48D5-823C-CAE048C44176","SMKS WIDYA BHAKTI","Langke Rembong"]],"SMA":[["959C9848-785B-4340-9D79-6CBE7E004CF7","SMA Negeri 2 Ruteng Purang","Ruteng"],["DF0B2F57-177A-4DF0-84A4-5380EF8619E2","SMA Negeri 3 Cibal","Cibal"],["33D6C0DF-0F75-4662-870C-1360FFB428B0","SMAN 1 CIBAL","Cibal"],["143EE77B-9A3A-4925-8709-29074917B9C8","SMAN 1 LANGKE REMBONG","Langke Rembong"],["24B066AB-5C17-4405-8AF2-7F4B2817B1C5","SMAN 1 LELAK","Lelak"],["26540E90-EA07-40F5-B2E1-AC9AAAB9E14C","SMAN 1 RAHONG UTARA","Rahong Utara"],["22371A73-2D27-4AB4-B81F-2A64FFF61958","SMAN 1 REOK","Reok Barat"],["05845097-A144-42CD-BB71-EF962AF063BA","SMAN 1 RUTENG ANAM","Ruteng"],["7932A9B4-A62F-4F9D-B2F6-6A974ED6F0D1","SMAN 1 SATARMESE","Satar Mese Barat"],["6133D115-1197-43E0-A3BA-3D68B46A87A5","SMAN 2 CIBAL","Cibal Barat"],["44432386-6BCD-46A6-A17B-99B3FC170E00","SMAN 2 LANGKE REMBONG","Langke Rembong"],["638A5F7A-F2F5-4E26-8E02-DC761067FF17","SMAN 2 RAHONG UTARA BEOKINA","Rahong Utara"],["6C2C94FC-D339-4E10-90FE-D353D88E8451","SMAN 2 SATAR MESE LANGKE MAJOK","Satar Mese Utara"],["0156B8D8-CAD1-4C6B-A274-5048917A928A","SMAN 3 SATAR MESE","Satarmese"],["07CED8AA-EDFD-4715-BE76-9E3B66B05277","SMAN 4 SATARMESE","Satarmese"],["21318F09-CC0A-460A-AA2D-AD7E6D50B064","SMAS BINA KUSUMA","Langke Rembong"],["B147B718-E378-4D3D-B07D-898701E40CE7","SMAS BINTANG TIMUR","Langke Rembong"],["A9A988B7-1287-4896-B688-3EB7131262B6","SMAS BUDI DHARMA","Ruteng"],["94AEB6CE-F5FF-41AF-9DEA-0E1BE46E55CE","SMAS KARYA","Langke Rembong"],["284F6060-4C2E-4AB9-BA83-612FCDEB6B4F","SMAS SETIA BAKTI","Langke Rembong"],["130571C3-061E-45DC-9278-21970704F5A5","SMAS ST DON BOSCO","Langke Rembong"],["8ABE6352-2693-4FB8-BFAC-D5152B2EBA9F","SMAS ST FRANSISKUS XAVERIUS","Langke Rembong"],["9556B97B-0C2A-4149-BC02-FDFDDF741D37","SMAS ST GREGORIUS REO","Reok"],["C27770D4-1D0E-4DBC-9AE2-0210642B1766","SMAS ST KLAUS","Ruteng"],["B98500CE-87D0-4BC7-B5B4-156E818037B0","SMAS ST MARIA ITENG","Satarmese"],["8AB7083E-B944-4B37-85EA-6602AF909C3E","SMAS ST THOMAS AQUINAS","Langke Rembong"],["ABC2F6D7-B1ED-48B5-A8DB-67F92C0A1EC2","SMAS WIDYA BHAKTI","Langke Rembong"]],"SLB":[["20ACE33A-033C-E111-9AD6-AF75C6E96F0D","SLB A KARYA MURNI RUTENG","Langke Rembong"],["6000E33A-033C-E111-9012-0D47430C143D","SLB Negeri Tenda Ruteng","Langke Rembong"],["B1254F99-C5BA-48FF-AA90-DA705FF9888C","SLB ST DAMIAN CANCAR","Ruteng"],["F092E33A-033C-E111-877C-D35FA7A4D37A","SLB-B KARYA MURNI RUTENG","Langke Rembong"]]},"240900":{"SMK":[["0648899C-E999-41AB-BCD1-6A302C8B9C63","SEKOLAH MENENGAH KEJURUAN (SMK) RESTORASI ST. FRANSISKUS ASISI WONDA","Ndori"],["55118285-0C70-48B9-9A57-1B889D438B11","SEKOLAH MENENGAH KEJURUAN (SMK) SANTO AGUSTINUS ENDE","Ende Timur"],["BF32E46E-0C08-4720-9D93-9940F639FEDE","SEKOLAH MENENGAH KEJURUAN KUNCI ILMU ENDE","Ende Timur"],["EFA8F89E-E93C-4C20-A2DF-7A237C368750","SEKOLAH MENENGAH KEJURUAN NEGERI 6 ENDE","Detukeli"],["2225C23E-B2BE-482E-9519-04F71DCF5BA3","SEKOLAH MENENGAH KEJURUAN SWASTA SANTO VINCENTIUS NDONA","Ndona"],["1C462CB5-1D9C-4245-AB90-9F8630BE7C5C","SMK KARSA MANDIRI","Ndona"],["26B44B0C-7D33-4262-B33E-E07EC663A091","SMK KATOLIK MUKTYACA","Ende Tengah"],["44E75946-B4B5-4B5A-8948-6191005F43C2","SMK KATOLIK YOS SUDARSO","Ende Utara"],["9BC7691B-5994-4EE8-A39A-CBE84C62E1D6","SMK NEGERI 1 ENDE","Ende Timur"],["960B5B72-E3E5-4AE1-BB06-12A9B8A336B5","SMK NEGERI 2 ENDE","Ende Timur"],["9AE38A17-95DC-4B39-B40B-C7A97B52348C","SMK NEGERI 3 ENDE","Wewaria"],["7C3DDFE5-C7BF-4B48-B09B-25585FF7AB16","SMK NEGERI 4 ENDE","Kota Baru"],["E00E0A09-17ED-4DCF-8E10-FA5132DB83F6","SMK NEGERI 5 ENDE","Maukaro"],["6D695D70-E134-4652-909C-9690E386F2E6","SMK NEGERI 7 ENDE","Kelimutu"],["DE1311B8-0877-4897-B387-09ED4974E4F2","SMK NUSA BUNGA ENDE","Ende Timur"],["8A83FE61-4653-46DE-B328-845334AD5409","SMK PELAYARAN ST. PASKALIS","Ndona"],["CF7C78E4-82B9-4294-91EC-64653E392DFF","SMK SWASTA ST. IGNASIUS ONE SEVEN","Lio Timur"],["BB01F4B6-D893-42F1-BE55-3E8B7ECDCB9A","SMK TARBIYAH ENDE","Ende Utara"],["0F0F5F31-DA65-47BE-96A6-5269E8E09482","SMK YOS SUDARSO","Ende Tengah"],["0C507FC1-0D1B-49EE-9FF1-77489C6E1F78","SMKS KATOLIK SYURADIKARA","Ende Tengah"]],"SMA":[["1F222894-F869-4F16-8D1F-085B3BA1264E","SMA ADHYAKSA ENDE","Ende Tengah"],["06A99FB4-EEA5-41A0-804A-66AF8232EA25","SMA ALSIORA ENDE","Ende Timur"],["77402038-15D8-434E-A045-0DC57276F366","SMA DHARMA BAKTI","Maurole"],["3BAF2CCF-2805-4594-9AFA-6ED806CD1475","SMA ISLAM MUTHMAINNAH","Ende Selatan"],["A6B05EA1-6D10-4DFB-B038-FE49525BE50E","SMA KARITAS","Lio Timur"],["0705A874-1A60-4889-8418-B4B41D979DDB","SMA KARYA NANGAPANDA","Nangapanda"],["EBC839E0-E79D-406D-8DEC-556794762942","SMA Katolik Frateran Ndao","Ende Utara"],["1AA224EB-8149-44E6-BBC8-0ECDAF9DF8D1","SMA KATOLIK ST. PETRUS","Ende Timur"],["2EF42128-6760-4C1E-B7E9-E951D7998475","SMA KATOLIK SYURADIKARA","Ende Tengah"],["5CC81E86-4F37-428B-AADA-50DCDF5851B1","SMA KATOLIK TARUNA VIDYA","Ende Tengah"],["EB6AEB74-533F-435F-8932-CE298440DA6F","SMA MUHAMMADIYAH ENDE","Ende Utara"],["4B10AAC8-DE66-4630-8B0F-7C77D1BC5218","SMA NEGERI 1 ENDE","Ende Tengah"],["943BFF87-55EA-44BD-AB07-E7B73DE1C89D","SMA NEGERI 1 NANGAPANDA","Nangapanda"],["B4BFF51E-D9D3-4F4B-97A7-ACFB2DDCC854","SMA NEGERI 1 WOLOWARU","Wolowaru"],["A2963D0B-0ED4-43D7-AD24-676AEF07C4A6","SMA NEGERI 2 ENDE","Ende Utara"],["BCE84440-B614-4FC8-BB28-6A5F0250BDEF","SMA NEGERI DETUSOKO","Detusoko"],["FC1A48D1-C9B3-44BA-8E1F-A2B9513D2765","SMA NEGERI MAUROLE","Maurole"],["D6F4C8E6-EF33-4165-9B62-3DC51DE5F325","SMA NEGERI NDONDO","Kota Baru"],["740946B8-F0A0-46E3-ACC3-850E300B6DD5","SMA NEGERI PULAU ENDE","Pulau Ende"],["BE5D6ACE-0354-4A07-B229-1E7BCFED9FD4","SMA NEGERI WELAMOSA","Wewaria"],["11D882D1-6BF4-4FB2-BBC4-8CAD970B7E2D","SMA TRI DHARMA ENDE","Ende Tengah"],["036719EC-D9CE-4F2A-B275-704D8694C853","SMAN WOLOJITA","Wolojita"]],"SLB":[["E0D7E23A-033C-E111-8A9C-B9ED513AB3E9","SLB NEGERI ENDE","Ende Selatan"],["6289A2F8-C13E-4455-8507-A0D1E78E0481","SLB NEGERI TUNA GRAHITA (C) ENDE","Ende Tengah"]]},"241800":{"SMK":[["F22C8FF6-39DC-4251-84DC-F0DCBC40C697","SEKOLAH MENENGAH KEJURUAN NEGERI 1 MAMBORO","Mamboro"],["2B5BF53F-6B64-4331-A58F-8A085C0B36E9","SMK NEGERI 1 UMBU RATU NGGAY","Umbu Ratu Nggay"],["F11D8FC6-3CA7-4847-B320-923C2DCA260D","SMK NEGERI 1 UMBU RATU NGGAY TENGAH","Umbu Ratu Nggay Tengah"],["98EE2F03-63F6-475B-B6E5-17E29C4B8D25","SMK NEGERI 1 WAIBAKUL","Umbu Ratu Nggay Barat"],["CDFDCEF5-7F77-4EE8-87AE-55F59631743C","SMK ORA ET LABORA","Mamboro"]],"SMA":[["C1AD73B6-CF93-4400-A87D-0D7B4D600648","SMA KRISTEN WAIBAKUL","Katiku Tana"],["22F2AFCC-FB08-49C1-9DEF-86175389909E","SMA NEGERI 1 RESTORASI UMBU RATU NGGAY","Umbu Ratu Nggay"],["ADCEAA98-B827-48CC-A76A-247075620937","SMA NEGERI 1 UMBU RATU NGGAY TENGAH","Umbu Ratu Nggay Tengah"],["82A61B0E-7A6A-439E-BC71-DC6D0BE8BA36","SMA NEGERI 1 WAIBAKUL","Katiku Tana Selatan"],["D978181F-5DE1-47B9-96E9-F8B406B5249C","SMAN 1 MAMBORO","Mamboro"],["1161FB0D-C219-48A9-AA3E-BBF1E259165E","SMAN 1 UMBU RATU NGGAY BARAT","Umbu Ratu Nggay Barat"]],"SLB":[["90FF3F50-56FD-E111-BCE6-BBD89026C2A3","SLB Negeri Waibakul","Katiku Tana Selatan"]]},"241200":{"SMK":[["0E517AF7-829B-4E6A-BD51-71644B523F0B","SEKOLAH MENENGAH KEJURUAN NEGERI 9 MAHU","Mahu"],["1BD4E58E-33B8-466D-9C74-3FD6413EDCAF","SMK HARANI TRANSFORMASI RINDI","Rindi"],["23A537D3-14AE-456E-A6AA-C06D5CD1B427","SMK NEGERI 1 PANDAWAI","Pandawai"],["95D1A8C2-5D84-4B71-B75D-19B96E05E718","SMK NEGERI 1 TABUNDUNG","Tabundung"],["027B3CDB-1B78-45C0-80B1-0C06CF677FA4","SMK NEGERI 1 WAINGAPU","Kota Waingapu"],["975CF8CF-4447-4CDD-BBB7-FB46F6657C6B","SMK NEGERI 2 WAINGAPU","Kota Waingapu"],["68059CD5-A153-4299-BC4F-2089A063BB3F","SMK NEGERI 5 WAINGAPU","Kambera"],["3FC2A00D-1484-44AD-B528-AC728D0B3B59","SMK NEGERI 6 KARERA","Karera"],["99DDA47E-6B2B-4DAE-BB54-B96B2B0D4F13","SMK NEGERI 7 RAKAWATU","Lewa"],["40B7FC84-A18B-42C9-9F72-71166F5DA679","SMK NEGERI 8 KAMBATA MAPAMBUHANG","Kambata Mapambuhang"],["AEC7F496-3125-40B0-BDD2-5348473D7F4E","SMKN 3 PAHUNGA LODU","Pahunga Lodu"],["579993FC-F459-465D-95E1-841934239C6E","SMKN 4 LEWA","Lewa"]],"SMA":[["C6D86FA6-4DA7-4F74-91A1-5D4F87853FF4","SMA KATOLIK ANDA LURI","Kota Waingapu"],["4C300F9C-7882-4099-8BA3-FE0B70949DF1","SMA KRISTEN PAYETI","Kambera"],["DF147705-8FBD-4F86-868E-736E999063C0","SMA MUHAMMADIYAH WAINGAPU","Kota Waingapu"],["9CF3567F-50EC-4609-9CC8-0F19FA9A1AFD","SMA NEGERI 1 HAHARU","Kanatang"],["28B9DBD7-3A6F-4103-8BF6-BAEB8790C594","SMA NEGERI 1 KAHAUNGU ETI","Kahaungu Eti"],["FD16491C-C27B-4A5D-94C3-EC1F82788D55","SMA NEGERI 1 LEWA","Lewa"],["954AF755-449A-486F-A669-C8CDC543097F","SMA NEGERI 1 NGADU NGALA","Ngadu Ngala"],["9A9A3F98-5539-4F92-A2FE-A893793B18FF","SMA NEGERI 1 NGGAHA ORI ANGU","Nggaha Ori Angu"],["6D86F639-7854-4FC0-8111-2835F2969E4C","SMA NEGERI 1 PABERIWAI","Paberiwai"],["8555EE2C-FD96-4776-BD44-E00E2BBA2B4F","SMA NEGERI 1 PAHUNGA LODU","Pahunga Lodu"],["03B716D8-2794-4C0E-8DB0-C120BCC057FA","SMA NEGERI 1 PANDAWAI","Pandawai"],["8FE4895A-127B-4D89-8FA4-DE9AAE852730","SMA NEGERI 1 RINDI","Rindi"],["F2D31238-35EF-457E-8F10-9146C76679E8","SMA NEGERI 1 RINDI UMALULU","Umalulu"],["6E5E1EEE-5F3D-4A05-9EE3-362793E7263F","SMA NEGERI 1 WAINGAPU","Kota Waingapu"],["78EAB5E2-4809-4916-8412-BE334F76434E","SMA NEGERI 1 WULLA WAIJELU","Wulla Waijelu"],["8C7233AB-C6D6-426F-B76F-B40A0FB2B4A5","SMA NEGERI 2 HAHARU","Haharu"],["C00115BB-CDD9-42F4-AA89-1FBF656BA8CC","SMA NEGERI 2 UMALULU","Umalulu"],["A7161FAD-F30E-464F-A240-D5C47C803F66","SMA NEGERI 2 WAINGAPU","Kota Waingapu"],["35893F9F-3D09-48F0-AB4B-C6DD8988A3E0","SMA NEGERI 3 WAINGAPU","Kota Waingapu"],["F43D9E05-F9B8-4B94-8B8B-9D6D07D72F8C","SMA NEGERI KATALA HAMU LINGU","Katala Hamu Lingu"],["6213222D-F78A-4F40-A7A6-E97EBB309472","SMA NEGERI LEWA TIDAHU","Lewa Tidahu"],["296755C2-8F06-4449-801A-C28919306D2C","SMA NEGERI MATAWAI LA PAWU","Matawai La Pawu"],["5D4F0980-1556-4823-9C46-00794FB0BBD6","SMA NEGERI PINU PAHAR","Pinu Pahar"],["5761FF10-9DF4-4246-B5F3-10A07B5A6072","SMA PGRI WAINGAPU","Kota Waingapu"],["63BD8345-2BA6-4210-BAFB-128D4642E743","SMAN 1 KAMBERA","Kambera"]],"SLB":[["80327B96-10FF-E111-A8B1-2305C281536A","SLBN KANATANG","Kanatang"]]},"246000":{"SMK":[["9A767DDF-7DC5-485B-AA29-B04F6EE60A91","Sekolah Menengah Kejuruan Swasta Swastisari Kupang","Kota Raja"],["C5903A70-BAEE-4F51-9973-645FB53DEE20","SMK 20 DESEMBER","Kelapa Lima"],["83FE8554-66D2-44AF-A2D8-2E005D8B0364","SMK UYELINDO KUPANG","Oebobo"],["6B58B1AD-49DA-4C96-93AA-C9522C04AF71","SMKN 1 KUPANG","Oebobo"],["084566ED-F8EA-4D15-B248-0E4D6953EAC1","SMKN 2 KUPANG","Kota Lama"],["E37BA930-1BC8-4712-B9CB-5437212013C7","SMKN 3 KUPANG","Kelapa Lima"],["567252CC-51A3-462F-8D7E-936B94609293","SMKN 4 KUPANG","Oebobo"],["946E32A8-51A1-4093-A27E-C8EB8EE9A284","SMKN 5 KUPANG","Kota Raja"],["FADA5330-1BF2-40DA-B51E-826795449100","SMKN 6 KUPANG","Kelapa Lima"],["82C1AAD7-DFF8-4A14-A75A-26EE8226FBE6","SMKN 7 KUPANG","Alak"],["37F4436F-6291-4BA5-A0A3-8B5426FCA08D","SMKN 8 KUPANG","Maulafa"],["C6745D43-D5AC-490D-8381-349821F49F47","SMKS CAHAYA PUTERA KUPANG","Kelapa Lima"],["59BDB7C6-7630-4073-9C6A-C6D4C8D83CBE","SMKS EFATA KUPANG","Kota Lama"],["2E93BDBC-3787-4413-AA94-0E842ED95D1E","SMKS KARYA KUPANG","Oebobo"],["F7B75B05-B3F8-404E-83F6-0920AE34879B","SMKS KENCANA SAKTI","Kelapa Lima"],["E9D96984-B058-43E3-A191-F4A3C5430E04","SMKS KRISTEN 1 KUPANG","Kota Raja"],["12B2C583-41CC-4304-ACB1-AD3445054153","SMKS KRISTEN 2 KUPANG","Kota Raja"],["C6FBBFA6-73E8-475F-BF88-5D9E5005B565","SMKS MENTARI KUPANG","Kelapa Lima"],["AADA26DB-D3D7-45AF-9D55-84F634966B2E","SMKS MUHAMADIYAH KUPANG","Oebobo"],["A1CD24D0-D33C-4637-9D62-90A50E71F540","SMKS PELAYARAN KUPANG","Kelapa Lima"],["5AEF9DD8-1A8E-447C-A34F-32B5926278D1","SMKS WIRAKARYA KUPANG","Oebobo"]],"SLB":[["4047E43A-033C-E111-898E-9321E32C2741","SLB ASUHAN KASIH","Kelapa Lima"],["2067E33A-033C-E111-9708-E97EFB4ED000","SLB N PEMBINA KUPANG","Kelapa Lima"],["2357EC18-A472-48DE-B28B-DD94ABAD915E","SLB NEGERI AUTIS","Maulafa"],["607DE33A-033C-E111-A543-9567A6A551D1","SLB NEGERI KOTA KUPANG","Kelapa Lima"],["B954717F-83F3-4E36-9BB1-04D59E840F57","SLB NEGERI KOTA RADJA KUPANG","Kota Raja"],["5063D28B-BBC0-4717-BA5F-B99F03E88BEF","SEKOLAH LUAR BIASA (SLB) BINA MANDIRI","Kota Kupang"]],"SMA":[["EAE31962-14F5-4726-8046-85F11CB80A04","SEKOLAH MENENGAH ATAS KRISTEN KASIH YOBEL KUPANG","Oebobo"],["E4834B47-64EA-4221-B650-49F6D37CEE18","SMA DIAN HARAPAN KUPANG","Oebobo"],["37CE0517-5BB5-4B18-9FA6-5ED768D0D9FD","SMA KATOLIK GIOVANNI KUPANG","Kota Lama"],["B276853D-E4BE-4220-B92E-D0C647016958","SMA KI HAJAR DEWANTORO","Oebobo"],["360CA97C-A75A-4FE5-999A-83E3F60592E7","SMA Kristen Citra Bangsa Mandiri","Oebobo"],["6D493386-E787-48F3-AEEA-3170C0C61D16","SMA Kristen Tunas Gloria","Maulafa"],["2829B342-E15E-4EBF-9F7A-DD30C7D862A8","SMA Negeri 12 Kupang","Alak"],["0111CA91-8399-420D-B2C8-7431DD1F6A9C","SMA NEGERI 13 KUPANG","Alak"],["C94AB6B3-8DD8-446C-8220-E6CFEA4CCE9B","SMA NEGERI KEBERBAKATAN OLAHRAGA FLOBAMORATA","Oebobo"],["0329919D-3389-4EEC-93D0-A46F1D9EC064","SMA PLUS MASA DEPAN MANDIRI","Alak"],["EDDF7C9C-E880-40AD-8FAF-BF7A31E5724E","SMA STO. ARNOLDUS JANSSEN KUPANG","Oebobo"],["8F5967D1-C15F-4139-B5D7-1F75E4E89817","SMA SWASTA ABDI KASIH BANGSA","Kelapa Lima"],["7BADA786-CA0E-4DE6-A3F8-B7E3ADAED3C6","SMA SWASTA NESI NEONMAT","Kota Lama"],["CAE11F68-18FC-4849-B65D-060828A4A68D","SMA Swasta Sta. Familia Sikumana Kupang","Maulafa"],["B326C202-D4EA-4290-85A8-B5E8CB58E380","SMA TIGA PUTRA","Alak"],["5AE5BCD8-2052-4047-B306-16829244CBBC","SMA TUNAS HARAPAN","Alak"],["F2692F56-94A4-47EC-8C7E-004A06284E24","SMAN 1 KUPANG","Oebobo"],["97FED8F9-7702-4BAE-8B5A-A1130BB2A343","SMAN 10 KUPANG","Maulafa"],["7B865301-477E-4B12-A485-8B658A6305F0","SMAN 11 KUPANG","Maulafa"],["22C82DB1-C02B-49AB-B7FA-7104AA23DA58","SMAN 2 KUPANG","Kelapa Lima"],["54633A09-E276-4F70-B313-C1D271FCB37F","SMAN 3 KUPANG","Oebobo"],["3CFE1FAE-D66D-412A-98E2-A09B220AA203","SMAN 4 KUPANG","Kelapa Lima"],["8B1F46DE-683E-4122-9C2B-F64B3D110C49","SMAN 5 KUPANG","Oebobo"],["F746BB59-1FEB-4E05-97AC-61382BE518BE","SMAN 6 KUPANG","Maulafa"],["841FD6FA-9134-480B-8DB3-5BC80133B861","SMAN 7 KUPANG","Maulafa"],["80FCBE2D-4B42-4F98-B003-09BE2C3AB1EE","SMAN 8 KUPANG","Alak"],["5C42B2B9-C56D-4228-8FFE-A4A79E669ACE","SMAN 9 KUPANG","Kelapa Lima"],["CD1689CF-33F2-4B41-B9AD-B8F8059AC8AC","SMAS BERINGIN","Maulafa"],["B3417DAC-ACF6-4127-A09B-B3101114AC3F","SMAS EL TARI","Kota Raja"],["3612CE2D-FAE9-4803-BE19-D179F2AFAFAD","SMAS FLOBAMOR","Alak"],["31E2556F-A585-4B69-8E76-DA8225B2BAD6","SMAS KATOLIK ST CAROLUS","Maulafa"],["8E9E003A-6219-43FF-8BBF-31F07173C3AC","SMAS KRISTEN 1 KUPANG","Maulafa"],["441AC29C-251E-452E-9FD2-39E3272F6FD9","SMAS KRISTEN 2 KUPANG","Kota Raja"],["1B74EC9A-3616-4B61-9C1A-758537F08D78","SMAS KRISTEN GENERASI UNGGUL","Kota Raja"],["6319E987-CD31-4F27-B495-CE2E6B8B3BD5","SMAS KRISTEN MERCUSUAR","Kota Raja"],["4BB5874C-EEA6-4B7A-8D25-9C8B2C7C8F2A","SMAS MUHAMMADIYAH KUPANG","Oebobo"],["699C14EE-2337-48AA-8441-A81D3D02D1C3","SMAS NCIPS","Maulafa"],["9F8B178C-BBDC-4763-A3C0-A5CA7197CD2E","SMAS PGRI KUPANG","Kota Raja"],["15DE18CE-592C-4089-9F3E-7F7D00B4A842","SMAS PLUS OLAHRAGA NUSA TIMOR","Alak"],["282FE261-F394-4E88-879F-A7FC2A814682","SMAS SEMINARI ST RAFAEL","Oebobo"],["ED58E58B-584D-47D0-A287-3E9D681F0194","SMAS SUDIRMAN","Maulafa"],["4B623015-394A-403A-9B14-5220380312ED","SMAS TELADAN","Maulafa"],["92369F6A-6520-43EA-9053-3AC06F440250","SMAS TIMPOLMAS","Oebobo"],["2DF4A5E9-21C2-47D4-961A-34C30B4A0ECC","SMAS TUNAS BANGSA","Kelapa Lima"]]},"240400":{"SMK":[["FC5CEE4E-3E42-4F3E-9288-C040FE4CF0F7","SEKOLAH MENENGAH KEJURUAN (SMK) ADIPUTRA TIMOR MANDIRI","Kota Kefamenanu"],["B672E73F-3FDF-480B-BDAC-16082403E0C0","SEKOLAH MENENGAH KEJURUAN (SMK) NEGERI OEOLO","Musi"],["26188400-B018-4F05-8A23-8626D70FA575","SEKOLAH MENENGAH KEJURUAN (SMK) SURYA KASIH","Insana Barat"],["AEDE1C9F-D199-4E03-8C3B-62BBCDE507F4","SEKOLAH MENENGAH KEJURUAN NEGERI EBAN","Miomafo Barat"],["12F6D13F-E453-4AE7-BC6F-1F666213D31A","SMK BINTANG KEFAMENANU","Kota Kefamenanu"],["10C3100D-F0B8-40B0-92FD-ED136E80513F","SMK CLARENT KEFAMENANU","Kota Kefamenanu"],["76079E8E-A6AF-4C46-872F-4FA583FEB71D","SMK INTAN","Kota Kefamenanu"],["D91E46DF-4344-4988-9076-99A80DCA0252","SMK KESEHATAN SUARNA HUSADA","Biboki Anleu"],["44BC9A69-464D-406D-A47C-8B87276CCC0E","SMK NEGERI 1 KEFAMENANU","Kota Kefamenanu"],["0A378D53-EB33-4B55-9020-98F99DFA2F88","SMK NEGERI FEOTLEU","Biboki Feotleu"],["F3D74497-D81C-417F-B519-77E37B62A617","SMK NEGERI HARNENO","Biboki Anleu"],["CE3EE227-AC71-44C2-B10A-CDE7DD358ECA","SMK NEGERI INSANA BARAT TUAMAU","Insana Barat"],["436E1D11-9AA5-4977-B90D-F8F10849410B","SMK NEGERI NOEMUTI","Noemuti"],["EABF8F1C-7E88-4728-BFE9-E257308D575C","SMK SUARA TIMUR TUNBABA","Miomafo Timur"],["32EE6196-D2F6-4965-B132-15D252262416","SMK SUARNA WISATA TES","Bikomi Utara"],["EEF65C4B-EAE3-42AF-8E7F-89A6C86BB1BA","SMK SWASTA KOLBESI TIMOR","Biboki Selatan"],["9D508858-E374-430F-AF85-0D566A7E5A63","SMK SWASTA ST. MARIANUS FAFINESU","Insana Fafinesu"],["A4EC300C-146D-4FA0-8583-53CF1FFB6FD5","SMK SWASTA SURYA PERMATA EBAN","Miomafo Barat"],["A9F59E98-E7A2-4445-9975-AEA1EF582858","SMK TEKNOLOGI MULTI TALENTA","Bikomi Selatan"],["ABE7BCED-42F6-48A4-856F-5695DE516AA1","SMK TRIKARI","Miomafo Tengah"],["64F3FF9A-2205-493F-A3B2-C8508923F4C3","SMKN BIKOMI SELATAN","Bikomi Selatan"],["CAA32C5B-D88A-4C00-AD17-BB09803E8120","SMKN NIBAAF","Noemuti"],["D11433F3-EFB5-446B-981D-61BDB53BA0DA","SMKN PAISANAUNU","Biboki Tanpah"],["EC306900-44D8-4058-8A6D-BDCE60B4FC3D","SMKN PERIKANAN WINI","Insana Utara"],["0043635B-0F0A-45E9-B46C-69D9D6498965","SMKS DUA PUTRA BIINMAFO","Miomafo Tengah"],["1937A4CF-21FE-47B9-A960-5ADE027AD4FC","SMKS KATOLIK KEFAMENANU","Kota Kefamenanu"],["028FCD79-8BCE-425F-A006-E4C0B4A2BA75","SMKS KATOLIK ST PIUS X INSANA","Insana"],["71BE4B6E-1245-43A6-BF8F-5191CC30CEDB","SMKS ST. AGUSTINUS","Kota Kefamenanu"]],"SLB":[["A088E23A-033C-E111-8D3C-1FC7E574DFE6","SLB NEGERI BENPASI","Kota Kefamenanu"],["BEE3CE9F-8A06-4EB0-B262-CB57BE8D39B2","SLB NEGERI NITSAE","Bikomi Selatan"]],"SMA":[["70618C2C-9218-4198-83C4-A56D157EC7D9","SEKOLAH MENENGAH ATAS (SMA) SWASTA KATOLIK WARTA BAKTI","Kota Kefamenanu"],["62C98A32-C897-4A52-9D7A-0748773375DD","SMA FIDES QUAERENS INTELLECTUM","Kota Kefamenanu"],["4D3A8652-2015-421F-A791-71FC0CB2F7B6","SMA KATOLIK SWASTA St. FRANSISKUS XAVERIUS HARNENO","Biboki Anleu"],["AB913ED9-DF7B-439A-8560-3F8D409FAD0C","SMA KRISTEN PETRA","Kota Kefamenanu"],["931C628D-4E9C-4726-AA67-5C71F9350B50","SMA NEGERI 3 KEFAMENANU","Kota Kefamenanu"],["D5AF6ED0-E8B8-4E31-A842-99B5873AC52C","SMA NEGERI BIKOMI UTARA","Bikomi Utara"],["806743F9-5102-416C-BD2E-F785CBEB630A","SMA NEGERI BININO","Bikomi Tengah"],["AA1153AD-D04D-44DE-BE09-6AF9659AB2F2","SMA NEGERI MIOMAFFO TENGAH","Miomafo Tengah"],["F5DA6DD1-3647-4F07-866A-C43002A95368","SMA NEGERI NOEMUTI TIMUR","Noemuti Timur"],["16666AC8-2D16-4FF6-B2A7-5991F65B38A7","SMA NEGERI OEKOLO","Insana Utara"],["2BC9E54B-ABFC-4823-900A-E557A8DF71A3","SMAK. ST. GABRIEL NOEMUTI","Noemuti"],["2A03C3AA-02F6-4024-AF7E-B93DAF03FE1C","SMAN 1 INSANA","Insana"],["79B2A1B1-8BC2-4FBE-94EF-8A16F3890E4C","SMAN 1 KEFAMENANU","Kota Kefamenanu"],["6537984B-EA52-4576-8B54-D9CA1881A96D","SMAN 1 TAEKAS","Miomafo Timur"],["89FB4247-5218-4AD4-A9C3-645DBBEE4390","SMAN 2 KEFAMENANU","Kota Kefamenanu"],["4F741B0F-50C6-4F25-B7C0-94E50C92F40F","SMAN BIBOKI ANLEU","Biboki Anleu"],["B70DE8E7-A50E-49EE-9AAD-DD337F43E929","SMAN BIKOMI NILULAT (PERSIAPAN)","Bikomi Nilulat"],["9097378D-574B-4C17-95EF-696EB9E530C2","SMAN FAFINESU","Insana Fafinesu"],["F1BA437A-89F1-4B98-95D0-BEFC6DA2FBD2","SMAN INSANA BARAT","Insana Barat"],["8C565855-0A54-4F4B-A0F3-65DF34DA1634","SMAN INSANA TENGAH","Insana Tengah"],["00D0CE8F-C552-46E6-A567-CC9007F4A980","SMAN LURASIK","Biboki Utara"],["615A8BC9-3F1A-44A6-8C3F-892D96190089","SMAN MANAMAS","Naibenu"],["630F8977-87FE-4B73-ABB2-9A4D5EEBD89F","SMAN MANUFUI","Biboki Selatan"],["6DAB5C7B-D3C5-49A3-860E-1570D6715CA3","SMAN MUTIS","Mutis"],["9229BF8F-F919-4DF6-A059-CED3F57C85A4","SMAN MUTIS EBAN","Miomafo Barat"],["9FA0474B-D5D9-4CA2-8ECF-2BAD064D4B33","SMAN NOEMUTI","Noemuti"],["D8F59D95-B57A-41EE-A9BC-6A43A99C2B24","SMAN OENOPO","Biboki Tanpah"],["007176B3-1913-4218-A92F-9E2F82F82BEF","SMAN PANTURA","Biboki Moenleu"],["8CCA4984-CADD-44BC-B444-EEFBE6FB88FD","SMAS DHARMA AYU","Kota Kefamenanu"],["486140D2-037B-4DF6-B094-B07F02B2523F","SMAS PELITA KARYA","Kota Kefamenanu"]]},"240500":{"SMK":[["2CF59B56-0380-4085-819F-CA6EC998CA46","SEKOLAH MENENGAH KEJURUAN NEGERI 3 ATAMBUA","Atambua Barat"],["AE3AEFF6-973C-4505-8BD6-E12A8866EB6B","SMK CARTINTES ATAMBUA","Atambua Selatan"],["8E797174-198A-4703-8FAA-0FD5073204E1","SMK KATOLIK ST YOSEF NENUK","Tasifeto Barat"],["E7E83CA4-DC09-4782-98AA-296021A46323","SMK NEGERI KAKULUK MESAK","Kakuluk Mesak"],["44C8DE8F-6EFE-4065-8B55-4C2087EFC82E","SMK NEGERI PERBATASAN LAMAKNEN SELATAN","Lamakmen Selatan"],["6BF2FAA9-5583-40A5-9586-AC0EBB2C6E8A","SMK NEGERI PERBATASAN RAI MANUK","Rai Manuk"],["81E2811B-DDC3-4AE4-8C19-85DE980285E4","SMK NEGERI RAIHAT","Raihat"],["CF6FB0CA-F85A-4489-87D7-51E25C1AFDAD","SMKN 1 ATAMBUA","Atambua Selatan"],["B670BA38-CC9D-4DC9-8766-FCCF973C5BD9","SMKN 2 BELU","Tasifeto Timur"],["17DC2D96-9BC7-49B6-8987-EE910B05C691","SMKS KATOLIK KUSUMA ATAMBUA","Kota Atambua"]],"SLB":[["A0C65895-CBC2-E211-A2A2-AF07B28BE357","SLB BHAKTI LUHUR","Atambua Barat"],["609CE23A-033C-E111-9AEE-F704EF39004D","SLB NEGERI TENUBOT","Kota Atambua"]],"SMA":[["EE9578F0-5DA3-42A9-B999-B61D093D06B6","SEKOLAH MENENGAH ATAS IL  KAPTEN","Tasifeto Timur"],["FA380B6D-B967-4675-9D62-D00A6B98410E","SEKOLAH MENENGAH ATAS SWASTA ST. BERNADETH PERBATASAN","Lamakmen"],["337470F5-61AE-4157-BAC7-2655D89FE92D","SMA NEGERI 1 WELULI","Lamakmen"],["EE381FA2-45BC-49D2-90A1-9270CBC0FBBC","SMA NEGERI 2 ATAMBUA","Tasifeto Barat"],["5DD8139F-D771-4D38-A30B-E01AAB2CA7B3","SMA NEGERI 2 TASIFETO BARAT","Tasifeto Barat"],["05099DF1-8F46-4364-A57A-48017855B805","SMA NEGERI 2 TASIFETO TIMUR","Tasifeto Timur"],["7E07B972-72AD-4B03-AD6B-F74A5258BCEB","SMA NEGERI 3 ATAMBUA","Kakuluk Mesak"],["2C7EEA1A-7287-46AD-81B6-C03EE0D23670","SMA NEGERI 4 ATAMBUA","Atambua Barat"],["920811AB-D0D8-468B-A006-05FFE001882D","SMA NEGERI KAKULUK MESAK","Kakuluk Mesak"],["A44EBBA8-5F91-407A-A98F-6354208FBFA7","SMA NEGERI LASIOLAT","Lasiolat"],["3AEE7C8E-A9A4-4F7A-9DCD-7DE39903F84F","SMA NEGERI MAKIR","Lamakmen"],["627F77E3-BD24-4E76-848B-C5E7990365F5","SMA NEGERI PERBATASAN LAMAKNEN SELATAN","Lamakmen Selatan"],["BDEFDA41-57AB-482D-9E6C-084631C4B47A","SMA NEGERI RAIMANUK","Rai Manuk"],["F5B1AD6D-A0CB-4008-9FED-B692D91863D3","SMA Santa Angela Atambua","Kota Atambua"],["58FD223C-2EB8-4875-8F84-7B4A80AD8EDC","SMA SURIA ATAMBUA","Atambua Barat"],["AA20240B-42F5-4BF0-B29B-F5DA39088199","SMA TARUNA LIDAK ATAMBUA","Atambua Selatan"],["AE974580-E203-4D4B-ABC8-307969FD91F9","SMA TERPADU HATI TERSUCI MARIA HALILULIK","Tasifeto Barat"],["19222FB4-474C-47F5-B346-60DA1FF9112D","SMAN 1 ATAMBUA","Kota Atambua"],["FFD82291-23CB-42A9-A63A-29EBDEEE3279","SMAN 1 TASIFETO BARAT","Tasifeto Barat"],["76EABF64-07CA-47F2-BEFD-716C97AD53C5","SMAN 1 TASIFETO TIMUR","Tasifeto Timur"],["DBBFDAAE-CA0F-454C-9BB9-AC0F6F0C8847","SMAS 7 SEP 99 ATAMBUA","Atambua Barat"],["CE4BFAF4-906E-47D2-B310-EEEFA75377AC","SMAS BINA KARYA ATAMBUA","Atambua Barat"],["4E523131-5A6D-4416-BA89-098E24DE9D27","SMAS KRISTEN ATAMBUA","Kota Atambua"],["BB1E1CA1-C6B5-4F48-9543-4B3AF1B1569C","SMAS MGR GABRIEL MANEK LAHURUS","Lasiolat"],["79CA4667-92C8-46CC-A4EA-400BBE0326F6","SMAS SEMINARI LALIAN","Tasifeto Barat"],["A84DCDBB-1987-4C8E-9353-D3DBA19FA317","SMAS STELA GRATIA ATAMBUA","Kota Atambua"],["B3AA4E40-822C-41B6-B55C-68040415951F","SMAS TARUNA MANDIRI FATUBENAO","Kota Atambua"]]},"242200":{"SMK":[["D74A126E-F46C-4686-8E0F-AD7810FA1DC7","SMK ARNOLDUS BETUN","Kobalima"],["460555E3-8CDD-4971-8F83-6B0F1DC64226","SMK SANTA GENOVEVA MALAKA","Malaka Tengah"],["C57D493B-DE1D-4B10-B9AE-6C9C99FFAC13","SMKN KLETEK SUAI","Malaka Tengah"],["25124B12-B7AE-4C45-9623-2941AB2CCEA1","SMKN KOBALIMA","Kobalima"],["BA66DA28-003C-4332-8ABC-94742BF8FA72","SMKN SASITAMEAN","Sasitamean"],["35E38ED4-3BA7-4B56-94DD-7C390B8C17FB","SMKN WEWIKU BADARAI","Wewiku"],["FEF9BA60-B2B4-478D-B381-88817A8F134E","SMKS ST WILLIBRODUS BETUN","Malaka Tengah"]],"SLB":[["EC7FD62D-95E6-4225-8FC6-99696A23ACC2","SLB Negeri Loofoun Bone","Weliman"]],"SMA":[["8F844E59-8403-43D6-B142-7874F1381B23","SMA 17 Agustus Lorobauna","Wewiku"],["85AF4C3D-31F3-49D7-B730-56BD515BCB77","SMA 17 AGUSTUS RABASA BIRIS","Wewiku"],["291007C0-FABE-4855-A814-3283720D5B05","SMA FAJAR TIMUR KOBALIMA","Kobalima"],["92244422-0165-45FE-A11E-BAFB0FE57787","SMA KATOLIK GABRIEL WANIBESAK","Wewiku"],["60A25A33-21CF-4593-A8C7-8B7EA149F56B","SMA Kristen Maktihan","Malaka Barat"],["8FB58633-D6BB-4CA4-8116-676CF4298BB3","SMA Negeri Alkani","Wewiku"],["CF18D151-F23B-4A03-B636-5ED82D064D4E","SMA NEGERI BATETI","Malaka Barat"],["07A779CE-9669-42C2-8A0B-528369DBD460","SMA NEGERI HALIOAN","Malaka Tengah"],["8F08AD15-B913-488B-87E0-70AC5F43A5B9","SMA NEGERI HAREKAKAE","Malaka Tengah"],["045571D7-CE0A-43EE-9BA5-20C510F028BB","SMA NEGERI IO KUFEU","Io Kufeu"],["0D04C322-B0CF-4C2B-8BDC-DD98355839D9","SMA Negeri Laenmanen","Laenmanen"],["9E5C1460-9D85-44AC-8B25-CEECF6340600","SMA Negeri Sasitamean","Sasitamean"],["F0EA8F45-BC87-4809-BC6A-208D82A14196","SMA NEGERI WEBRIAMATA","Wewiku"],["E0CA4B86-F257-4A4E-9FBE-C42FD44D47D0","SMA Negeri Wederok","Weliman"],["7396EAFD-C2EA-4247-B3C8-8E4DD80FD529","SMA PLUS ST. ALBERTUS AGUNG WELEUN","Malaka Tengah"],["1808811B-C683-4EFF-85BB-298EB65B1AD6","SMA Raden Adjeng Kartini","Malaka Barat"],["568D8821-8F97-4D84-8B6B-832644D139D4","SMA RADEN ADJENG KARTINI UMATOOS","Malaka Barat"],["6C429C1F-0B50-4071-BBE8-BB88A548E5D2","SMA RATU ROSARI MOTAULUN","Malaka Barat"],["8F671808-9284-4194-B81E-0DB25105F86E","SMA SANTO PAULUS WELIMAN","Weliman"],["491FCCAC-3835-4200-8D54-B3DD90BF7E5A","SMA SINTER CLAUS SION SUKABILULIK","Malaka Barat"],["A47753BE-BFB2-4635-9657-61CF65370437","SMA Swasta Budi Mulia 2 Kereana","Botin Leobele"],["B790C647-C6E3-4FB3-8118-FED6AB0F9C86","SMA SWASTA BUDI MULIA BAKIRUK","Malaka Tengah"],["75336EE1-4016-4A7C-8FDF-4126494A17D4","SMA SWASTA CENDANA BOAS","Malaka Timur"],["96333A05-7553-4F68-B500-4B1CD1EFE624","SMAN 1 MALAKA BARAT","Malaka Barat"],["578CBA81-0A19-4A8A-96BD-0A146A5317F0","SMAN 1 MALAKA TIMUR","Malaka Timur"],["2A788960-B4D7-406D-B000-26324DE0EECF","SMAN ALAS","Kobalima Timur"],["D70C17F8-F891-43FF-BC74-31ABE1833D80","SMAN BIUDUK FOHO","Rinhat"],["DAC35F8E-C3A7-48A7-862C-C0B104E96AE5","SMAN BOLAN","Malaka Tengah"],["083FB3C3-5BD6-47EB-8842-43B7CD3DBF4C","SMAN WELAUS","Kobalima"],["1AF3D97F-B82D-4E84-AE87-ED7DEDFB5AC9","SMAS 17 AGUSTUS WEOE","Wewiku"],["B2C9F6C3-98A3-47D1-94DC-D09143744F03","SMAS BINA MANDIRI SUKABI","Malaka Tengah"],["EF514D21-565C-44D8-B490-2D77B6984370","SMAS FAJAR TIMUR HAITIMUK","Weliman"],["E397BB97-0C6D-4FAF-BC62-D8907FDA1A29","SMAS Leona Fatukmetan Lotas","Rinhat"],["293127D1-3D72-49AD-AAF6-56AFA3013344","SMAS SINAR PANCASILA BETUN","Malaka Tengah"],["3CB24268-0786-42BA-9111-6D3D2199675A","SMAS ST IGNATIUS FAHILUKA BOLAN","Malaka Tengah"]]},"240600":{"SMK":[["F39769DE-E719-4423-B725-FF2929A0C959","SMKN 1 KALABAHI","Teluk Mutiara"],["0F29DFEE-9EDD-4DCE-A307-E7A492A4C37E","SMKN 3 KALABAHI","Alor Tengah Utara"],["C34C7952-B2F7-4447-A523-0CC186988E83","SMKN 4 KALABAHI","Teluk Mutiara"],["8CBE4104-4817-42B6-84F5-09BE0170CC06","SMKN Alor Besar","Alor Barat Laut"],["91A8536A-CDB2-4A0B-8143-5181DCFA2D6A","SMKN AMPERA","Alor Barat Laut"],["910BE3F0-78D9-4384-B314-CEFEE0CEF39F","SMKN BAKALANG","Pantar Timur"],["99EF06D0-E5D7-49F9-AE9A-3B03D1A056F3","SMKN BUKAPITING","Alor Timur Laut"],["1A67D46B-D691-4B82-B5AC-D9CCA11FF3AF","SMKN KAYANG","Pantar Barat Laut"],["4697D2B1-B120-4351-A5F8-8B51CF94FA59","SMKN KOKAR","Alor Barat Laut"],["924EA9AE-B5E7-456A-8158-435FFF37831D","SMKN MALAIPEA","Alor Selatan"],["21C617E7-F130-46E8-B744-8E045E1B0D1D","SMKN MARITAING","Alor Timur"],["69D2F7A9-CAA4-40BD-8AB3-2F281DE3F1C1","SMKN MURIABANG","Pantar Tengah"],["0C292B00-9F48-4683-9171-D38C2AF616EB","SMKN Pandai","Pantar"],["760B846C-E191-4F55-9253-E482AE38706C","SMKS YAKINDA HABELENG","Teluk Mutiara"]],"SLB":[["A0FD35E6-13FF-E111-98CB-5563EA718B97","SLB NEGERI ALOR","Alor Tengah Utara"],["FD52D9A9-C3C9-4733-983B-676B792EAA9C","SLB NEGERI PANTAR","Pantar Tengah"],["9B64D38C-C832-49B1-8198-F1798345E999","SLB NEGERI TUNA GRAHITA (C) ALOR","Alor Tengah Utara"]],"SMA":[["D2ABF0AD-7C58-4486-B4A3-F735E48CFEFA","SMA KATOLIK ST. YOSEPH KALABAHI","Teluk Mutiara"],["1609E3D9-81A4-40EA-86E6-CA1B29886757","SMA KRISTEN 3 KALABAHI MEBUNG","Alor Tengah Utara"],["A20D99DB-AEBF-4C87-92B5-FED8C2C863C1","SMA NEGERI 02 KABOLA","Kabola"],["2C848949-6BB2-45EF-8C65-D49FC41425F9","SMA NEGERI 1 ALOR BARAT DAYA","Alor Barat Daya"],["F1C7451F-A7DF-4351-8D69-6C33C45144E0","SMA NEGERI 3 KALABAHI","Teluk Mutiara"],["F4F013F1-FB54-4A0C-B6BD-70F5AB7E930A","SMA NEGERI ALEMBA","Lembur"],["FA822DC4-B292-4E25-9004-F6D9033778EE","SMA NEGERI ALOR KECIL","Alor Barat Laut"],["33156429-B704-4D23-901C-19CB43C6752A","SMA NEGERI DINGKANAL","Alor Timur Laut"],["6919F64B-AED8-45FB-BDA4-202607FA3015","SMA NEGERI KALONDAMA","Pantar Barat Laut"],["CF2523F4-3319-4A54-9509-E0BE984FAF78","SMA NEGERI KOLANA","Alor Timur"],["EC30A485-1A73-4944-AE2D-DAB5591B62B1","SMA NEGERI LIKWATANG","Alor Tengah Utara"],["6A0D4561-D1A0-4C6D-A8A1-F34F20357BCE","SMA Negeri Pido","Alor Timur Laut"],["608246F8-FB83-40C5-8DD0-65CE13E95197","SMA NEGERI RESTORASI AIMOLI","Alor Barat Laut"],["9CEEF570-DA1B-444C-B894-BD06C6BE87DD","SMA NEGERI RESTORASI MAINANG","Alor Tengah Utara"],["B997182A-7618-45EE-AA6B-218A91F886CC","SMA NEGERI RESTORASI PADANG ALANG","Alor Selatan"],["9BE4F866-3D9E-4A08-BCE3-E00962088F27","SMA NEGERI RESTORASI PADANGSUL","Pantar Timur"],["F487074B-A03C-4C32-8AFA-34A443678EC4","SMA NEGERI SILAIPUI","Alor Selatan"],["8825E7C6-14FC-4051-A623-563BD953AD80","SMA NEGERI TEREWENG","Pantar Timur"],["7B097994-7615-4BC2-86C7-BA74F3531AB1","SMA PGRI KALABAHI","Teluk Mutiara"],["3CF08805-9A8E-4D10-8368-1BCCEA0FB26A","SMAN 1 KALABAHI","Teluk Mutiara"],["21EAD79D-807F-4E1A-ACB5-30D3FF4F8432","SMAN 1 PANTAR","Pantar"],["857D9BBA-EEF8-4DC2-8B76-6845FAA52AA8","SMAN 2 KALABAHI","Teluk Mutiara"],["3F8F06C2-45C6-4EFD-BE56-728A5BA774D5","SMAN APUI","Alor Selatan"],["5B0A2D89-A429-4934-9536-6F0203529DB9","SMAN ATENGMELANG","Alor Tengah Utara"],["1A90BB58-3C5B-41FF-B1D3-E19C96E2E483","SMAN AWAALAH","Alor Barat Laut"],["B93B767E-F4F8-4957-9A5C-EC6919694F17","SMAN BARANUSA","Pantar Barat"],["CB22A990-1FA3-4D80-8C3A-0313127E815E","SMAN BURAGA","Abad Selatan"],["7CC8D4E8-01A4-4B40-8D1D-CC1A68127C76","SMAN Kabola","Kabola"],["9B0C7413-EE03-442B-8BEC-B6203C2F02A1","SMAN LAMALU","Pantar"],["76DA7237-5A7C-4511-AE94-85915C4D8886","SMAN LANTOKA","Alor Timur"],["78F820FB-F25B-48C6-97AF-EA8DC7FCDA8A","SMAN MAIWAL","Alor Barat Daya"],["901E99BB-EC8E-4D53-B286-8A6AFFC356A2","SMAN MATARU","Mataru"],["09AB2D0E-B81C-4EE3-8FA6-43152488F7AB","SMAN MAUTA","Pantar Tengah"],["14D65ECC-545F-41A5-AABF-2F44DC5F617A","SMAN PROBUR","Alor Barat Daya"],["6783F371-4D27-42D6-83F6-EFFD97DA9E42","SMAN Pulau Pura","Pulau Pura"],["2C4BC696-8C6B-4A86-B790-A1FBAC2E896D","SMAN PUREMAN","Pureman"],["752EB9E9-5612-4C07-978A-890BB03E672B","SMAN TAMALABANG","Pantar Timur"],["617394A5-183F-4880-B81B-CDBAF2F3930D","SMAN WOLWAL","Alor Barat Daya"],["D0E4CFE0-2468-4886-9972-4DB58875DB52","SMAS KRISTEN 1 KALABAHI","Teluk Mutiara"],["121ECB24-BEAE-446C-A37F-21789C190B82","SMAS KRISTEN 2 KALABAHI","Teluk Mutiara"],["5D23EFF0-FA4B-4C39-9946-FFBD28659BFB","SMAS MUHAMMADIYAH KALABAHI","Teluk Mutiara"]]},"242100":{"SMK":[["2877F4CC-89EE-4E4F-951C-9A91D4866FD4","SMK GENERASI EMAS SABU RAIJUA","Hawu Mehara"],["5D883590-56DB-4B93-AB9D-9CD01558FB55","SMK NEGERI 2 SABU BARAT","Sabu Barat"],["3592447D-2558-4831-9080-6CE4A69A5907","SMKN 1 SABU BARAT","Sabu Barat"]],"SLB":[["839846D2-0046-4776-BDBE-96EA499897AC","SLB NEGERI RAI NATIE","Sabu Tengah"]],"SMA":[["7C385388-2F64-4B3D-BF66-BF95C9FF94D6","SEKOLAH MENENGAH ATAS NEGERI 1 HAWU MEHARA","Hawu Mehara"],["C648BF46-B985-4DEC-88D7-64FC7B2DD3C4","SEKOLAH MENENGAH ATAS NEGERI 1 RAIJUA","Raijua"],["D5AEF15F-11FA-45F7-B5C1-887CEBF53D0D","SMA NEGERI 2 HAWU MEHARA","Hawu Mehara"],["068EEAF3-8A1F-4C5B-994E-D53DEE2B6887","SMA Negeri 2 Liae","Sabu Liae"],["912B3405-06C3-4528-8C3F-0BE2580E0018","SMA NEGERI 2 SABU BARAT","Sabu Barat"],["77198C61-D3D6-43F4-ACE6-AC76C8E62751","SMA SWASTA ADVENT SABU TIMUR","Sabu Timur"],["77926B34-2CB4-41FA-BAD1-0C2572A155B1","SMAN 1 LIAE","Sabu Liae"],["624E21C0-FB4C-4C3C-8E02-D370A464B529","SMAN 1 SABU BARAT","Sabu Barat"],["9A556B8D-DC0C-4249-AE69-3A57AD897386","SMAN 1 SABU TENGAH","Sabu Tengah"],["19CA0B37-C187-468D-A9B0-BB4E71F65B28","SMAN 1 SABU TIMUR","Sabu Timur"],["4B449893-9C43-46A7-9AAD-59675CAB4BFF","SMAS PGRI WINIRAI SABU","Sabu Barat"]]},"241700":{"SMK":[["88E483CD-F675-44F1-8E10-CA16E2914E64","SEKOLAH MENENGAH KEJURUAN SWASTA ST. YOSEF MBAY","Aesesa"],["2AF352AB-976D-4270-9ABC-A5DDDD7F2CED","SMK FLORAS","Boawae"],["927D9159-7F51-4970-8A79-E44A9ED3E64B","SMK GONZAGA MBAY","Aesesa"],["1802DC5F-12C6-4A12-A42E-1FF9EDB233E5","SMK NEGERI NDORA","Nangaroro"],["1A74A36A-0168-4BFE-BAD1-DA75F3D5BD42","SMKN 1 AESESA","Aesesa"],["C8B4F449-D266-445E-9175-0580231AF3A5","SMKN 1 AESESA SELATAN","Aesesa Selatan"],["73D4E968-1325-4BD5-B3E9-37FFF40BDA1D","SMKN 1 NANGARORO","Nangaroro"],["BEB97929-9179-4485-AF04-1E6D9ECD18E9","SMKS KATOLIK ST ISIDORUS BOAWAE","Boawae"]],"SMA":[["B0139E55-593F-4E29-A1A6-0687AF0B74F2","SMA  KATOLIK ST. TERESIA DANGA","Aesesa"],["C954380B-4DFA-487F-9395-16D5866A04A7","SMA KATOLIK BALERIWU","Aesesa"],["C98443A6-881C-4BBF-9134-2EAC529A8015","SMA KATOLIK STELLA MARIS MARAPOKOT","Aesesa"],["672EBD06-C13F-4F9E-B451-E89C67910122","SMA NEGERI 1 BOAWAE","Boawae"],["2AC304ED-5723-4FC0-B09F-BDBFB8886C33","SMA NEGERI 2 AESESA","Aesesa"],["AF226DF1-A6DB-4B11-B17E-F97851647245","SMA NEGERI 2 BOAWAE","Boawae"],["E64A6387-FDC8-4D25-B9F0-E189C1C3E921","SMA NEGERI 2 KEO TENGAH","Keo Tengah"],["B3CD9D94-B5A6-4243-A689-2195E4E53E20","SMAN 1 AESESA","Aesesa"],["F100FBD8-B478-4E8D-AF5D-54C4EA5757ED","SMAN 1 KEO TENGAH","Keo Tengah"],["DAD0A4BF-0FDD-4CEF-B857-592AF43ABBC7","SMAN 1 MAUPONGGO","Mauponggo"],["8B2571E2-4843-4430-AE76-72D7C92E522B","SMAN 1 WOLOWAE","Wolowae"],["62F7E972-8409-4D1E-A240-8677A708C4A3","SMAN 3 AESESA","Aesesa"],["4743D15F-1223-4142-B250-8EDDCD1F3432","SMAS SETIAWAN NANGARORO","Nangaroro"],["2A38A6A9-0AC9-4381-A713-9317671AC56C","SMAS ST CLEMENS BOAWAE","Boawae"],["122B550A-9BB5-49A9-B99C-BA6AA79AF080","SMAS ST FRANSISKUS XAVERIUS BOAWAE","Boawae"]],"SLB":[["8229E426-07B1-4ABF-AA4F-B562CEFF5E52","SLBN MALARUMA - MBAY","Aesesa"]]},"241500":{"SMK":[["CF2F0749-3491-48A6-8505-ABF5D137B3FF","SMKN 1 LOBALAIN","Lobalain"],["E2FC413C-C089-4E33-974B-3118A79AD98F","SMKN 1 ROTE BARAT","Rote Barat"],["64BA5EFE-B616-4828-96D8-DA45BEE34A6D","SMKN PANTAI BARU","Pantai Baru"],["C5230961-14CE-48A5-8604-2D219430DC87","SMKS KENCANA SAKTI LIDAMANU","Rote Barat Daya"],["F514687D-18B6-4322-8786-3B08DBBE49BF","SMKS LEMBANG","Rote Barat Laut"]],"SLB":[["8AFA63FA-F3D0-4AD7-8233-22282DA21512","SLB NEGERI LAKAMOLA","Rote Timur"],["704FE33A-033C-E111-AED0-B334A04A6017","SLBN LOBALAIN","Lobalain"]],"SMA":[["66AEC83D-7EFC-4FA7-965F-C9396D467E08","SMA KRISTEN ARASTAMAR NDAO NUSE","Ndao Nuse"],["CEF35001-0147-4F5F-8B1F-5D60AB7A4074","SMA KRISTEN INDONESIA SEJAHTERA","Lobalain"],["3EA2BC90-3197-4AA5-B294-5FF1C1B8A4DD","SMA KRISTEN SILOAM BAA","Lobalain"],["6F6696B0-9B6D-417B-B7C5-AF9F224F5D3B","SMA KRISTEN TONGKAT HARUN","Lobalain"],["28B5FD82-E56E-412D-A3B1-21276264DE84","SMA NEGERI 2 LOBALAIN","Lobalain"],["6193272B-9C42-4988-81FC-C935C900A8F7","SMA NEGERI 2 ROTE BARAT DAYA","Rote Barat Daya"],["F33EFFD8-3D9E-4655-9441-718463C897C2","SMA SWASTA NUSA LONTAR","Landu Leko"],["76310462-F786-499E-A225-1666A459CA6F","SMAN 1 LOBALAIN","Lobalain"],["3F20BDA1-97D2-4A61-8C8A-0CA3007644CF","SMAN 1 PANTAI BARU","Pantai Baru"],["E1359AD6-C91E-4F52-9268-A6E3B2683E4A","SMAN 1 ROTE BARAT","Rote Barat"],["2C297A51-BBB8-4460-B859-4A838F9096A7","SMAN 1 ROTE BARAT DAYA","Rote Barat Daya"],["624A806D-99CF-4D62-B6CD-4140384E4AA6","SMAN 1 ROTE BARAT LAUT","Rote Barat Laut"],["83ECF699-282F-411C-9949-1ADC95CD5FF9","SMAN 1 ROTE TENGAH","Rote Tengah"],["EF4E8117-41EA-4729-A220-2EC6190EEF88","SMAN 1 ROTE TIMUR","Rote Timur"],["FB41137D-E82E-40DC-92FE-0EFB9FF6ED94","SMAN ROTE SELATAN","Rote Selatan"],["117255AF-8C09-4CD8-9F96-8D01A5F3F111","SMAS KRISTEN ITA ESA","Loaholu"]]},"241600":{"SMK":[["C7162264-7C0E-45C2-B45E-CF1597E50251","SEKOLAH MENEGAH KEJURUAN NEGERI 1 LEMBOR","Lembor"],["52EABDD7-5F14-495B-AF78-CFD563819738","SEKOLAH MENENGAH KEJURUAN (SMK) ST. YOSEFA LABUAN BAJO","Komodo"],["67C64104-A548-4628-873B-9DAC8B89F458","SMK CAKRAWALA NUSANTARA","Macang Pacar"],["5C4FEE37-E3D6-417A-BA4A-3C8E854A8317","SMK MUHAMMADIYAH GOLO MORI","Komodo"],["D7F74C63-1E06-4974-89D4-CE01765E61FE","SMK NEGERI 1 BOLENG","Boleng"],["0DD55B07-DFFE-44ED-92B5-D0198CE1DB0D","SMK NEGERI 1 LEMBOR SELATAN","Lembor Selatan"],["F0C740F9-FFB4-4E4F-8FDA-5A381D1AFBC8","SMK NEGERI 1 MACANG PACAR","Macang Pacar"],["0F0AC7B1-04B0-47D6-9B0C-D1A9E6C4987C","SMK NEGERI 1 NDOSO","Ndoso"],["BA203E72-F5FD-406C-9ABE-920240B2CCC0","SMK NEGERI 2 WELAK","Welak"],["A8F6B94F-FE11-40F8-82E5-45AA2839B9CE","SMK NEGERI 3 KOMODO","Komodo"],["BAC13C98-F27F-48AA-AB7D-1ACB477FB69C","SMK NEGERI RESTORASI PULAU KOMODO","Komodo"],["465A9C4F-4E2B-4064-A993-5475C28EA142","SMK STA.THERESIA NANGALILI","Lembor Selatan"],["FDF492A0-5164-4386-974D-D697B3C96834","SMK SWASTA KARYA MURNI","Lembor"],["7837B30A-322F-4B68-A56E-67C75F775931","SMKN 1 KUWUS","Kuwus"],["C09A2C6B-A5A8-45F2-B702-06A74A7E8F76","SMKN 1 LABUAN BAJO","Komodo"],["A561E7DF-154B-4FCC-B938-AB3C15C38F8F","SMKN 1 WELAK","Welak"],["D7E256BA-AD7B-49E0-B9AA-FD27C5EA41B9","SMKN 2 KOMODO","Komodo"],["B1B30722-E5AF-4812-BE50-F5EA06DBD827","SMKS BINA MANDIRI","Komodo"],["A553D871-FEE3-43CB-9C64-3E8B160F2197","SMKS STELLA MARIS LABUAN BAJO","Komodo"]],"SMA":[["E6C9296C-6B0D-4F41-8B16-D23ACB2B4C06","SMA KATHOLIK SANCTISSIMA TRINITAS","Kuwus Barat"],["80D0001A-AB92-4738-AA69-0B023ED4E5E9","SMA LENTERA HARAPAN LABUAN BAJO","Komodo"],["F8732B27-5543-4C4D-B1FC-F6D88DDB2287","SMA NEGERI 1 PACAR","Pacar"],["9FDFB777-6A33-49EE-AA22-E6F576A255BA","SMA NEGERI 2 LEMBOR","Lembor"],["7224465F-E4AA-4FE7-8041-AAA56F89616A","SMA NEGERI 2 NDOSO","Ndoso"],["842702F2-46DA-4602-AF0D-CE321263BCDA","SMA NEGERI 2 PACAR","Pacar"],["690F4034-3774-4D02-8D50-0FC3812923E0","SMA NEGERI 2 WELAK","Welak"],["8F568306-1D28-4AF9-B80B-B7F9D08E5E67","SMA NEGERI 3 KOMODO","Komodo"],["F95DBC81-A0C0-4985-A6A7-2568D73A23D2","SMA NEGERI 3 MACANG PACAR","Macang Pacar"],["104E8839-29AE-4B4C-8D9C-457AF7291EC1","SMA NEGERI 3 NDOSO","Ndoso"],["DB92CE52-8CD2-44EE-8F72-C33CFD1B9FB0","SMA NEGERI 4 KOMODO","Komodo"],["E4AAC7C7-4E34-4DFD-97F3-84DDAD8A468C","SMAN 1 BOLENG","Boleng"],["0B811A60-BBD5-4C05-8090-FD2ED8D223CE","SMAN 1 KOMODO","Komodo"],["1F0E27B1-A7AC-4DF1-B960-4C8FFD664530","SMAN 1 KUWUS","Kuwus"],["C6B72022-11F7-48E3-B4D3-3F2581D88EAD","SMAN 1 LEMBOR","Lembor"],["AB4C5E94-EF8C-4AD5-A1A2-E8E22C5117F6","SMAN 1 LEMBOR SELATAN","Lembor Selatan"],["F3174328-DE5D-45BE-9948-E4DCF175C0A4","SMAN 1 MACANG PACAR","Macang Pacar"],["3C45D687-66A9-4DC0-A47B-45DE2F6141B3","SMAN 1 MBELILING","Mbeliling"],["92174CB7-8F46-4347-9D32-7CE719B6BC3D","SMAN 1 NDOSO","Ndoso"],["71A080FA-B3C6-4042-AF56-177270A591AF","SMAN 1 SANO NGGOANG","Sano Nggoang"],["2472E952-3927-4D03-81CC-BD9E09675B46","SMAN 1 WELAK","Welak"],["32630DDF-7E59-4A41-B8DC-A94468A0A423","SMAN 2 KOMODO","Komodo"],["151DC821-3435-4BAF-A45A-45FB3D046AF1","SMAN 2 KUWUS","Kuwus Barat"],["F936EAD7-A188-41AA-B892-61775E1088AC","SMAN 2 LEMBOR SELATAN","Lembor Selatan"],["6C2CBC63-05A8-4AB6-8471-075A8140EB63","SMAN 2 SANO NGGOANG","Sano Nggoang"],["94BCFFAB-1C0D-4DA4-9887-0643874FFC07","SMAS K ST.MARKUS PATENG","Macang Pacar"],["5E87C1C8-7F37-43D2-8ED8-52FE837C2977","SMAS MUHAMMADIYAH","Boleng"],["2EFCD106-3D3F-4358-8F2F-A18BFB262A08","SMAS SANTU KLAUS WERANG","Sano Nggoang"],["7FAF6817-0C9F-485F-BBE8-6FB1AADA213D","SMAS ST FAMILIA WAE NAKENG","Lembor"],["F7204B21-007F-4265-B17C-22AECB1AA520","SMAS ST IGNATIUS LOYOLA","Komodo"]],"SLB":[["4519634E-C77B-4288-A610-661985A2E649","SLB NEGERI KOMODO","Komodo"]]}};  const wilCache = new Map();
  // loadWilayah: ambil daftar kecamatan/desa untuk parent tertentu (cache dulu).
  const loadWilayah = async (parent) => {
    // Jika sudah ada di cache memori, kembalikan langsung.
    if (wilCache.has(parent)) return wilCache.get(parent);
    // Bentuk key cache wilayah.
    const wk = ck('wil:' + parent);
    // Cek cache localStorage.
    const ckRec = lsGet(wk);
    // Cache localStorage valid: simpan ke memori, catat hit, kembalikan.
    if (ckRec) { wilCache.set(parent, ckRec.v); noteHit(ckRec.t); return ckRec.v; }
    // Fetch daftar wilayah dari API referensi publik.
    const res = await fetch(`/ats-v2/api/v1/publik/referensi/wilayah?parent=${encodeURIComponent(parent)}`, { headers: { Accept: 'application/json' } });
    // Gagal HTTP, lempar error.
    if (!res.ok) throw new Error('wilayah HTTP ' + res.status);
    // Parse body JSON.
    const j = await res.json();
    // Ambil array data (fallback array kosong).
    const d = (j && j.data) || [];
    // Simpan ke cache memori dan localStorage.
    wilCache.set(parent, d); lsSet(wk, d);
    // Kembalikan daftar wilayah.
    return d;
  // Penutup loadWilayah.
  };
  // activeKode: tentukan kode wilayah aktif (desa > kecamatan > kabupaten > provinsi).
  const activeKode = () => {
    // Ambil nilai desa terpilih.
    const dv = document.querySelector('#__atsdash #__desa')?.value || '';
    // Jika ada desa, pakai itu.
    if (dv) return dv;
    // Ambil nilai kecamatan terpilih.
    const kv = document.querySelector('#__atsdash #__kec')?.value || '';
    // Jika ada kecamatan, pakai itu.
    if (kv) return kv;
    // Pakai kab terpilih, atau default provinsi.
    return document.querySelector('#__atsdash #__kab')?.value || CONFIG.KODE_WILAYAH;
  // Penutup activeKode.
  };
  // Cakupan provinsi penuh (tanpa kec/desa): daftar siswa dipecah per kabupaten agar
  // cache per-kab (kunci `${kab}:${hal}:${per_page}`) bisa dipakai ulang.
  // isProvinceScope: true bila cakupan provinsi penuh (kab 240000 tanpa kec/desa).
  const isProvinceScope = () => {
    // Ambil nilai kab terpilih.
    const kab = ($('#__kab') && $('#__kab').value) || CONFIG.KODE_WILAYAH;
    // Ambil nilai kecamatan terpilih.
    const kec = ($('#__kec') && $('#__kec').value) || '';
    // Ambil nilai desa terpilih.
    const desa = ($('#__desa') && $('#__desa').value) || '';
    // Provinsi penuh = kab 240000 dan kec/desa kosong.
    return kab === CONFIG.KODE_WILAYAH && !kec && !desa;
  // Penutup isProvinceScope.
  };

  const css = `#__atsdash{position:fixed;inset:0;z-index:999999;background:#0d1117;color:#e6eddf;font:13px 'Segoe UI',Arial;display:flex;flex-direction:column}
  #__atsdash .hd{display:flex;gap:8px;align-items:center;padding:10px 14px;background:#161b22;border-bottom:1px solid #30363d;flex-wrap:wrap}
  #__atsdash .hd b{color:#58a6ff} #__atsdash .hd .sp{flex:1}
  #__atsdash input,#__atsdash select{background:#0d1117;border:1px solid #30363d;color:#e6eddf;border-radius:6px;padding:6px 8px;font:inherit}
  #__atsdash button{background:#21262d;border:1px solid #30363d;color:#e6eddf;border-radius:6px;padding:6px 10px;cursor:pointer;font:inherit}
  #__atsdash button.go{background:#238636;border-color:#238636;color:#fff;font-weight:700}
  #__atsdash table{width:100%;border-collapse:collapse;font-size:12px} #__atsdash th,#__atsdash td{border-bottom:1px solid #21262d;padding:6px 8px;text-align:left;white-space:nowrap}
  #__atsdash th{position:sticky;top:0;z-index:2;background:#161b22;color:#58a6ff} #__atsdash .wrap{flex:1;overflow:auto;padding:0 14px;position:relative}
  #__atsdash tbody tr.sp td{padding:0;border:0;line-height:0;font-size:0}
  #__atsdash .bar{display:flex;gap:8px;padding:10px 14px;align-items:center;flex-wrap:wrap;border-top:1px solid #30363d}
  #__atsdash .modal{position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;z-index:1000000}
  #__atsdash .card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:16px;max-width:640px;width:92%;max-height:84vh;overflow:auto}`;
  // Buat elemen style dan pasang CSS ke head.
  const st = document.createElement('style'); st.dataset.atsdash = '1'; st.textContent = css; document.head.appendChild(st);
  // Buat root overlay dan beri id __atsdash.
  const root = document.createElement('div'); root.id = '__atsdash';
  root.innerHTML = `<div class="hd"><b>ATS Dashboard v2</b><span id="__st">siap</span><span class="sp"></span>
    <input id="__q" placeholder="cari nama/nik/nisn/desa..." style="width:260px">
    <select id="__kat"><option value="">semua kategori</option><option value="bpb">bpb</option><option value="do">do</option><option value="ltm">ltm</option></select>
    <select id="__stat"><option value="">semua status</option><option value="belum">belum</option><option value="ats">ats</option></select>
    <select id="__sort"><option value="nama">sort nama</option><option value="usia">sort usia</option><option value="desa">sort desa</option></select>
    <label title="Filter jenjang server-side via sekolah_id (direktori lokal)"><input type="checkbox" id="__jsma"> SMA</label>
    <label title="Filter jenjang server-side via sekolah_id (direktori lokal)"><input type="checkbox" id="__jsmk"> SMK</label>
    <label title="Filter jenjang server-side via sekolah_id (direktori lokal)"><input type="checkbox" id="__jslb"> SLB</label>
    <button id="__det" title="Ambil ulang detail-anak untuk semua baris yang belum punya detail">Detail++</button>
    <select id="__kab"><option value="240000">Prov. NTT (semua)</option></select>
    <select id="__kec" disabled><option value="">semua kecamatan</option></select>
    <select id="__desa" disabled><option value="">semua desa</option></select>
    <button id="__load" class="go" title="Muat 20 halaman pertama (chunk)">Muat</button><button id="__more" title="Lanjutkan 20 halaman berikutnya tanpa menghapus baris yang sudah dimuat">+20 pg</button><button id="__all" title="Muat seluruh total sekaligus dalam chunk 20 halaman (bisa lama untuk provinsi)">Muat semua</button><button id="__stop">Stop</button>
    <button id="__refresh" title="Muat ulang tanpa cache (TTL 7 hari diabaikan)">Segarkan</button><button id="__clear" title="Hapus seluruh cache tersimpan (disarankan berkala: data PII)">Hapus cache</button>
    <button id="__csv">CSV</button><button id="__close">Tutup</button></div>
    <div class="wrap" id="__wrap"><table><thead><tr><th>#</th><th>Nama</th><th>L/P</th><th>Usia</th><th>Kat</th><th>Status</th><th>Desa</th><th>KodeWil</th><th>NISN</th><th>Ibu</th><th>Domisili</th><th>Sekolah</th><th>Aksi</th></tr></thead><tbody id="__tb"></tbody></table></div>
    <div class="bar"><button id="__prev" title="Halaman tampilan sebelumnya">◀ Prev</button><button id="__next" title="Halaman tampilan berikutnya (muat chunk 20 halaman bila perlu)">Next ▶</button><span id="__vpinfo">hal tampil 0/0</span><select id="__vpsize" title="Baris per halaman tampilan"><option value="50">50/hal</option><option value="100">100/hal</option><option value="200" selected>200/hal</option><option value="500">500/hal</option></select><span id="__info">0 baris</span></div>`;
  // Pasang root ke body.
  document.body.appendChild(root);
  // Helper $: query selector di dalam root overlay.
  const $ = id => root.querySelector(id);
  // setSt: tampilkan pesan status di toolbar.
  const setSt = t => { $('#__st').textContent = t; };
  // Panel token: bila Bearer tidak ditemukan (aplikasi simpan token di memori SPA -> tidak di storage),
  // minta user menempel Bearer dari DevTools Network, lalu simpan ke localStorage 'ats-sesi'.
  // showTokenPanel: tampilkan modal panduan + input token bila Bearer tidak ditemukan.
  const showTokenPanel = () => {
    // Try buat panel; error diabaikan.
    try {
      // Panel sudah ada, jangan dibuat dua kali.
      if (document.getElementById('__tokpanel')) return;
      // Buat elemen overlay panel token.
      const ov = document.createElement('div'); ov.id = '__tokpanel';
      // Styling overlay panel (fixed, gelap, tengah).
      ov.style.cssText = 'position:fixed;inset:0;z-index:1000001;background:rgba(0,0,0,.75);display:flex;align-items:center;justify-content:center';
      // Isi HTML panel: judul + langkah pengambilan token (template string).
      ov.innerHTML = `<div style="background:#161b22;color:#e6eddf;border:1px solid #30363d;border-radius:10px;padding:18px;max-width:680px;width:92%;font:13px 'Segoe UI',Arial;line-height:1.5">`
        // Baris lanjutan HTML panel token (judul/penjelasan) — template string.
        + `<b style="color:#58a6ff">Token Bearer tidak ditemukan</b>`
        // Baris lanjutan HTML panel token (petunjuk lokasi token di memori SPA).
        + `<p style="margin:8px 0">Aplikasi ATS menyimpan token di <b>memori</b> (tidak di localStorage) — jadi script tidak bisa membacanya. Cara ambil:</p>`
        // Baris lanjutan HTML panel token (awal daftar langkah).
        + `<ol style="margin:6px 0 10px 18px;padding:0">`
        // Baris lanjutan HTML panel token (langkah 1: buka DevTools Network).
        + `<li>Di halaman ATS yang <b>sudah login</b> (jangan refresh), buka <b>F12 → Network</b>.</li>`
        // Baris lanjutan HTML panel token (langkah 2: picu request API).
        + `<li>Picu aksi yang memanggil API (mis. buka <b>Pendataan ATS → Daftar ATS</b>).</li>`
        // Baris lanjutan HTML panel token (langkah 3: salin Authorization Bearer).
        + `<li>Klik request <code>/ats-v2/api/v1/...</code> → tab <b>Headers</b> → salin nilai <code>Authorization: Bearer eyJ...</code> (ambil bagian <code>eyJ...</code>).</li>`
        // Baris lanjutan HTML panel token (langkah 4: tempel dan simpan).
        + `<li>Tempel di kotak bawah → Simpan.</li>`
        // Baris lanjutan HTML panel token (akhir daftar langkah).
        + `</ol>`
        // Baris lanjutan HTML panel token (input token).
        + `<input id="__tokin" placeholder="eyJ... (Bearer token)" style="width:100%;box-sizing:border-box;background:#0d1117;border:1px solid #30363d;color:#e6eddf;border-radius:6px;padding:8px;font:inherit">`
        // Baris lanjutan HTML panel token (tombol Simpan).
        + `<div style="display:flex;gap:8px;margin-top:10px;align-items:center"><button id="__toksave" class="go" style="background:#238636;border:1px solid #238636;color:#fff;font-weight:700;border-radius:6px;padding:6px 12px;cursor:pointer">Simpan</button>`
        // Baris lanjutan HTML panel token (area pesan).
        + `<span id="__tokmsg" style="color:#8b949e"></span></div>`
        // Baris lanjutan HTML panel token (petunjuk console + penutup div).
        + `<div style="margin-top:8px;color:#8b949e">Atau di console: <code>__atsSetToken('eyJ...')</code></div></div>`;
      // Pasang panel ke body.
      document.body.appendChild(ov);
      // Ambil elemen input token dan area pesan.
      const inEl = ov.querySelector('#__tokin'), msg = ov.querySelector('#__tokmsg');
      // Handler tombol Simpan.
      ov.querySelector('#__toksave').onclick = () => {
        // Coba simpan token via setToken.
        const ok = setToken(inEl.value);
        // Token tidak valid: tampilkan pesan merah.
        if (!ok) { msg.textContent = 'Token terlalu pendek / tidak valid.'; msg.style.color = '#f85149'; return; }
        // Token valid: tampilkan pesan sukses hijau.
        msg.textContent = 'Tersimpan ✓ — lanjutkan Muat.'; msg.style.color = '#3fb950';
        // Tutup panel otomatis setelah 400 ms.
        setTimeout(() => { try { ov.remove(); } catch {} }, 400);
      // Penutup handler Simpan.
      };
    // Tutup try showTokenPanel.
    } catch {}
  // Penutup showTokenPanel.
  };
  // Bila belum ada token, tampilkan panel dan beri status.
  if (!TOKEN) { showTokenPanel(); setSt('token belum ada — tempel Bearer di panel, atau __atsSetToken(\'eyJ...\')'); }
  // COLL: Intl.Collator bahasa Indonesia untuk sort nama/desa (fallback pembanding sederhana).
  const COLL = (() => { try { return new Intl.Collator('id', { sensitivity: 'base' }); } catch { return { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) }; } })();
  // hayOf: bangun (dan cache) teks pencarian gabungan untuk satu baris.
  const hayOf = (x) => {
    // Pakai cache bila sudah ada.
    if (x._hay != null) return x._hay;
    // Ambil detail baris.
    const d = detOf(x);
    // Gabungkan field penting jadi satu string lowercase, simpan ke _hay.
    return (x._hay = (x.nama + ' ' + x.nik + ' ' + x.nisn + ' ' + x.desa + ' ' + (d.ibu || '') + ' ' + (d.ayah || '') + ' ' + (d.alamat || '') + ' ' + (d.d_kec || '') + ' ' + (d.d_kab || '') + ' ' + (x._sek ? x._sek.nama : '')).toLowerCase());
  // Penutup hayOf.
  };
  // filtered: kembalikan baris yang lolos filter cari/kategori/status/jenjang, terurut.
  const filtered = () => {
    // Ambil cache filter sebelumnya.
    const fc = state.fCache;
    // Cache masih valid (semua dependensi sama), kembalikan hasil lama.
    if (fc && fc.rev === state.rowsRev && fc.det === state.detRev && fc.q === state.q && fc.kat === state.kat && fc.stat === state.stat && fc.sort === state.sort && fc.jj === state.jjKey) return fc.r;
    // 1) Cache urutan dasar (semua baris, sudah tersortir) — tidak bergantung detail
    // Ambil cache urutan dasar.
    let base = state.sortedBase;
    // Bila belum ada atau rows/sort berubah, hitung ulang urutan.
    if (!base || base.rev !== state.rowsRev || base.sort !== state.sort) {
      // Salin array baris.
      const r = state.rows.slice();
      // Sort berdasarkan nama (locale compare).
      if (state.sort === 'nama') r.sort((a, b) => COLL.compare(a.nama || '', b.nama || ''));
      // Sort berdasarkan usia (numerik).
      else if (state.sort === 'usia') r.sort((a, b) => (a.usia || 0) - (b.usia || 0));
      // Sort berdasarkan desa (locale compare).
      else if (state.sort === 'desa') r.sort((a, b) => COLL.compare(a.desa || '', b.desa || ''));
      // Simpan hasil urutan ke cache.
      base = state.sortedBase = { rev: state.rowsRev, sort: state.sort, r };
    // Tutup blok sort.
    }
    // Query pencarian lowercase.
    const q = state.q.toLowerCase();
    // Ambil parameter filter ke variabel lokal.
    const hasQ = !!q, kat = state.kat, stat = state.stat, jj = jjActive();
    // Tentukan apakah perlu filter (query/kat/stat/jj).
    const needFilter = hasQ || kat || stat || jj;
    // Siapkan hasil.
    let r;
    // Tanpa filter, langsung pakai urutan dasar.
    if (!needFilter) r = base.r;
    // Dengan filter, saring baris satu per satu.
    else {
      // Loop setiap baris.
      r = base.r.filter(x => {
        // Filter kategori.
        if (kat && x.kategori !== kat) return false;
        // Filter status verifikasi.
        if (stat && x.status_verifikasi !== stat) return false;
        // Filter jenjang (matchJj).
        if (jj && !matchJj(x)) return false;
        // Filter query pada teks pencarian.
        return !hasQ || hayOf(x).includes(q);
      // Tutup callback filter.
      });
    // Tutup cabang filter.
    }
    // Simpan hasil filter ke cache beserta signature dependensinya.
    state.fCache = { rev: state.rowsRev, det: state.detRev, q: state.q, kat: state.kat, stat: state.stat, sort: state.sort, jj: state.jjKey, r };
    // Kembalikan hasil.
    return r;
  // Penutup filtered.
  };
  // refreshDetMissing: hitung ulang jumlah baris tanpa detail, lalu tandai rows berubah.
  const refreshDetMissing = () => { state.detMissing = state.rows.reduce((n, x) => n + (x._det ? 0 : 1), 0); state.rowsRev++; };
  // bumpDetailRev: naikkan revisi detail agar cache filter dihitung ulang.
  const bumpDetailRev = () => { state.detRev++; };
  // --- Virtual table: hanya baris yang terlihat yang masuk DOM ---
  // Tinggi baris default (px) untuk virtual table, diukur ulang saat render pertama.
  let ROW_H = 29;
  // Penanda apakah tinggi baris sudah diukur.
  let rowHMeasured = false;
  // Timer render (debounce), waktu render terakhir, raf scroll.
  let renderTimer = 0, lastRenderAt = 0, scrollRaf = 0;
  // rowHtml: bangun satu baris <tr> untuk baris data ke-i (dengan tombol Detail).
  const rowHtml = (x, i) => { const d = detOf(x); const dom = [d.alamat, d.d_desa, d.d_kec].filter(Boolean).join(', '); const sek = d.bentuk ? (d.bentuk + ' - ' + (d.nama || '')) : (d.nama || (x._sek ? x._sek.jenjang + ' - ' + x._sek.nama : '')); return `<tr class="r" data-i="${i}"><td>${i + 1}</td><td>${esc(x.nama)}</td><td>${esc(x.jenis_kelamin)}</td><td>${x.usia ?? ''}</td><td>${esc(x.kategori)}</td><td>${esc(x.status_verifikasi)}</td><td>${esc(x.desa)}</td><td>${esc(x.kode_wilayah)}</td><td>${esc(x.nisn)}</td><td>${esc(d.ibu)}</td><td>${esc(dom)}</td><td>${esc(sek)}</td><td><button data-id="${esc(normId(x.ats_id))}">Detail</button></td></tr>`; };
  // renderInfo: tampilkan ringkasan jumlah tampil/dimuat/total, mode, cache, dan rekonsiliasi.
  const renderInfo = (shown, total) => {
    // Ambil jumlah baris tanpa detail.
    const detMissing = state.detMissing;
    // Ambil data rekonsiliasi (bila ada).
    const rc = state.recon;
    // Teks peringatan bila ada selisih total resmi vs baris tertarik.
    const rcTxt = (rc && rc.kurang > 0) ? ` | KURANG ${rc.kurang} dari ${rc.meta} (lihat console __atsRecon)` : '';
    // Teks halaman: mode sekolah / mode kab / mode wilayah biasa.
    const halTxt = state.sekMode ? `hal ${state.sekPages}${state.listDone ? ' · habis' : ''}` : state.kabMode ? `hal ${state.kabPages}${state.totalPages ? '/' + state.totalPages : ''}${state.listDone ? ' · habis' : ''}` : `hal ${state.page}${state.totalPages ? '/' + state.totalPages : ''}${state.listDone ? ' · habis' : ''}`;
    // Tulis seluruh ringkasan ke elemen info.
    $('#__info').textContent = `${shown} tampil / ${state.rows.length} dimuat / total ${state.total} (${halTxt})` + (state.sekMode ? ` | mode sekolah ${state.sekDone}/${state.sekTotal}` : '') + (state.kabMode ? ` | mode kab ${state.kabDone}/${state.kabTotal}` : '') + (detMissing ? ` | detail ${state.rows.length - detMissing}/${state.rows.length} (${detMissing} antre)` : '') + (detMissing && jjActive() && !state.sekMode ? ' | PERINGATAN: filter jenjang tidak lengkap (klik Detail++)' : '') + (_unknownBentuk.size ? ` | bentuk asing: ${[..._unknownBentuk].join(',')} (cek console)` : '') + ` | cache H${state.cache.hit}/M${state.cache.miss}` + (state.cache.oldest ? ` tertua ${ageDays(state.cache.oldest)}` : '') + ` | conc ${detConc}/${CONFIG.DET_CONC_MAX} rpm ${detRpm}` + rcTxt;
  // Penutup renderInfo.
  };
  // Antrean detail eager: semua baris yang dimuat langsung diambil detailnya secara paralel.
  // enqueueDetailRows: masukkan baris-baris baru ke antrean detail (dedupe by ats_id).
  const enqueueDetailRows = (rows) => {
    // Loop semua baris yang diberikan.
    for (const x of rows) {
      // Lewati baris kosong atau yang sudah punya detail.
      if (!x || x._det) continue;
      // Ambil id baris.
      const k = normId(x.ats_id);
      // Lewati id kosong atau yang sudah ada di antrean.
      if (!k || detQueued.has(k)) continue;
      // Tandai id sudah diantrekan.
      detQueued.add(k);
      // Masukkan baris ke antrean.
      detQueue.push(x);
    // Tutup loop.
    }
    // Bila antrean berisi dan drain belum berjalan.
    if (detQueue.length && !detRunning) {
      // Bila drain lama masih berjalan dengan generasi lain, mulai setelah selesai.
      // Pastikan AbortController detail ada dan belum dibatalkan.
      if (!state.detAc || state.detAc.signal.aborted) state.detAc = new AbortController();
      // Mulai drain bila antrean masih berisi.
      if (detQueue.length) drainDetailQueue();
    // Tutup blok mulai drain.
    }
  // Penutup enqueueDetailRows.
  };
  // drainDetailQueue: proses antrean detail secara paralel sampai habis/stop/generasi berganti.
  const drainDetailQueue = async () => {
    // Cegah dua drain berjalan bersamaan.
    if (detRunning) return;
    // Tandai drain berjalan.
    detRunning = true;
    // Catat generasi saat drain dimulai.
    const myGen = detGen;
    // Pastikan AbortController detail ada dan belum dibatalkan.
    if (!state.detAc || state.detAc.signal.aborted) state.detAc = new AbortController();
    // Helper: ambil signal abort detail saat ini.
    const detSig = () => state.detAc ? state.detAc.signal : null;
    // Try jalankan loop drain.
    try {
      // Loop selama antrean berisi, generasi sama, dan tidak di-stop.
      while (detQueue.length && myGen === detGen && !state.detStop) {
        // Ambil batch dari antrean lalu preload cache IndexedDB sekali transaksi.
        // Ambil batch hingga 200 baris dari antrean.
        const chunk = detQueue.splice(0, 200);
        // Siapkan daftar baris yang perlu diambil.
        const todo = [];
        // Loop tiap baris dalam batch.
        for (const x of chunk) {
          // Bila sudah punya detail, lepas dari antrean lalu lewati.
          if (x._det) { detQueued.delete(normId(x.ats_id)); continue; }
          // Baris yang masih perlu detail masuk todo.
          todo.push(x);
        // Tutup loop batch.
        }
        // Tidak ada yang perlu diambil, lanjut iterasi.
        if (!todo.length) continue;
        // Kumpulkan key ats_id semua baris todo.
        const keys = todo.map(x => normId(x.ats_id));
        // Preload cache detail sekali transaksi (kecuali Segarkan).
        const cached = state.runSkip ? new Map() : await idbGetMany('detail', keys);
        // Generasi berubah, hentikan.
        if (myGen !== detGen) break;
        // Daftar baris yang belum ada di cache.
        const pending = [];
        // Hitung cache hit.
        let hits = 0;
        // Loop baris todo.
        for (const x of todo) {
          // Ambil id baris.
          const k = normId(x.ats_id);
          // Ambil record cache untuk id ini.
          const rec = cached.get(k);
          // Bila cache valid dan berisi data.
          if (rec && rec.v && rec.v.data) {
            // Isi detail dari cache, tandai hit.
            x._det = flatOf(rec.v); x._hay = null; noteHit(rec.t); hits++;
            // Kurangi detMissing.
            state.detMissing = Math.max(0, state.detMissing - 1);
            // Lepas dari penanda antrean.
            detQueued.delete(k);
          // Jika tidak ada di cache, masuk pending.
          } else {
            // Tampung ke pending.
            pending.push(x);
          // Tutup cabang cache/pending.
          }
        // Tutup loop todo.
        }
        // Bila ada cache hit, jadwalkan render detail.
        if (hits) scheduleDetailRender();
        // Tidak ada pending, lanjut iterasi.
        if (!pending.length) continue;
        // Worker pool paralel untuk batch ini (adaptive concurrency via detConc).
        // Indeks baris pending untuk worker.
        let idx = 0;
        // Buffer item detail untuk ditulis batch.
        const batch = [];
        // flush: tulis buffer detail ke IndexedDB lalu kosongkan.
        const flush = async () => {
          // Tidak ada isi buffer, tidak perlu menulis.
          if (!batch.length) return;
          // Ambil isi buffer dan kosongkan.
          const items = batch.splice(0, batch.length);
          // Tulis batch detail ke IndexedDB.
          await idbSetCapMany('detail', items);
        // Penutup flush.
        };
        // runOne: ambil detail satu baris (retry + abort).
        const runOne = async (x) => {
          // Ambil key ats_id baris.
          const key = normId(x.ats_id);
          // Ambil signal abort detail.
          const sig = detSig();
          // Try ambil detail.
          try {
            // Tunggu giliran rate limit detail.
            await detGate.take(sig);
            // Generasi berubah, batalkan.
            if (myGen !== detGen) return;
            // Fetch detail-anak dari API.
            const j = await fetchJSON(`/ats-v2/api/v1/verifikasi/detail-anak/${encodeURIComponent(key)}`, 6, sig);
            // Generasi berubah, batalkan.
            if (myGen !== detGen) return;
            // Normalisasi detail, tandai cache miss.
            x._det = flatOf(j); x._hay = null; state.cache.miss++;
            // Kurangi detMissing.
            state.detMissing = Math.max(0, state.detMissing - 1);
            // Lepas dari penanda antrean.
            detQueued.delete(key);
            // Masukkan ke buffer untuk ditulis batch.
            batch.push([key, j]);
            // Buffer penuh (DET_BATCH), tulis sekarang.
            if (batch.length >= CONFIG.DET_BATCH) await flush();
            // Jadwalkan render detail.
            scheduleDetailRender();
          // Tangkap error detail.
          } catch (e) {
            // Jika karena abort.
            if (isAbort(e)) {
              // Kembalikan ke antrean agar bisa dilanjutkan (kecuali run sudah diganti).
              // Kembalikan baris ke antrean (bila generasi sama).
              if (myGen === detGen) { detQueued.delete(key); detQueue.push(x); }
              // Selesai untuk error abort.
              return;
            // Tutup cabang abort.
            }
            // Retry sekali; setelah itu tandai selesai-gagal (Detail++ bisa retry manual).
            // Naikkan penghitung gagal.
            x._detFail = (x._detFail || 0) + 1;
            // Lepas dari penanda antrean.
            detQueued.delete(key);
            // Bila baru gagal sekali, coba lagi.
            if (x._detFail < 2) {
              // Tandai akan dicoba ulang.
              detQueued.add(key);
              // Dorong kembali ke antrean.
              detQueue.push(x);
            // Jika sudah gagal dua kali.
            } else {
              // Tandai selesai-gagal (Detail++ bisa retry).
              x._detDone = true;
            // Tutup cabang retry.
            }
          // Tutup catch.
          }
        // Penutup runOne.
        };
        // worker: ambil baris pending satu per satu.
        const worker = async () => {
          // Loop selama masih ada pending dan belum stop.
          while (idx < pending.length && myGen === detGen && !state.detStop && !(state.detAc && state.detAc.signal.aborted)) {
            // Hentikan bila WAF berulang.
            if (wafHits >= CONFIG.WAF_STOP_HITS) {
              // Pesan WAF berulang.
              setSt('detail dihentikan: WAF terdeteksi berulang. Tunggu beberapa menit lalu klik Detail++.');
              // Selesai worker.
              return;
            // Tutup cek WAF.
            }
            // Tunggu bila worker aktif sudah mencapai batas.
            if (detActive >= detConc) { await sleep(60, detSig()).catch(() => {}); continue; }
            // Ambil baris pending berikutnya.
            const x = pending[idx++];
            // Naikkan jumlah worker aktif.
            detActive++;
            // Jalankan runOne lalu turunkan worker aktif.
            try { await runOne(x); } finally { detActive--; }
          // Tutup loop worker.
          }
        // Penutup worker.
        };
        // Jalankan worker paralel min(DET_CONC_MAX, pending).
        await Promise.all(Array.from({ length: Math.min(CONFIG.DET_CONC_MAX, pending.length) }, () => worker()));
        // Tulis sisa buffer detail.
        await flush();
        // Generasi berubah, hentikan drain.
        if (myGen !== detGen) break;
        // Kembalikan sisa yang belum diproses (mis. dihentikan WAF) agar bisa dilanjutkan.
        // Bila masih ada pending belum diproses.
        if (idx < pending.length) {
          // Loop sisa pending.
          for (let j = idx; j < pending.length; j++) {
            // Ambil baris.
            const x = pending[j];
            // Kembalikan ke antrean bila belum selesai.
            if (!x._det && !x._detDone) detQueue.push(x);
          // Tutup loop sisa.
          }
        // Tutup if sisa.
        }
        // WAF berulang, hentikan loop drain.
        if (wafHits >= CONFIG.WAF_STOP_HITS) break;
      // Tutup while drain.
      }
    // Finally: selalu tandai drain selesai.
    } finally {
      // Tandai drain tidak berjalan.
      detRunning = false;
      // Lanjutkan sisa antrean yang belum selesai (bukan karena stop / WAF berulang).
      // Bila antrean berisi dan tidak di-stop/WAF.
      if (detQueue.length && !state.detStop && wafHits < CONFIG.WAF_STOP_HITS) {
        // Bila generasi masih sama.
        if (myGen === detGen) {
          // Ambil baris yang belum punya detail.
          const retry = detQueue.filter(x => !x._det && !x._detDone);
          // Bila ada, mulai drain lagi.
          if (retry.length) drainDetailQueue();
        // Jika generasi sudah berganti.
        } else {
          // Run baru sudah menggantikan generasi lama: mulai drain untuk antrean baru.
          // Jadwalkan drain untuk antrean baru.
          setTimeout(() => { if (detQueue.length && !detRunning && !state.detStop) drainDetailQueue(); }, 0);
        // Tutup if generasi.
        }
      // Tutup if antrean.
      }
    // Tutup finally.
    }
  // Penutup drainDetailQueue.
  };
  // updateVpBar: perbarui info halaman tampilan & tombol Prev/Next.
  const updateVpBar = () => {
    // Jumlah halaman tampilan.
    const n = state.vpTotal || 0;
    // Jumlah baris setelah filter.
    const totalRows = state.view.length;
    // Nomor baris awal halaman tampilan.
    const a = totalRows ? state.vp * state.vpSize + 1 : 0;
    // Nomor baris akhir halaman tampilan.
    const b = Math.min(totalRows, (state.vp + 1) * state.vpSize);
    // Ambil elemen info halaman tampilan.
    const el = $('#__vpinfo');
    // Tulis info halaman tampilan.
    if (el) el.textContent = `hal tampil ${n ? state.vp + 1 : 0}/${n} · baris ${a}–${b} dari ${totalRows}${state.listDone ? '' : ' (data belum habis)'}`;
    // Ambil tombol Prev dan Next.
    const pv = $('#__prev'), nx = $('#__next');
    // Prev nonaktif di halaman pertama.
    if (pv) pv.disabled = state.vp <= 0;
    // Next nonaktif di halaman terakhir bila data habis.
    if (nx) nx.disabled = (n === 0 || (state.vp + 1 >= n)) && state.listDone;
  // Penutup updateVpBar.
  };
  // renderView: render baris terlihat halaman tampilan (virtual table).
  const renderView = () => {
    // Seluruh baris hasil filter.
    const all = state.view;
    // Ambil tbody dan wrapper scroll.
    const tb = $('#__tb'), wrap = $('#__wrap');
    // Indeks awal halaman tampilan.
    const pageStart = state.vp * state.vpSize;
    // Iris baris untuk halaman tampilan aktif.
    const pageRows = all.slice(pageStart, pageStart + state.vpSize);
    // Perbarui info ringkasan.
    renderInfo(pageRows.length, all.length);
    // Perbarui bar halaman tampilan.
    updateVpBar();
    // Halaman kosong: kosongkan tabel.
    if (!pageRows.length) { tb.innerHTML = ''; lastRenderAt = Date.now(); return; }
    // Tinggi area scroll terlihat.
    const viewH = wrap.clientHeight || 600;
    // Posisi scroll saat ini.
    const stTop = wrap.scrollTop || 0;
    // Indeks baris pertama yang dirender (buffer 10).
    const start = Math.min(Math.max(0, pageRows.length - 1), Math.max(0, Math.floor(stTop / ROW_H) - 10));
    // Jumlah baris dirender (viewport + buffer).
    const count = Math.ceil(viewH / ROW_H) + 20;
    // Indeks akhir baris yang dirender.
    const end = Math.min(pageRows.length, start + count);
    // Tinggi spacer atas.
    const topH = start * ROW_H;
    // Tinggi spacer bawah.
    const botH = Math.max(0, (pageRows.length - end) * ROW_H);
    // Siapkan string HTML.
    let html = '';
    // Spacer atas bila ada.
    if (topH) html += `<tr class="sp"><td colspan="13" style="height:${topH}px"></td></tr>`;
    // Loop baris terlihat, bangun HTML.
    for (let i = start; i < end; i++) { const x = pageRows[i]; html += rowHtml(x, pageStart + i); }
    // Spacer bawah bila ada.
    if (botH) html += `<tr class="sp"><td colspan="13" style="height:${botH}px"></td></tr>`;
    // Pasang HTML ke tbody.
    tb.innerHTML = html;
    // Catat waktu render.
    lastRenderAt = Date.now();
    // Bila tinggi baris belum diukur.
    if (!rowHMeasured) {
      // Ambil baris pertama hasil render.
      const tr = tb.querySelector('tr.r');
      // Ukur tinggi baris; render ulang bila berbeda.
      if (tr) { const h = tr.getBoundingClientRect().height; if (h > 10) { const changed = Math.abs(h - ROW_H) > 0.5; ROW_H = h; rowHMeasured = true; if (changed) renderView(); } }
    // Tutup if ukur.
    }
  // Penutup renderView.
  };
  // render: hitung ulang view, total halaman, reset halaman, renderView.
  const render = () => {
    // Perbarui key filter jenjang.
    state.jjKey = `${state.jj.sma ? 1 : 0}${state.jj.smk ? 1 : 0}${state.jj.slb ? 1 : 0}`;
    // Hitung ulang baris hasil filter.
    state.view = filtered();
    // Hitung jumlah halaman tampilan.
    state.vpTotal = Math.max(0, Math.ceil(state.view.length / state.vpSize));
    // Ambil wrapper scroll.
    const wrap = $('#__wrap');
    // Signature filter saat ini.
    const sig = `${state.q}|${state.kat}|${state.stat}|${state.sort}|${state.jjKey}`;
    // Bila filter berubah, reset scroll ke atas.
    if (wrap && wrap.scrollTop > 0 && state.lastFilterSig && state.lastFilterSig !== sig) wrap.scrollTop = 0;
    // Bila filter berubah, reset halaman ke 0.
    if (state.lastFilterSig && state.lastFilterSig !== sig) state.vp = 0;
    // Simpan signature filter.
    state.lastFilterSig = sig;
    // Jaga vp tidak negatif.
    if (state.vp < 0) state.vp = 0;
    // Bila tidak ada halaman, vp = 0.
    if (state.vpTotal === 0) state.vp = 0;
    // Clamp vp ke halaman terakhir.
    else if (state.vp >= state.vpTotal) state.vp = state.vpTotal - 1;
    // Render halaman tampilan.
    renderView();
  // Penutup render.
  };
  // scheduleRender: jadwalkan render (debounce RENDER_MS).
  const scheduleRender = () => {
    // Sudah ada timer, abaikan.
    if (renderTimer) return;
    // Hitung sisa waktu tunggu sejak render terakhir.
    const wait = Math.max(0, CONFIG.RENDER_MS - (Date.now() - lastRenderAt));
    // Pasang timer render.
    renderTimer = setTimeout(() => { renderTimer = 0; render(); }, wait);
  // Penutup scheduleRender.
  };
  // Detail masuk: kalau tidak ada filter/query/jj aktif, cukup repaint baris terlihat
  // scheduleDetailRender: render saat detail masuk.
  const scheduleDetailRender = () => {
    // Naikkan revisi detail.
    state.detRev++;
    // Bila ada filter aktif, perlu render penuh.
    if (jjActive() || state.q || state.kat || state.stat) { scheduleRender(); return; }
    // Sudah ada timer, biarkan jalan.
    if (renderTimer) return;
    // Jeda minimal 200 ms sejak render terakhir.
    const wait = Math.max(0, 200 - (Date.now() - lastRenderAt));
    // Pasang timer (renderView atau render penuh).
    renderTimer = setTimeout(() => { renderTimer = 0; if (jjActive() || state.q || state.kat || state.stat) render(); else renderView(); }, wait);
  // Penutup scheduleDetailRender.
  };
  // onScroll: render ulang baris terlihat saat scroll (rAF).
  const onScroll = () => {
    // Sudah ada rAF terjadwal.
    if (scrollRaf) return;
    // Jadwalkan renderView pada frame berikutnya.
    scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; renderView(); });
  // Penutup onScroll.
  };
  // Pasang listener scroll pada wrapper.
  $('#__wrap').addEventListener('scroll', onScroll, { passive: true });
  // Render ulang saat ukuran jendela berubah.
  window.addEventListener('resize', () => scheduleRender());
  // Delegasi klik tombol Detail pada baris.
  if (!root.__deleg) { root.__deleg = 1; $('#__tb').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); if (b) showDetail(b.dataset.id); }); }
  // Variabel pacing adaptif: konkurensi detail, streak sukses, jeda WAF, hit WAF, rpm detail/list.
  let detConc = CONFIG.DET_CONC_MAX, okStreak = 0, wafUntil = 0, wafHits = 0, detRpm = CONFIG.DET_RPM, listRpm = CONFIG.LIST_RPM;
  // --- deteksi WAF + pacing adaptif (agresif, turun otomatis saat diblok) ---
  // Deteksi content-type HTML (halaman WAF).
  const isWafCT = (ct) => /text\/html/i.test(ct || '');
  // Deteksi tanda tangan halaman WAF di body.
  const isWafBody = (txt) => /Akses Ditolak|SUPPORT ID|sl-waf-script|_sl_waf|safeline/i.test((txt || '').slice(0, 2000));
  // waitWaf: tunggu sampai masa blokir WAF berakhir.
  const waitWaf = async (signal) => {
    // Loop selama masih diblokir.
    while (Date.now() < wafUntil) {
      // Bila signal dibatalkan, lempar AbortError.
      if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
      // Sisa detik blokir.
      const s = Math.ceil((wafUntil - Date.now()) / 1000);
      // Tampilkan status jeda WAF.
      setSt(`diblok WAF — jeda ${s}s (lanjut otomatis)`);
      // Tidur maksimal 1 detik lalu cek lagi.
      await sleep(Math.min(1000, Math.max(100, wafUntil - Date.now())), signal);
    // Tutup while.
    }
  // Penutup waitWaf.
  };
  // noteWaf: catat hit WAF, turunkan pacing, hitung cooling.
  const noteWaf = (msg) => {
    // Naikkan hit WAF, reset streak sukses.
    wafHits++; okStreak = 0;
    // Turunkan konkurensi detail setengahnya.
    detConc = Math.max(CONFIG.DET_CONC_MIN, Math.floor(detConc / 2));
    // Turunkan rpm detail setengahnya.
    detRpm = Math.max(CONFIG.DET_RPM_MIN, Math.floor(detRpm / 2));
    // Turunkan rpm list setengahnya.
    listRpm = Math.max(30, Math.floor(listRpm / 2));
    // Masa cooling eksponensial (maks. 180 detik).
    const cool = Math.min(15000 * Math.pow(1.7, Math.min(wafHits, 4)), 180000);
    // Perpanjang masa blokir WAF.
    wafUntil = Math.max(wafUntil, Date.now() + cool);
    // Kembalikan Error penanda WAF.
    return new Error(msg || 'WAF: permintaan diblok sementara');
  // Penutup noteWaf.
  };
  // noteOk: catat sukses, naikkan pacing tiap 30 sukses.
  const noteOk = () => {
    // Naikkan streak sukses.
    okStreak++;
    // Bila sudah 30 sukses berturut-turut.
    if (okStreak >= 30) {
      // Reset streak dan hit WAF.
      okStreak = 0; wafHits = 0;
      // Naikkan konkurensi detail.
      if (detConc < CONFIG.DET_CONC_MAX) detConc++;
      // Naikkan rpm detail 10.
      if (detRpm < CONFIG.DET_RPM) detRpm = Math.min(CONFIG.DET_RPM, detRpm + 10);
      // Naikkan rpm list 10.
      if (listRpm < CONFIG.LIST_RPM) listRpm = Math.min(CONFIG.LIST_RPM, listRpm + 10);
    // Tutup if streak.
    }
  // Penutup noteOk.
  };
  // makeGate: rate limiter sliding-window per menit.
  const makeGate = (getMax) => {
    // State gate (jendela, timestamp, waktu kirim berikutnya).
    const g = { win: 60000, stamps: [], nextAt: 0 };
    // take: tunggu sampai boleh kirim (bisa dibatalkan).
    g.take = async (signal) => {
      // Loop sampai boleh.
      for (;;) {
        // Bila dibatalkan, lempar AbortError.
        if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
        // Waktu sekarang.
        const now = Date.now();
        // Batas maksimal per menit (minimal 1).
        const max = Math.max(1, getMax());
        // Buang timestamp di luar jendela 60 detik.
        g.stamps = g.stamps.filter(t => now - t < g.win);
        // Jarak minimum antar permintaan.
        const spacing = Math.floor(g.win / max / 2);
        // Bila di bawah kuota dan boleh kirim, izinkan.
        if (g.stamps.length < max && now >= g.nextAt) { g.stamps.push(now); g.nextAt = now + spacing; return; }
        // Sisa waktu tunggu jendela penuh.
        const waitWin = g.stamps.length >= max ? g.win - (now - g.stamps[0]) + 60 : 0;
        // Sisa waktu tunggu jarak antar permintaan.
        const waitSp = Math.max(0, g.nextAt - now);
        // Ambil waktu tunggu terbesar (minimal 80 ms).
        const wait = Math.max(80, Math.max(waitWin, waitSp));
        // Tampilkan status kuota dan jeda.
        setSt(`kuota ${g.stamps.length}/${max}/mnt — jeda ${(wait / 1000).toFixed(1)}s`);
        // Tidur sejenak lalu cek lagi.
        await sleep(Math.min(wait, 1500), signal);
      // Tutup loop.
      }
    // Penutup take.
    };
    // Kembalikan gate.
    return g;
  // Penutup makeGate.
  };
  // Gate khusus detail (detRpm adaptif).
  const detGate = makeGate(() => detRpm);
  // Gate khusus list (listRpm adaptif).
  const listGate = makeGate(() => listRpm);
  // fetchJSON: fetch dengan retry, deteksi WAF, clamp per_page.
  async function fetchJSON(url, retries = 6, signal = null) {
    // Error terakhir untuk dilaporkan.
    let lastErr = null;
    // Loop percobaan.
    for (let a = 0; ; a++) {
      // Bila dibatalkan, lempar AbortError.
      if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
      // Tunggu bila dalam masa blokir WAF.
      await waitWaf(signal);
      // Tanpa token, lempar error panduan.
      if (!TOKEN) throw new Error('token kosong — login ATS lalu ambil Bearer dari DevTools Network, atau isi di panel token / __atsSetToken(\'eyJ...\')');
      // Fetch API dengan credentials + Authorization Bearer.
      const res = await fetch(url, { credentials: 'include', signal: signal || undefined, headers: { Accept: 'application/json', Authorization: 'Bearer ' + TOKEN } });
      // Ambil content-type respons.
      const ct = res.headers.get('content-type') || '';
      // 401: sesi habis.
      if (res.status === 401) { try { await res.body?.cancel(); } catch {} throw new Error('401: login ulang'); }
      // deteksi dini: HTML dari API = WAF, jangan baca body penuh
      // Deteksi HTML/WAF atau status 429/468/5xx.
      if (isWafCT(ct) || res.status === 429 || res.status === 468 || res.status >= 500) {
        // Batalkan baca body.
        try { await res.body?.cancel(); } catch {}
        // Ambil header Retry-After.
        const ra = parseFloat(res.headers.get('retry-after') || '');
        // Catat WAF/HTTP error.
        lastErr = noteWaf(isWafCT(ct) ? 'WAF: permintaan diblok sementara' : 'HTTP ' + res.status);
        // Perpanjang blokir sesuai Retry-After.
        if (!isNaN(ra) && ra > 0) wafUntil = Math.max(wafUntil, Date.now() + Math.min(ra, 180) * 1000);
        // Tunggu masa blokir.
        await waitWaf(signal);
        // Bila percobaan habis, lempar error.
        if (a >= retries) throw lastErr;
        // Lanjut percobaan berikutnya.
        continue;
      // Tutup blok WAF.
      }
      // Baca body sebagai teks.
      const txt = await res.text();
      // Bila body berisi tanda tangan WAF.
      if (isWafBody(txt)) {
        // Catat WAF.
        lastErr = noteWaf();
        // Tunggu masa blokir.
        await waitWaf(signal);
        // Bila percobaan habis, lempar error.
        if (a >= retries) throw lastErr;
        // Lanjut percobaan.
        continue;
      // Tutup blok body WAF.
      }
      // Bila status bukan 2xx.
      if (!res.ok) {
        // surface pesan asli server (mis. "per_page maksimal 100") + auto-clamp 400 validation
        // Siapkan body hasil parse.
        let body = null;
        // Parse body JSON.
        try { body = txt.trim() ? JSON.parse(txt) : null; } catch {}
        // Bila 400 dan pesan menyebut per_page.
        if (res.status === 400 && /per_page/i.test(JSON.stringify(body || txt).slice(0, 500))) {
          // Cari angka batas 'maksimal N'.
          const m = /maksimal\s+(\d+)/i.exec(JSON.stringify(body || '') + ' ' + txt);
          // Bila ketemu angka batas.
          if (m) {
            // Tentukan cap baru (1..PER_PAGE).
            const cap = Math.max(1, Math.min(parseInt(m[1], 10) || CONFIG.PER_PAGE, CONFIG.PER_PAGE));
            // Parse URL untuk ubah query.
            const u = new URL(url, location.origin);
            // Bila per_page belum sama dengan cap.
            if (u.searchParams.get('per_page') !== String(cap)) {
              // Set per_page ke cap.
              u.searchParams.set('per_page', String(cap));
              // Bila percobaan habis, lempar error.
              if (a >= retries) throw new Error('400: ' + errMsgOf(body, 'per_page melebihi batas server'));
              // Bangun ulang URL dengan query baru.
              url = u.pathname + u.search;
              // Simpan perPage efektif.
              state.perPage = cap;
              // Lanjut percobaan dengan URL baru.
              continue;
            // Tutup if per_page sama.
            }
          // Tutup if angka batas.
          }
        // Tutup if status 400.
        }
        // Lempar error dengan status + pesan server.
        throw new Error(res.status + ': ' + errMsgOf(body, 'HTTP ' + res.status));
      // Tutup if !res.ok.
      }
      // Bila body kosong.
      if (!txt.trim()) {
        // Catat error respon kosong.
        lastErr = new Error('respon kosong');
        // Tidur backoff acak.
        await sleep(Math.min(1200 + Math.random() * 1200 + a * 800, 12000), signal);
        // Bila percobaan habis, lempar.
        if (a >= retries) throw lastErr;
        // Lanjut percobaan.
        continue;
      // Tutup if body kosong.
      }
      // Try parse JSON.
      try {
        // Parse teks jadi objek.
        const j = JSON.parse(txt);
        // Catat sukses.
        noteOk();
        // Kembalikan objek hasil.
        return j;
      // Tangkap error parse.
      } catch (e) {
        // Catat error JSON rusak.
        lastErr = new Error('JSON rusak');
        // Tidur backoff acak.
        await sleep(Math.min(1200 + Math.random() * 1200 + a * 800, 12000), signal);
        // Bila percobaan habis, lempar.
        if (a >= retries) throw lastErr;
      // Tutup catch parse.
      }
    // Tutup loop percobaan.
    }
  // Penutup fetchJSON.
  }
  // Tombol Detail++: retry semua baris yang belum punya detail (reset status gagal, lalu enqueue).
  // ensureDetails: tombol Detail++ — antrekan ulang baris tanpa detail.
  async function ensureDetails(manual) {
    // Ambil semua baris tanpa detail.
    const missing = state.rows.filter(x => !x._det);
    // Tidak ada yang kurang, render dan beri status.
    if (!missing.length) { render(); setSt('semua detail sudah terisi.'); return; }
    // Batalkan drain lama dan mulai generasi baru agar tidak ada duplikasi/antrean basi.
    // Naikkan generasi detail.
    detGen++;
    // Batalkan fetch detail yang sedang berjalan.
    abortDet();
    // Kosongkan antrean dan reset hit WAF.
    detQueue.length = 0; detQueued.clear(); wafHits = 0;
    // Izinkan detail berjalan lagi.
    state.detStop = false;
    // Buat AbortController detail baru.
    state.detAc = new AbortController();
    // Reset status gagal untuk semua baris yang diulang.
    for (const x of missing) { x._detDone = false; x._detFail = 0; }
    // Masukkan baris ke antrean detail.
    enqueueDetailRows(missing);
    // Pastikan drain dimulai setelah jeda singkat.
    setTimeout(() => { if (detQueue.length && !detRunning && !state.detStop) drainDetailQueue(); }, 50);
    // Tampilkan status jumlah baris yang diantrekan.
    setSt(`detail: ${missing.length} baris diantrekan ulang (paralel ${detConc}, rpm ${detRpm}).`);
  // Penutup ensureDetails.
  }
  // --- Pagination list mode: chunk per PAGE_CHUNK (20) halaman ---
  // appendRows: tambah baris ke state.rows dengan dedupe ats_id.
  const appendRows = (rows, tagFn) => {
    // Daftar baris yang benar-benar ditambahkan.
    const added = [];
    // Loop baris masukan.
    for (const r of (rows || [])) {
      // Panggil tagFn bila ada (mis. tandai _sek).
      if (tagFn) tagFn(r);
      // Ambil id baris.
      const k = normId(r.ats_id);
      // Bila id sudah ada, lewati (dedupe).
      if (k && state.ids.has(k)) continue;
      // Tandai id sudah ada.
      if (k) state.ids.add(k);
      // Tambah ke state.rows dan daftar added.
      state.rows.push(r); added.push(r);
    // Tutup loop.
    }
    // Bila ada yang ditambahkan, tandai rows berubah dan antrekan detail.
    if (added.length) { state.rowsRev++; enqueueDetailRows(added); }
    // Kembalikan jumlah baris ditambahkan.
    return added.length;
  // Penutup appendRows.
  };
  // beginListRun: reset state daftar/detail untuk run baru.
  const beginListRun = (skip) => {
    // Tandai stop agar run lama berhenti.
    state.stopList = true; state.detStop = true;
    // Naikkan runId, batalkan aktivitas, reset antrean detail.
    state.runId++; abortRun(); detGen++; detQueue.length = 0; detQueued.clear();
    // Kosongkan baris, id, status pagination.
    state.rows = []; state.ids = new Set(); state.page = 0; state.total = 0; state.totalPages = 0; state.listDone = false;
    // Reset halaman tampilan.
    state.vp = 0; state.vpTotal = 0;
    // Reset statistik cache.
    state.cache.hit = 0; state.cache.miss = 0; state.cache.oldest = 0;
    // Reset status loading & detMissing.
    state.listLoading = false; state.detLoading = false; state.detMissing = 0;
    // Reset state mode sekolah.
    state.sekMode = false; state.sekDone = 0; state.sekTotal = 0; state.sekPages = 0; state.sekCtx = null;
    // Reset state mode kab & rekonsiliasi.
    state.kabMode = false; state.kabDone = 0; state.kabTotal = 0; state.kabPages = 0; state.kabCtx = null; state.recon = null;
    // Simpan mode Segarkan (bypass cache).
    state.runSkip = !!skip;
    // Buat AbortController detail baru.
    state.detAc = new AbortController();
    // Tandai rows berubah, kosongkan cache turunan.
    state.rowsRev++; state.sortedBase = null; state.fCache = null; state.view = [];
    // Render ulang UI.
    render();
  // Penutup beginListRun.
  };
  // Kembalikan status: 'ok' (chunk selesai), 'done' (habis), 'aborted', 'error', 'busy'.
  // loadListChunk: muat satu chunk (n halaman) wilayah aktif.
  async function loadListChunk(n) {
    // Tolak bila list sedang dimuat.
    if (state.listLoading) { setSt('daftar sedang dimuat, tunggu / Stop dulu...'); return 'busy'; }
    // Kembalikan done bila sudah habis.
    if (state.listDone) { setSt('semua halaman sudah dimuat.'); return 'done'; }
    // Tandai loading, izinkan stop dimatikan.
    state.listLoading = true; state.stopList = false; state.detStop = false;
    // Batalkan request list lama.
    abortList();
    // AbortController baru untuk run ini.
    const ac = new AbortController(); state.ac = ac;
    // Catat runId saat ini.
    const myRun = state.runId;
    // Kode wilayah aktif.
    const wil = activeKode();
    // Mode Segarkan (bypass cache).
    const skip = state.runSkip;
    // Jumlah halaman per chunk.
    const chunk = Math.max(1, n || CONFIG.PAGE_CHUNK);
    // Halaman pertama yang diambil.
    const startPage = state.page + 1;
    // Waktu render terakhir & penanda halaman pendek.
    let lastRender = 0, sawShort = false;
    // Status hasil akhir.
    let status = 'ok';
    // fetchPage: ambil satu halaman dari cache/API.
    const fetchPage = async (p) => {
      // Per_page efektif.
      const ppNow = state.perPage || CONFIG.PER_PAGE;
      // Key cache halaman.
      const lk = `${wil}:${p}:${ppNow}`;
      // Coba cache IndexedDB (kecuali Segarkan).
      if (!skip) { const rec = await idbRec('list', lk); if (rec) { noteHit(rec.t); return rec.v; } }
      // Catat cache miss.
      state.cache.miss++;
      // Tunggu giliran rate limit list.
      await listGate.take(ac.signal);
      // Fetch halaman siswa dari API.
      const j = await fetchJSON(`/ats-v2/api/v1/verifikasi/siswa?kode_wilayah=${encodeURIComponent(wil)}&page=${p}&per_page=${ppNow}`, 6, ac.signal);
      // Bila server meng-clamp per_page, simpan di key per_page efektif agar hit berikutnya konsisten.
      // Per_page setelah clamp.
      const ppAfter = state.perPage || CONFIG.PER_PAGE;
      // Key simpan memakai per_page efektif.
      const lkStore = ppAfter === ppNow ? lk : `${wil}:${p}:${ppAfter}`;
      // Tulis halaman ke cache IndexedDB.
      await idbSetCap('list', lkStore, j);
      // Jeda antar permintaan list.
      if (CONFIG.LIST_DELAY > 0) await sleep(CONFIG.LIST_DELAY, ac.signal).catch(() => {});
      // Kembalikan respons halaman.
      return j;
    // Penutup fetchPage.
    };
    // abortable: bungkus promise agar error tidak melempar.
    const abortable = (p) => p && typeof p.then === 'function' ? p.then(v => ({ ok: true, v }), e => ({ ok: false, e })) : { ok: true, v: p };
    // Try fase pengambilan chunk.
    try {
      // Fase 1: ambil page pertama untuk total + per_page efektif
      // Ambil halaman pertama secara abortable.
      const fr = await abortable(fetchPage(startPage));
      // Run berganti, kembalikan aborted.
      if (myRun !== state.runId) return 'aborted';
      // Bila dibatalkan/stop, aborted.
      if (ac.signal.aborted || state.stopList) { status = 'aborted'; return status; }
      // Bila halaman pertama gagal, error.
      if (!fr.ok) { if (!isAbort(fr.e)) setSt('error: ' + fr.e.message); status = 'error'; return status; }
      // Respons halaman pertama.
      const first = fr.v;
      // Total resmi dari meta.
      const metaTotal = (first.meta && first.meta.total);
      // Simpan total.
      if (metaTotal != null) state.total = metaTotal;
      // Per_page efektif.
      const ppEff = state.perPage || CONFIG.PER_PAGE;
      // Baris halaman pertama.
      const firstRows = (first && first.data) || [];
      // Hitung jumlah halaman total.
      const totalPages = state.total ? Math.max(1, Math.ceil(state.total / ppEff)) : 0;
      // Simpan totalPages.
      state.totalPages = totalPages;
      // Halaman terakhir chunk ini.
      const maxPages = totalPages ? Math.min(startPage + chunk - 1, totalPages) : startPage + chunk - 1;
      // Bila melebihi total, selesai.
      if (totalPages && startPage > totalPages) { state.listDone = true; state.listLoading = false; return 'done'; }
      // Tandai halaman pendek.
      if (firstRows.length < ppEff) sawShort = true;
      // Tambahkan baris halaman pertama.
      appendRows(firstRows);
      // Simpan nomor halaman terakhir.
      state.page = startPage;
      // Hitung ulang detMissing.
      refreshDetMissing();
      // Tampilkan status rentang halaman.
      setSt(`hal ${startPage}–${maxPages} · ${state.rows.length}/${state.total || '?'}... (paralel ${CONFIG.LIST_CONC})`);
      // Render.
      render();
      // Bila masih ada halaman sisa.
      if (!sawShort && !(state.total && state.rows.length >= state.total) && maxPages > startPage) {
        // kumpulkan halaman sisanya paralel
        // Peta hasil halaman.
        const results = new Map();
        // Halaman berikutnya yang diambil.
        let nextP = startPage + 1;
        // Pointer halaman yang sudah ditambahkan.
        let pagePtr = startPage;
        // Penanda hentikan fetch.
        let stopFetch = false;
        // Worker paralel (maks. LIST_CONC).
        const workers = Array.from({ length: Math.min(CONFIG.LIST_CONC, Math.max(0, maxPages - startPage)) }, () => (async () => {
          // Loop worker.
          while (!stopFetch && nextP <= maxPages && !state.stopList && myRun === state.runId && !ac.signal.aborted) {
            // Ambil nomor halaman berikutnya.
            const p = nextP++;
            // Try ambil halaman.
            try {
              // Ambil halaman.
              const j = await fetchPage(p);
              // Simpan baris ke peta.
              results.set(p, (j && j.data) || []);
            // Tangkap error halaman.
            } catch (e) {
              // Abort: worker berhenti.
              if (isAbort(e)) return;
              // Error lain: simpan null.
              results.set(p, null);
            // Tutup catch.
            }
          // Tutup loop worker.
          }
        // Penutup worker.
        })());
        // consumer: append berurutan saat halaman berikutnya sudah siap
        // appendReady: tambahkan halaman siap secara berurutan.
        const appendReady = () => {
          // Loop selama halaman berikutnya siap.
          while (results.has(pagePtr + 1)) {
            // Nomor halaman berikutnya.
            const p = pagePtr + 1;
            // Ambil baris halaman.
            const rows = results.get(p);
            // Hapus dari peta.
            results.delete(p);
            // Majukan pointer.
            pagePtr = p;
            // Gagal: hentikan fetch.
            if (rows === null) { stopFetch = true; break; }
            // Kosong: hentikan fetch.
            if (!rows.length) { stopFetch = true; break; }
            // Tandai halaman pendek.
            if (rows.length < (state.perPage || CONFIG.PER_PAGE)) sawShort = true;
            // Tambahkan baris.
            appendRows(rows);
            // Simpan nomor halaman.
            state.page = p;
            // Persentase progres.
            const pct = state.total ? ` (${Math.round(state.rows.length / state.total * 100)}%)` : '';
            // Tampilkan status.
            setSt(`hal ${startPage}–${maxPages} · hal ${p} — ${state.rows.length}/${state.total || '?'}${pct}... (Stop untuk henti)`);
            // Waktu sekarang.
            const t = Date.now();
            // Throttle render 1,5 detik.
            if (t - lastRender > 1500) { lastRender = t; refreshDetMissing(); render(); }
            // Sudah mencapai total.
            if (state.total && state.rows.length >= state.total) { stopFetch = true; break; }
            // Halaman pendek.
            if (sawShort) { stopFetch = true; break; }
          // Tutup while appendReady.
          }
        // Penutup appendReady.
        };
        // watcher: panggil appendReady periodik.
        const watcher = (async () => {
          // Loop selama masih ada pekerjaan.
          while (!stopFetch && !state.stopList && myRun === state.runId && !ac.signal.aborted) {
            // Proses halaman siap.
            appendReady();
            // Semua selesai, keluar.
            if (nextP > maxPages && results.size === 0) break;
            // Tidur 120 ms.
            await sleep(120).catch(() => {});
          // Tutup while watcher.
          }
        // Penutup watcher.
        })();
        // Tunggu worker & watcher selesai.
        await Promise.all([...workers, watcher]);
        // Proses sisa halaman siap.
        if (!ac.signal.aborted) appendReady();
      // Tutup blok fetch paralel.
      }
      // Hitung ulang detMissing dan render.
      refreshDetMissing(); render();
      // Run berganti, aborted.
      if (myRun !== state.runId) return 'aborted';
      // Jumlah halaman total.
      const tp = state.totalPages || 0;
      // Tandai listDone.
      state.listDone = sawShort || (!!tp && state.page >= tp) || (!!state.total && state.rows.length >= state.total);
      // Persentase progres.
      const pct = state.total ? ` (${Math.round(state.rows.length / state.total * 100)}%)` : '';
      // Bila dihentikan, status aborted.
      if (state.stopList || ac.signal.aborted) { status = 'aborted'; setSt(`dihentikan: hal ${startPage}–${state.page} · ${state.rows.length}/${state.total || '?'} — klik +20 pg untuk lanjut`); }
      // Pesan chunk selesai.
      else setSt(`chunk selesai: hal ${startPage}–${state.page}${tp ? '/' + tp : ''} · ${state.rows.length}/${state.total || '?'}${pct}${state.listDone ? ' · semua termuat' : ' — klik +20 pg'}`);
      // Status done bila habis.
      if (state.listDone) status = 'done';
    // Tangkap error level chunk.
    } catch (e) {
      // Abort/stop: aborted.
      if (isAbort(e) || state.stopList) { status = 'aborted'; setSt(`dihentikan: hal ${startPage}–${state.page} · ${state.rows.length}/${state.total || '?'} — klik +20 pg untuk lanjut`); }
      // Error lain.
      else { status = 'error'; setSt('error: ' + e.message); }
    // Finally: matikan loading.
    } finally {
      // Matikan listLoading.
      if (myRun === state.runId) state.listLoading = false;
    // Tutup finally.
    }
    // Kembalikan status.
    return status;
  // Penutup loadListChunk.
  }
  // loadAllListChunks: loop chunk sampai habis/stop.
  async function loadAllListChunks() {
    // Catat runId.
    const myRun = state.runId;
    // Loop tanpa batas.
    for (;;) {
      // Berhenti bila stop/habis/run berganti.
      if (state.stopList || state.listDone || state.runId !== myRun) break;
      // Muat satu chunk.
      const st = await loadListChunk(CONFIG.PAGE_CHUNK);
      // Berhenti bila bukan ok.
      if (st !== 'ok') break;
      // Cek kondisi berhenti.
      if (state.stopList || state.listDone || state.runId !== myRun) break;
      // Jeda antar chunk.
      await sleep(60).catch(() => {});
    // Tutup loop.
    }
  // Penutup loadAllListChunks.
  }
  // --- Muat data server-side per sekolah (dipicu filter jenjang) ---
  // Pagination: budget CONFIG.PAGE_CHUNK fetch halaman per chunk (bukan per sekolah).
  // loadSekChunk: daftar siswa per sekolah (budget n fetch/chunk).
  async function loadSekChunk(budget) {
    // Tolak bila list sedang dimuat.
    if (state.listLoading) { setSt('daftar sedang dimuat, tunggu / Stop dulu...'); return 'busy'; }
    // Konteks mode sekolah.
    let ctx = state.sekCtx;
    // Inisialisasi bila belum ada.
    if (!ctx) {
      // Sekolah yang cocok wilayah + jenjang.
      const allSek = sekForActive();
      // Pisahkan sekolah pending.
      const pendingSek = allSek.filter(s => !s.sid);
      // Sekolah dengan sid valid.
      const schools = allSek.filter(s => !!s.sid);
      // Peringatkan sekolah tanpa sid.
      if (pendingSek.length) console.warn('[ATS] sekolah tanpa sid (dilewati):', pendingSek.map(s => (s.npsn || '?') + ' ' + s.nama));
      // Bila tidak ada sekolah, selesai.
      if (!schools.length) { setSt('tidak ada sekolah di direktori untuk wilayah + jenjang ini.' + (pendingSek.length ? ` (${pendingSek.length} tanpa sid)` : '')); state.sekMode = false; state.listDone = true; render(); return 'done'; }
      // Buat konteks mode sekolah.
      ctx = state.sekCtx = {
        // Simpan daftar sekolah & pending.
        schools, pendingSek, noSidSek: pendingSek.map(s => ({ npsn: s.npsn, nama: s.nama })),
        // Wilayah aktif & per_page.
        wil: activeKode(), pp: state.perPage || CONFIG.PER_PAGE,
        // Counter progres.
        idx: 0, cur: null, sumMeta: 0, sumGot: 0, totalSeen: 0,
        // Counter selesai/gagal/halaman.
        doneCount: 0, failCount: 0, pages: 0,
        // Daftar pendek/gagal, waktu render.
        shortSek: [], failedSek: [], lastRender: 0
      // Tutup objek konteks.
      };
      // Reset baris & cache turunan.
      state.rows = []; state.ids = new Set(); state.rowsRev++; state.sortedBase = null; state.fCache = null; state.view = [];
      // Reset generasi & antrean detail.
      detGen++; detQueue.length = 0; detQueued.clear(); state.detAc = new AbortController(); state.detStop = false;
      // Tandai mode sekolah aktif.
      state.sekMode = true; state.sekTotal = schools.length; state.sekDone = 0; state.sekPages = 0;
      // Reset total/status.
      state.total = 0; state.page = 0; state.totalPages = 0; state.listDone = false; state.detMissing = 0; state.recon = null;
      // Reset halaman tampilan.
      state.vp = 0; state.vpTotal = 0;
      // Render.
      render();
    // Tutup inisialisasi.
    }
    // AbortController baru.
    const ac = new AbortController(); state.ac = ac;
    // Catat runId.
    const myRun = state.runId;
    // Mode Segarkan.
    const skip = state.runSkip;
    // Budget fetch.
    let left = Math.max(1, budget || CONFIG.PAGE_CHUNK);
    // Tandai loading, stop off.
    state.listLoading = true; state.stopList = false; state.detStop = false;
    // Status hasil.
    let status = 'ok';
    // setTotal: total = Σ meta resmi.
    const setTotal = () => { state.total = ctx.sumMeta || ctx.totalSeen; };
    // fetchSekPage: ambil satu halaman untuk satu sekolah.
    const fetchSekPage = async (s, p, wilSek) => {
      // Per_page efektif.
      const ppNow = ctx.pp;
      // Key cache sekolah.
      const lk = `sek:${s.sid}:${wilSek}:${p}:${ppNow}`;
      // Coba cache IndexedDB.
      if (!skip) { const rec = await idbRec('list', lk); if (rec) { noteHit(rec.t); return rec.v; } }
      // Catat miss.
      state.cache.miss++;
      // Tunggu giliran rate limit.
      await listGate.take(ac.signal);
      // Fetch siswa (kode_wilayah + sekolah_id).
      const j = await fetchJSON(`/ats-v2/api/v1/verifikasi/siswa?kode_wilayah=${encodeURIComponent(wilSek)}&sekolah_id=${encodeURIComponent(s.sid)}&page=${p}&per_page=${ppNow}`, 6, ac.signal);
      // Bila server meng-clamp per_page, perbarui ctx.pp + simpan di key efektif agar konsisten.
      // Per_page setelah clamp.
      const ppAfter = state.perPage || CONFIG.PER_PAGE;
      // Perbarui ctx.pp bila berubah.
      if (ppAfter !== ctx.pp) ctx.pp = ppAfter;
      // Key simpan per_page efektif.
      const lkStore = ppAfter === ppNow ? lk : `sek:${s.sid}:${wilSek}:${p}:${ppAfter}`;
      // Tulis ke cache.
      await idbSetCap('list', lkStore, j);
      // Jeda antar permintaan.
      if (CONFIG.LIST_DELAY > 0) await sleep(CONFIG.LIST_DELAY, ac.signal).catch(() => {});
      // Kembalikan respons.
      return j;
    // Penutup fetchSekPage.
    };
    // Mode provinsi: normalisasi kode wilayah ke kab sekolah agar cache sama dengan saat muat per-kab.
    // wilOfSek: kab sekolah saat cakupan provinsi.
    const wilOfSek = (s) => (isProvinceScope() && s.kab) ? s.kab : ctx.wil;
    // progress: tampilkan progres sekolah.
    const progress = () => {
      // Persentase sekolah selesai.
      const pct = state.sekTotal ? Math.round(ctx.doneCount / state.sekTotal * 100) : 0;
      // Tulis status progres.
      setSt(`sekolah ${ctx.doneCount}/${state.sekTotal} (${pct}%) · ${ctx.pages} hal · ${state.rows.length} baris${ctx.failCount ? ' · gagal ' + ctx.failCount : ''} — Stop untuk henti`);
    // Penutup progress.
    };
    // finishSchool: tutup sekolah aktif.
    const finishSchool = () => {
      // Sekolah aktif.
      const cur = ctx.cur;
      // Catat bila kurang dari meta.
      if (cur && cur.metaTot && cur.got < cur.metaTot) ctx.shortSek.push({ npsn: cur.s.npsn || '', nama: cur.s.nama, sid: cur.s.sid, got: cur.got, meta: cur.metaTot, kurang: cur.metaTot - cur.got });
      // Naikkan penghitung selesai.
      if (cur) { ctx.doneCount++; state.sekDone = ctx.doneCount; }
      // Kosongkan sekolah aktif.
      ctx.cur = null;
    // Penutup finishSchool.
    };
    // finalizeRecon: bandingkan meta vs tertarik.
    const finalizeRecon = () => {
      // Hitung selisih.
      const kurang = ctx.sumMeta - ctx.sumGot;
      // Simpan objek rekonsiliasi.
      state.recon = { meta: ctx.sumMeta, dapat: ctx.sumGot, kurang, sekolah: ctx.schools.length, pending: ctx.noSidSek.length, gagal: ctx.failedSek.length, shortSek: ctx.shortSek, failedSek: ctx.failedSek, noSidSek: ctx.noSidSek };
      // Ekspos ke console.
      try { window.__atsRecon = state.recon; } catch {}
      // Bila ada selisih/gagal.
      if (kurang > 0 || ctx.shortSek.length || ctx.failedSek.length || ctx.noSidSek.length) {
        // Log ringkasan.
        console.warn('[ATS] REKONSILIASI: total resmi ' + ctx.sumMeta + ' vs baris tertarik ' + ctx.sumGot + ' (kurang ' + kurang + ')'
          // Lanjutan log.
          + ' | sekolah pendek: ' + ctx.shortSek.length + ' | gagal: ' + ctx.failedSek.length + ' | tanpa sid: ' + ctx.noSidSek.length);
        // Tabel sekolah pendek.
        if (ctx.shortSek.length) console.table(ctx.shortSek);
        // Tabel sekolah gagal.
        if (ctx.failedSek.length) console.table(ctx.failedSek);
        // Tabel tanpa sid.
        if (ctx.noSidSek.length) console.table(ctx.noSidSek);
      // Tutup if peringatan.
      }
    // Penutup finalizeRecon.
    };
    // Try loop chunk.
    try {
      // Progres awal & render.
      progress(); render();
      // Loop selama budget & belum stop.
      while (left > 0 && !state.stopList && myRun === state.runId && !ac.signal.aborted) {
        // Bila tidak ada sekolah aktif.
        if (!ctx.cur) {
          // Semua sekolah diproses, selesai.
          if (ctx.idx >= ctx.schools.length) { state.listDone = true; break; }
          // Ambil sekolah berikutnya.
          const s = ctx.schools[ctx.idx++];
          // Buat state sekolah aktif.
          ctx.cur = { s, p: 1, totalPages: 1, got: 0, metaTot: 0, wil: wilOfSek(s) };
        // Tutup if sekolah aktif.
        }
        // Sekolah aktif.
        const cur = ctx.cur;
        // Variabel respons.
        let j;
        // Try ambil halaman.
        try {
          // Ambil halaman via fetchSekPage.
          j = await fetchSekPage(cur.s, cur.p, cur.wil);
        // Tangkap error.
        } catch (e) {
          // Abort/stop: keluar loop.
          if (isAbort(e) || state.stopList) break;
          // Fetch gagal tetap pakai budget.
          left--; // fetch gagal tetap memakai budget agar chunk tidak melebar
          // Naikkan gagal.
          ctx.failCount++;
          // Catat sekolah gagal.
          ctx.failedSek.push({ npsn: cur.s.npsn || '', nama: cur.s.nama, sid: cur.s.sid, err: String(e && e.message || e) });
          // Tandai sekolah ini selesai (catat bila pendek).
          finishSchool();
          // Lanjut sekolah berikutnya.
          continue;
        // Tutup catch.
        }
        // Run berganti/dibatalkan.
        if (myRun !== state.runId || ac.signal.aborted) break;
        // Kurangi budget, tambah halaman.
        left--; ctx.pages++; state.sekPages = ctx.pages; state.page = ctx.pages;
        // Per_page efektif.
        const pp = ctx.pp;
        // Baris respons.
        const rows = (j && j.data) || [];
        // Bila halaman pertama.
        if (cur.p === 1) {
          // Ambil total meta sekolah.
          cur.metaTot = (j && j.meta && j.meta.total) || rows.length;
          // Hitung total halaman sekolah.
          cur.totalPages = Math.max(1, Math.ceil(cur.metaTot / pp));
          // Tambahkan meta ke total.
          ctx.sumMeta += cur.metaTot; setTotal();
        // Tutup if halaman pertama.
        }
        // Bila ada baris.
        if (rows.length) {
          // Tandai tiap baris dengan info sekolah.
          const tagged = rows.map(r => { r._sek = { sid: cur.s.sid, nama: cur.s.nama, jenjang: cur.s.jenjang }; return r; });
          // Tambahkan baris dengan dedupe.
          const n = appendRows(tagged);
          // Perbarui jumlah & total.
          cur.got += n; ctx.totalSeen += n; ctx.sumGot += n; setTotal();
          // Waktu sekarang.
          const t = Date.now();
          // Throttle render 1,2 detik.
          if (t - ctx.lastRender > 1200) { ctx.lastRender = t; refreshDetMissing(); render(); }
        // Tutup if baris.
        }
        // Cek halaman terakhir/pendek.
        if (!rows.length || cur.p >= cur.totalPages || rows.length < pp) {
          // Tandai sekolah selesai.
          finishSchool();
        // Selain itu lanjut halaman.
        } else {
          // Halaman berikutnya.
          cur.p++;
        // Tutup if halaman.
        }
        // Tiap 3 halaman, progres & render.
        if (ctx.pages % 3 === 0) { progress(); refreshDetMissing(); render(); }
      // Tutup while.
      }
      // Run berganti.
      if (myRun !== state.runId) return 'aborted';
      // Hitung ulang & render.
      refreshDetMissing(); render();
      // Tandai selesai bila semua sekolah diproses.
      state.listDone = !ctx.cur && ctx.idx >= ctx.schools.length;
      // Bila selesai.
      if (state.listDone) {
        // Finalisasi rekonsiliasi.
        finalizeRecon();
        // Susun teks peringatan.
        const warn = (state.recon.kurang > 0 ? ` · KURANG ${state.recon.kurang} dari ${ctx.sumMeta} (cek console: __atsRecon)` : '')
          // Teks sekolah pendek.
          + (ctx.shortSek.length ? ` · ${ctx.shortSek.length} sekolah pendek` : '')
          // Teks sekolah gagal.
          + (ctx.failedSek.length ? ` · gagal ${ctx.failedSek.length}` : '')
          // Teks tanpa sid.
          + (ctx.noSidSek.length ? ` · ${ctx.noSidSek.length} tanpa sid` : '');
        // Status dihentikan.
        if (state.stopList || ac.signal.aborted) setSt(`dihentikan: ${ctx.doneCount}/${state.sekTotal} sekolah · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris${warn}`);
        // Status selesai.
        else setSt(`selesai: ${ctx.doneCount}/${state.sekTotal} sekolah · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris${warn}`);
        // Status done.
        status = 'done';
      // Bila dihentikan.
      } else if (state.stopList || ac.signal.aborted) {
        // Status aborted.
        status = 'aborted';
        // Perbarui progres.
        progress();
        // Pesan dihentikan.
        setSt(`dihentikan: ${ctx.doneCount}/${state.sekTotal} sekolah · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris — klik +20 pg untuk lanjut`);
      // Chunk selesai normal.
      } else {
        // Perbarui progres.
        progress();
        // Pesan chunk selesai.
        setSt(`chunk selesai: ${ctx.doneCount}/${state.sekTotal} sekolah · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris — klik +20 pg`);
      // Tutup cabang status.
      }
    // Tangkap error chunk.
    } catch (e) {
      // Abort: aborted.
      if (isAbort(e) || state.stopList) { status = 'aborted'; setSt(`dihentikan: ${ctx.doneCount}/${state.sekTotal} sekolah · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris — klik +20 pg untuk lanjut`); }
      // Error lain.
      else { status = 'error'; setSt('error: ' + e.message); }
    // Finally.
    } finally {
      // Matikan loading.
      if (myRun === state.runId) state.listLoading = false;
    // Tutup finally.
    }
    // Kembalikan status.
    return status;
  // Penutup loadSekChunk.
  }
  // loadSekAllChunks: loop chunk sekolah.
  async function loadSekAllChunks() {
    // Catat runId.
    const myRun = state.runId;
    // Loop.
    for (;;) {
      // Berhenti bila stop/habis/run berganti.
      if (state.stopList || state.listDone || state.runId !== myRun) break;
      // Muat satu chunk.
      const st = await loadSekChunk(CONFIG.PAGE_CHUNK);
      // Berhenti bila bukan ok.
      if (st !== 'ok') break;
      // Cek kondisi berhenti.
      if (state.stopList || state.listDone || state.runId !== myRun) break;
      // Jeda antar chunk.
      await sleep(60).catch(() => {});
    // Tutup loop.
    }
  // Penutup loadSekAllChunks.
  }
  // --- Mode cakupan provinsi penuh: pecah per kabupaten agar cache per-kab dipakai ulang ---
  // Kunci cache identik dengan mode kab biasa (`${kab.kode}:${p}:${per_page}`).
  // loadKabChunk: provinsi penuh dipecah per kab.
  async function loadKabChunk(budget) {
    // Tolak bila list sedang dimuat.
    if (state.listLoading) { setSt('daftar sedang dimuat, tunggu / Stop dulu...'); return 'busy'; }
    // Konteks mode kab.
    let ctx = state.kabCtx;
    // Inisialisasi bila belum ada.
    if (!ctx) {
      // Buat konteks mode kab.
      ctx = state.kabCtx = {
        // Daftar 22 kab/kota.
        kabs: KABUPATEN.map(k => ({ kode: k.kode_wilayah, nama: k.nama })),
        // Counter progres.
        idx: 0, cur: null, sumMeta: 0, sumGot: 0, totalSeen: 0, sumPages: 0,
        // Counter selesai/gagal/halaman.
        doneCount: 0, failCount: 0, pages: 0,
        // Daftar pendek/gagal, waktu render.
        shortKab: [], failedKab: [], lastRender: 0
      // Tutup objek konteks.
      };
      // Reset baris & cache turunan.
      state.rows = []; state.ids = new Set(); state.rowsRev++; state.sortedBase = null; state.fCache = null; state.view = [];
      // Reset generasi & antrean detail.
      detGen++; detQueue.length = 0; detQueued.clear(); state.detAc = new AbortController(); state.detStop = false;
      // Tandai mode kab aktif.
      state.kabMode = true; state.kabTotal = ctx.kabs.length; state.kabDone = 0; state.kabPages = 0;
      // Reset total/status.
      state.total = 0; state.page = 0; state.totalPages = 0; state.listDone = false; state.detMissing = 0; state.recon = null;
      // Reset halaman tampilan.
      state.vp = 0; state.vpTotal = 0;
      // Render.
      render();
    // Tutup inisialisasi.
    }
    // AbortController baru.
    const ac = new AbortController(); state.ac = ac;
    // Catat runId.
    const myRun = state.runId;
    // Mode Segarkan.
    const skip = state.runSkip;
    // Budget fetch.
    let left = Math.max(1, budget || CONFIG.PAGE_CHUNK);
    // Tandai loading, stop off.
    state.listLoading = true; state.stopList = false; state.detStop = false;
    // Status hasil.
    let status = 'ok';
    // setTotal.
    const setTotal = () => { state.total = ctx.sumMeta || ctx.totalSeen; };
    // fetchKabPage: ambil satu halaman untuk satu kab.
    const fetchKabPage = async (kab, p) => {
      // Per_page efektif.
      const ppNow = state.perPage || CONFIG.PER_PAGE;
      // Key cache kab:hal:per_page.
      const lk = `${kab.kode}:${p}:${ppNow}`;
      // Coba cache IndexedDB.
      if (!skip) { const rec = await idbRec('list', lk); if (rec) { noteHit(rec.t); return rec.v; } }
      // Catat miss.
      state.cache.miss++;
      // Tunggu rate limit.
      await listGate.take(ac.signal);
      // Fetch siswa untuk kode_wilayah kab.
      const j = await fetchJSON(`/ats-v2/api/v1/verifikasi/siswa?kode_wilayah=${encodeURIComponent(kab.kode)}&page=${p}&per_page=${ppNow}`, 6, ac.signal);
      // Per_page setelah clamp.
      const ppAfter = state.perPage || CONFIG.PER_PAGE;
      // Key simpan efektif.
      const lkStore = ppAfter === ppNow ? lk : `${kab.kode}:${p}:${ppAfter}`;
      // Tulis ke cache.
      await idbSetCap('list', lkStore, j);
      // Jeda.
      if (CONFIG.LIST_DELAY > 0) await sleep(CONFIG.LIST_DELAY, ac.signal).catch(() => {});
      // Kembalikan respons.
      return j;
    // Penutup fetchKabPage.
    };
    // progress: tampilkan progres kab.
    const progress = () => {
      // Persentase kab selesai.
      const pct = state.kabTotal ? Math.round(ctx.doneCount / state.kabTotal * 100) : 0;
      // Tulis status progres.
      setSt(`kab ${ctx.doneCount}/${state.kabTotal} (${pct}%) · ${ctx.pages} hal · ${state.rows.length} baris${ctx.failCount ? ' · gagal ' + ctx.failCount : ''} — Stop untuk henti`);
    // Penutup progress.
    };
    // finishKab: tutup kab aktif.
    const finishKab = () => {
      // Kab aktif.
      const cur = ctx.cur;
      // Catat bila kurang dari meta.
      if (cur && cur.metaTot && cur.rawGot < cur.metaTot) ctx.shortKab.push({ kode: cur.k.kode, nama: cur.k.nama, got: cur.rawGot, meta: cur.metaTot, kurang: cur.metaTot - cur.rawGot });
      // Naikkan penghitung selesai.
      if (cur) { ctx.doneCount++; state.kabDone = ctx.doneCount; }
      // Kosongkan kab aktif.
      ctx.cur = null;
    // Penutup finishKab.
    };
    // finalizeRecon: bandingkan meta vs tertarik.
    const finalizeRecon = () => {
      // Hitung selisih.
      const kurang = ctx.sumMeta - ctx.sumGot;
      // Simpan objek rekonsiliasi (kab: true).
      state.recon = { meta: ctx.sumMeta, dapat: ctx.sumGot, kurang, sekolah: 0, pending: 0, gagal: ctx.failedKab.length, shortSek: ctx.shortKab, failedSek: ctx.failedKab, noSidSek: [], kab: true };
      // Ekspos ke console.
      try { window.__atsRecon = state.recon; } catch {}
      // Bila ada selisih/gagal.
      if (kurang > 0 || ctx.shortKab.length || ctx.failedKab.length) {
        // Log ringkasan.
        console.warn('[ATS] REKONSILIASI (kab): total resmi ' + ctx.sumMeta + ' vs baris tertarik ' + ctx.sumGot + ' (kurang ' + kurang + ')'
          // Lanjutan log.
          + ' | kab pendek: ' + ctx.shortKab.length + ' | gagal: ' + ctx.failedKab.length);
        // Tabel kab pendek.
        if (ctx.shortKab.length) console.table(ctx.shortKab);
        // Tabel kab gagal.
        if (ctx.failedKab.length) console.table(ctx.failedKab);
      // Tutup if peringatan.
      }
    // Penutup finalizeRecon.
    };
    // Try loop chunk.
    try {
      // Progres awal & render.
      progress(); render();
      // Loop selama budget & belum stop.
      while (left > 0 && !state.stopList && myRun === state.runId && !ac.signal.aborted) {
        // Bila tidak ada kab aktif.
        if (!ctx.cur) {
          // Semua kab diproses, selesai.
          if (ctx.idx >= ctx.kabs.length) { state.listDone = true; break; }
          // Ambil kab berikutnya.
          const k = ctx.kabs[ctx.idx++];
          // Buat state kab aktif.
          ctx.cur = { k, p: 1, totalPages: 1, rawGot: 0, metaTot: 0 };
        // Tutup if kab aktif.
        }
        // Kab aktif.
        const cur = ctx.cur;
        // Variabel respons.
        let j;
        // Try ambil halaman.
        try {
          // Ambil halaman via fetchKabPage.
          j = await fetchKabPage(cur.k, cur.p);
        // Tangkap error.
        } catch (e) {
          // Abort/stop: keluar loop.
          if (isAbort(e) || state.stopList) break;
          // Fetch gagal tetap pakai budget.
          left--;
          // Naikkan gagal.
          ctx.failCount++;
          // Catat kab gagal.
          ctx.failedKab.push({ kode: cur.k.kode, nama: cur.k.nama, err: String(e && e.message || e) });
          // Tandai kab ini selesai (catat bila pendek).
          finishKab();
          // Lanjut kab berikutnya.
          continue;
        // Tutup catch.
        }
        // Run berganti/dibatalkan.
        if (myRun !== state.runId || ac.signal.aborted) break;
        // Kurangi budget, tambah halaman.
        left--; ctx.pages++; state.kabPages = ctx.pages; state.page = ctx.pages;
        // Per_page efektif.
        const pp = state.perPage || CONFIG.PER_PAGE;
        // Baris respons.
        const rows = (j && j.data) || [];
        // Bila halaman pertama.
        if (cur.p === 1) {
          // Ambil total meta kab.
          cur.metaTot = (j && j.meta && j.meta.total) || rows.length;
          // Hitung total halaman kab.
          cur.totalPages = Math.max(1, Math.ceil(cur.metaTot / pp));
          // Tambahkan meta/halaman ke total.
          ctx.sumMeta += cur.metaTot; ctx.sumPages += cur.totalPages; state.totalPages = ctx.sumPages; setTotal();
        // Tutup if halaman pertama.
        }
        // Bila ada baris.
        if (rows.length) {
          // Tambahkan baris dengan dedupe.
          appendRows(rows);
          // Perbarui jumlah mentah & total.
          cur.rawGot += rows.length; ctx.totalSeen += rows.length; ctx.sumGot += rows.length; setTotal();
          // Waktu sekarang.
          const t = Date.now();
          // Throttle render 1,2 detik.
          if (t - ctx.lastRender > 1200) { ctx.lastRender = t; refreshDetMissing(); render(); }
        // Tutup if baris.
        }
        // Cek halaman terakhir/pendek.
        if (!rows.length || cur.p >= cur.totalPages || rows.length < pp) {
          // Tandai kab selesai.
          finishKab();
        // Selain itu lanjut halaman.
        } else {
          // Halaman berikutnya.
          cur.p++;
        // Tutup if halaman.
        }
        // Tiap 3 halaman, progres & render.
        if (ctx.pages % 3 === 0) { progress(); refreshDetMissing(); render(); }
      // Tutup while.
      }
      // Run berganti.
      if (myRun !== state.runId) return 'aborted';
      // Hitung ulang & render.
      refreshDetMissing(); render();
      // Tandai selesai bila semua kab diproses.
      state.listDone = !ctx.cur && ctx.idx >= ctx.kabs.length;
      // Bila selesai.
      if (state.listDone) {
        // Finalisasi rekonsiliasi.
        finalizeRecon();
        // Susun teks peringatan.
        const warn = (state.recon.kurang > 0 ? ` · KURANG ${state.recon.kurang} dari ${ctx.sumMeta} (cek console: __atsRecon)` : '')
          // Teks kab pendek.
          + (ctx.shortKab.length ? ` · ${ctx.shortKab.length} kab pendek` : '')
          // Teks kab gagal.
          + (ctx.failedKab.length ? ` · gagal ${ctx.failedKab.length}` : '');
        // Status dihentikan.
        if (state.stopList || ac.signal.aborted) setSt(`dihentikan: ${ctx.doneCount}/${state.kabTotal} kab · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris${warn}`);
        // Status selesai.
        else setSt(`selesai: ${ctx.doneCount}/${state.kabTotal} kab · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris${warn}`);
        // Status done.
        status = 'done';
      // Bila dihentikan.
      } else if (state.stopList || ac.signal.aborted) {
        // Status aborted.
        status = 'aborted';
        // Perbarui progres.
        progress();
        // Pesan dihentikan.
        setSt(`dihentikan: ${ctx.doneCount}/${state.kabTotal} kab · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris — klik +20 pg untuk lanjut`);
      // Chunk selesai normal.
      } else {
        // Perbarui progres.
        progress();
        // Pesan chunk selesai.
        setSt(`chunk selesai: ${ctx.doneCount}/${state.kabTotal} kab · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris — klik +20 pg`);
      // Tutup cabang status.
      }
    // Tangkap error chunk.
    } catch (e) {
      // Abort: aborted.
      if (isAbort(e) || state.stopList) { status = 'aborted'; setSt(`dihentikan: ${ctx.doneCount}/${state.kabTotal} kab · ${ctx.pages} hal · ${state.rows.length}/${state.total || '?'} baris — klik +20 pg untuk lanjut`); }
      // Error lain.
      else { status = 'error'; setSt('error: ' + e.message); }
    // Finally.
    } finally {
      // Matikan loading.
      if (myRun === state.runId) state.listLoading = false;
    // Tutup finally.
    }
    // Kembalikan status.
    return status;
  // Penutup loadKabChunk.
  }
  // loadKabAllChunks: loop chunk kab.
  async function loadKabAllChunks() {
    // Catat runId.
    const myRun = state.runId;
    // Loop.
    for (;;) {
      // Berhenti bila stop/habis/run berganti.
      if (state.stopList || state.listDone || state.runId !== myRun) break;
      // Muat satu chunk.
      const st = await loadKabChunk(CONFIG.PAGE_CHUNK);
      // Berhenti bila bukan ok.
      if (st !== 'ok') break;
      // Cek kondisi berhenti.
      if (state.stopList || state.listDone || state.runId !== myRun) break;
      // Jeda antar chunk.
      await sleep(60).catch(() => {});
    // Tutup loop.
    }
  // Penutup loadKabAllChunks.
  }
  // showDetail: tampilkan modal detail satu siswa.
  async function showDetail(atsId) {
    // Normalisasi id.
    const key = normId(atsId);
    // Tampilkan status.
    setSt('detail ' + key.slice(0, 8) + '...');
    // Try ambil detail.
    try {
      // Variabel respons.
      let j = null;
      // Coba cache IndexedDB.
      const hit = state.runSkip ? null : await idbRec('detail', key);
      // Bila cache valid, pakai.
      if (hit && hit.v && hit.v.data) { j = hit.v; noteHit(hit.t); }
      // Bila tidak ada cache.
      else {
        // Tunggu rate limit detail.
        await detGate.take();
        // Fetch detail-anak.
        j = await fetchJSON(`/ats-v2/api/v1/verifikasi/detail-anak/${encodeURIComponent(key)}`);
        // Tulis ke cache.
        await idbSetCap('detail', key, j);
      // Tutup cabang.
      }
      // Ambil bagian-bagian respons.
      const d = j.data || {}, id = d.identitas || {}, w = d.wilayah || {}, p = d.pendidikan || {}, rg = d.registrasi || {};
      // Cari baris terkait.
      const row = state.rows.find(x => normId(x.ats_id) === key);
      // Perbarui detail baris & render.
      if (row) { row._det = flatOf(j); row._hay = null; refreshDetMissing(); scheduleDetailRender(); }
      // Buat elemen modal.
      const m = document.createElement('div'); m.className = 'modal';
      m.innerHTML = `<div class="card"><b>${esc(id.nama || key)}</b> (${esc(id.jenis_kelamin)}, ${id.usia ?? ''} th)<br>
        NIK: ${esc(id.nik)} | NISN: ${esc(id.nisn)}<br>Lahir: ${esc(id.tempat_lahir)}, ${esc(id.tanggal_lahir)}<br>
        Sekolah: ${esc((p.sekolah_terakhir || {}).nama)} (${esc((p.sekolah_terakhir || {}).npsn)}) | Kat: ${esc(p.kategori)} | Verif: ${esc(rg.status_verifikasi)}<br>
        <br><b>Keluarga dan domisili</b><br>
        Nama ibu kandung: ${esc(id.nama_ibu) || '-'}<br>Nama ayah: ${esc(id.nama_ayah) || '-'}<br>
        Alamat: ${esc(id.alamat_jalan) || '-'} RT${id.rt ?? '-'}/RW${id.rw ?? '-'}<br>
        Desa/kelurahan: ${esc(w.desa) || '-'}<br>Kecamatan: ${esc(w.kecamatan) || '-'}<br>
        Kabupaten/kota: ${esc(w.kabupaten) || '-'}<br>Provinsi: ${esc(w.provinsi) || '-'}<br>
        Masalah: ${esc((d.permasalahan || []).map(x => x.jenis_permasalahan).join(' | ')) || '-'}<br><br>
        <button id="__mclose">Tutup</button></div>`;
      // Tombol Tutup menutup modal.
      m.querySelector('#__mclose').onclick = () => m.remove();
      // Klik overlay menutup modal.
      m.onclick = e => { if (e.target === m) m.remove(); };
      // Pasang modal & status siap.
      root.appendChild(m); setSt('siap');
    // Tangkap error detail.
    } catch (e) { setSt('detail gagal: ' + e.message); }
  // Penutup showDetail.
  }
  // fillSel: isi select wilayah.
  const fillSel = (sel, items, firstLabel) => {
    // Bangun opsi HTML.
    sel.innerHTML = `<option value="">${firstLabel}</option>` + items.map(x => `<option value="${x.kode_wilayah}">${x.nama}</option>`).join('');
    // Nonaktifkan bila kosong.
    sel.disabled = !items.length;
  // Penutup fillSel.
  };
  // resetData: reset seluruh state data/filter/mode lalu render.
  const resetData = () => { state.stopList = true; state.detStop = true; state.runId++; abortRun(); detGen++; detQueue.length = 0; detQueued.clear(); state.rows = []; state.ids = new Set(); state.page = 0; state.total = 0; state.totalPages = 0; state.listDone = false; state.vp = 0; state.vpTotal = 0; state.cache.hit = 0; state.cache.miss = 0; state.cache.oldest = 0; state.detLoading = false; state.listLoading = false; state.detMissing = 0; state.sekMode = false; state.sekDone = 0; state.sekTotal = 0; state.sekPages = 0; state.sekCtx = null; state.kabMode = false; state.kabDone = 0; state.kabTotal = 0; state.kabPages = 0; state.kabCtx = null; state.recon = null; state.rowsRev++; state.sortedBase = null; state.fCache = null; state.view = []; render(); };
  // Tambahkan kabupaten sebagai opsi select.
  for (const k of KABUPATEN) { const o = document.createElement('option'); o.value = k.kode_wilayah; o.textContent = k.nama; $('#__kab').appendChild(o); }
  // Handler ganti kab.
  $('#__kab').onchange = async e => {
    // Ambil kab terpilih.
    const kab = e.target.value || '240000';
    // Kosongkan select kec/desa & reset data.
    fillSel($('#__kec'), [], 'semua kecamatan'); fillSel($('#__desa'), [], 'semua desa'); resetData();
    // Provinsi: minta klik Muat.
    if (kab === '240000') { setSt('provinsi dipilih. Klik Muat.'); return; }
    // Status memuat kecamatan.
    setSt('memuat kecamatan ' + kab + '...');
    // Muat kecamatan lalu mulai muat bila jenjang aktif.
    try { fillSel($('#__kec'), await loadWilayah(kab), 'semua kecamatan'); setSt('kecamatan dimuat. Pilih lalu Muat.'); if (jjActive()) startLoad('chunk', false); }
    // Tangkap error kecamatan.
    catch (err) { setSt('kecamatan gagal: ' + err.message); }
  // Penutup handler kab.
  };
  // Handler ganti kecamatan.
  $('#__kec').onchange = async e => {
    // Ambil kecamatan.
    const kec = e.target.value || '';
    // Kosongkan desa & reset data.
    fillSel($('#__desa'), [], 'semua desa'); resetData();
    // Tanpa kecamatan: minta klik Muat.
    if (!kec) { setSt('siap. Klik Muat.'); return; }
    // Status memuat desa.
    setSt('memuat desa ' + kec + '...');
    // Muat desa lalu mulai muat bila jenjang aktif.
    try { fillSel($('#__desa'), await loadWilayah(kec), 'semua desa'); setSt('desa dimuat. Pilih lalu Muat.'); if (jjActive()) startLoad('chunk', false); }
    // Tangkap error desa.
    catch (err) { setSt('desa gagal: ' + err.message); }
  // Penutup handler kecamatan.
  };
  // Handler ganti desa.
  $('#__desa').onchange = () => { resetData(); if (jjActive()) startLoad('chunk', false); };
  // onJj: baca checkbox jenjang lalu reset & muat.
  const onJj = () => {
    // Baca status checkbox.
    state.jj.sma = $('#__jsma').checked; state.jj.smk = $('#__jsmk').checked; state.jj.slb = $('#__jslb').checked;
    // Perbarui key filter jenjang.
    state.jjKey = `${state.jj.sma ? 1 : 0}${state.jj.smk ? 1 : 0}${state.jj.slb ? 1 : 0}`;
    // Reset data.
    resetData();
    // Mulai muat bila jenjang aktif.
    if (jjActive()) startLoad('chunk', false);
    // Pesan bila jenjang mati.
    else setSt('filter jenjang mati. Klik Muat untuk daftar penuh.');
  // Penutup onJj.
  };
  // Pasang handler ke checkbox.
  $('#__jsma').onchange = onJj; $('#__jsmk').onchange = onJj; $('#__jslb').onchange = onJj;
  // Tombol Detail++.
  $('#__det').onclick = () => ensureDetails(true);
  // Timer debounce pencarian.
  let qTimer = 0;
  // Input cari: debounce 300 ms.
  $('#__q').oninput = e => { clearTimeout(qTimer); const v = e.target.value; qTimer = setTimeout(() => { state.q = v; render(); }, 300); };
  // Filter kategori.
  $('#__kat').onchange = e => { state.kat = e.target.value; render(); };
  // Filter status.
  $('#__stat').onchange = e => { state.stat = e.target.value; render(); };
  // Sort berubah.
  $('#__sort').onchange = e => { state.sort = e.target.value; render(); };
  // Dispatch cakupan: jenjang -> sekolah, provinsi penuh -> pecah per kab, lainnya -> satu wilayah.
  // loadChunkForScope: pilih loader chunk sesuai cakupan.
  const loadChunkForScope = () => (jjActive() ? loadSekChunk(CONFIG.PAGE_CHUNK) : (isProvinceScope() ? loadKabChunk(CONFIG.PAGE_CHUNK) : loadListChunk(CONFIG.PAGE_CHUNK)));
  // loadAllForScope: pilih loader semua chunk.
  const loadAllForScope = () => (jjActive() ? loadSekAllChunks() : (isProvinceScope() ? loadKabAllChunks() : loadAllListChunks()));
  // startLoad: dispatch Muat/+20/Muat semua/Segarkan.
  const startLoad = (mode, skipCache) => {
    // Apakah mode lanjut.
    const more = mode === 'more';
    // Bila mode lanjut.
    if (more) {
      // Lanjutkan chunk berikutnya TANPA reset baris/detail.
      // Tolak bila list sedang dimuat.
      if (state.listLoading) { setSt('daftar sedang dimuat, tunggu / Stop dulu...'); return; }
      // Tolak bila sudah habis.
      if (state.listDone) { setSt('semua halaman sudah dimuat.'); return; }
      // Izinkan stop dimatikan.
      state.stopList = false; state.detStop = false;
      // Muat chunk berikutnya.
      loadChunkForScope();
      // Selesai untuk mode lanjut.
      return;
    // Tutup if mode lanjut.
    }
    // Reset state untuk run baru.
    beginListRun(!!skipCache);
    // Bila mode semua, muat semua chunk.
    if (mode === 'all') loadAllForScope();
    // Selain itu satu chunk.
    else loadChunkForScope();
  // Penutup startLoad.
  };
  // Tombol Muat: satu chunk.
  $('#__load').onclick = () => startLoad('chunk', false);
  // Tombol +20 pg.
  $('#__more').onclick = () => startLoad('more', false);
  // Tombol Muat semua.
  $('#__all').onclick = () => startLoad('all', false);
  // Tombol Stop: henti list saja.
  $('#__stop').onclick = () => { state.stopList = true; abortList(); setSt('dihentikan — detail tetap jalan; klik +20 pg untuk lanjut'); };
  // Navigasi halaman tampilan (Prev/Next). Next di ujung data memuat chunk 20 halaman berikutnya;
  // detail yang sudah ada di cache IndexedDB dipakai ulang (drainDetailQueue cek idbGetMany dulu).
  // goViewPage: navigasi halaman tampilan.
  const goViewPage = async (delta) => {
    // Halaman tujuan.
    const target = state.vp + delta;
    // Tidak bisa mundur dari halaman pertama.
    if (target < 0) return;
    // Bila maju melewati halaman terakhir.
    if (delta > 0 && target >= state.vpTotal && !state.listDone) {
      // Tolak bila list sedang dimuat.
      if (state.listLoading) { setSt('daftar sedang dimuat, tunggu / Stop dulu...'); return; }
      // Izinkan stop dimatikan.
      state.stopList = false;
      // Muat chunk berikutnya.
      await loadChunkForScope();
      // Hitung ulang baris.
      state.view = filtered();
      // Hitung ulang total halaman.
      state.vpTotal = Math.max(0, Math.ceil(state.view.length / state.vpSize));
    // Tutup if muat chunk.
    }
    // Set halaman target (clamp).
    state.vp = state.vpTotal ? Math.max(0, Math.min(state.vpTotal - 1, target)) : 0;
    // Reset scroll.
    $('#__wrap').scrollTop = 0;
    // Render.
    render();
  // Penutup goViewPage.
  };
  // Tombol Prev.
  $('#__prev').onclick = () => goViewPage(-1);
  // Tombol Next.
  $('#__next').onclick = () => goViewPage(1);
  // Handler ubah baris per halaman tampilan.
  $('#__vpsize').onchange = e => {
    // Ukuran baru (minimal 1).
    state.vpSize = Math.max(1, parseInt(e.target.value, 10) || CONFIG.VIEW_PAGE);
    // Kembali ke halaman pertama.
    state.vp = 0;
    // Hitung ulang total halaman.
    state.vpTotal = Math.max(0, Math.ceil(state.view.length / state.vpSize));
    // Reset scroll.
    $('#__wrap').scrollTop = 0;
    // Render.
    render();
  // Penutup handler.
  };
  // Tombol Segarkan: run baru tanpa cache.
  $('#__refresh').onclick = () => { setSt('segarkan: muat ulang tanpa cache...'); startLoad('chunk', true); };
  // Tombol Hapus cache.
  $('#__clear').onclick = async () => { setSt('menghapus cache...'); await idbClearAll(); state.cache.hit = 0; state.cache.miss = 0; state.cache.oldest = 0; setSt('cache dihapus. Klik Muat.'); render(); };
  // Tombol Tutup: hentikan semua & hapus overlay.
  $('#__close').onclick = () => { state.stopList = true; state.detStop = true; state.runId++; abortRun(); detGen++; detQueue.length = 0; detQueued.clear(); document.querySelectorAll('style[data-atsdash]').forEach(s => s.remove()); root.remove(); };
  // Tombol CSV: ekspor hasil filter.
  $('#__csv').onclick = () => {
    // Siapkan baris CSV (buang field internal).
    const r = filtered().map(x => { const d = detOf(x); const o = { ...x }; delete o._det; delete o._sek; delete o._hay; delete o._detDone; delete o._detFail; delete o._lazyDone; delete o._lazyFail; if (x._sek) { o.d_bentuk = (x._sek.jenjang || '').toLowerCase(); o.d_jenjang = (x._sek.jenjang || '').toLowerCase(); o.d_sekolah = x._sek.nama || ''; } if (d.bentuk || d.nama || d.ibu || d.alamat) { o.d_bentuk = d.bentuk || o.d_bentuk || ''; o.d_jenjang = d.jenjang || o.d_jenjang || ''; o.d_sekolah = d.nama || o.d_sekolah || ''; o.d_tingkat = d.tingkat || ''; o.d_ibu = d.ibu || ''; o.d_ayah = d.ayah || ''; o.d_alamat = d.alamat || ''; o.d_rt = d.rt ?? ''; o.d_rw = d.rw ?? ''; o.d_lintang = d.lintang ?? ''; o.d_bujur = d.bujur ?? ''; o.d_desa = d.d_desa || ''; o.d_kec = d.d_kec || ''; o.d_kab = d.d_kab || ''; o.d_prov = d.d_prov || ''; } return o; });
    // Tidak ada baris, batal.
    if (!r.length) return;
    // Ambil nama kolom.
    const cols = Object.keys(r[0]);
    // Bangun CSV (BOM + header + baris).
    const out = '﻿' + [cols.join(',')].concat(r.map(x => cols.map(c => csvCell(x[c])).join(','))).join('\n');
    // Buat link unduhan.
    const a = document.createElement('a');
    // Buat URL blob CSV.
    const url = URL.createObjectURL(new Blob([out], { type: 'text/csv;charset=utf-8' }));
    // Set href.
    a.href = url;
    // Set nama file, klik, lepas URL.
    a.download = `ats-dashboard-${activeKode()}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  // Penutup handler CSV.
  };
  // Helper: isi sid sekolah yang masih pending (npsn -> sid GUID), lalu Muat ulang.
  // Try ekspos helper sid.
  try {
    // __atsAddSid: set sid sekolah pending.
    window.__atsAddSid = (npsn, sid) => {
      // Validasi sid GUID.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(sid || ''))) { console.error('[ATS] sid bukan GUID valid:', sid); return; }
      // Simpan sid ke map pending.
      window.__atsPendingSid[String(npsn)] = String(sid);
      // Log konfirmasi.
      console.log('[ATS] sid diset:', npsn, '->', sid, '· klik Muat untuk memakai');
    // Penutup __atsAddSid.
    };
    // __atsPending: daftar sekolah pending.
    window.__atsPending = () => SEK_PENDING.map(p => ({ npsn: p.npsn, nama: p.nama, jenjang: p.jenjang, sid: pendingResolved(p) }));
  // Tutup try helper.
  } catch {}
  // Migrasi versi cache: jika versi berubah, bersihkan cache lama sekali (hindari skema basi).
  // IIFE async: migrasi versi cache & sweep.
  (async () => {
    // Try init.
    try {
      // Key penanda versi.
      const k = 'atsv2:ver';
      // Bila versi berubah.
      if (localStorage.getItem(k) !== CONFIG.CACHE_VER) {
        // Kosongkan cache lama.
        await idbClearAll();
        // Hapus key atsv2:* kecuali penanda versi.
        for (let i = localStorage.length - 1; i >= 0; i--) {
          // Hapus key (error diabaikan).
          try { const kk = localStorage.key(i); if (kk && kk.indexOf('atsv2:') === 0 && kk !== k) localStorage.removeItem(kk); } catch {}
        // Tutup loop hapus key.
        }
        // Simpan penanda versi baru.
        try { localStorage.setItem(k, CONFIG.CACHE_VER); } catch {}
      // Tutup if versi.
      }
      // Bersihkan sisa index lama (localStorage) dari versi sebelum index dihapus.
      // Try hapus index lama.
      try {
        // Loop key localStorage.
        for (let i = localStorage.length - 1; i >= 0; i--) {
          // Ambil nama key.
          const kk = localStorage.key(i);
          // Hapus key listidx/detidx.
          if (kk && /(^|:)(listidx|detidx)$/.test(kk)) localStorage.removeItem(kk);
        // Tutup loop.
        }
      // Tutup try index lama.
      } catch {}
      // Jalankan sweep record kedaluwarsa.
      await idbSweep();
    // Tutup try init.
    } catch {}
  // Penutup IIFE init.
  })();
  // Peringatan bila bukan halaman progres.
  if (!location.pathname.includes('/hasil-verifikasi/progres')) setSt('peringatan: tempel script ini di halaman /hasil-verifikasi/progres. Siap. Klik Muat (semua data).');
  // Status siap & petunjuk.
  else setSt('siap. Klik Muat (20 halaman pertama) atau centang SMA/SMK/SLB untuk filter server-side per sekolah.');
// Penutup IIFE utama.
})();
