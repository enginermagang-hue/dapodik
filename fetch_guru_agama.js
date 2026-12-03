/* =========================================================================
   fetch_guru_agama.js — daftar Guru Agama per sekolah (SMA/SMK/SLB NTT)
   Output LANGSUNG ke Excel (.xlsx), tanpa file JSON.

   Pakai: buka https://datadik.kemendikdasmen.go.id/manage
          (login Operator Dinas) -> F12 -> Console -> tempel file ini.

   Alur:
     POST /ma74/rekapsp             -> daftar semua sekolah + UUID (sid)
     GET  /ma74/sekolahptk/{sid}/1  -> seluruh PTK status "Terdaftar"
     filter jabatan_ptk diawali "Guru Agama" (semua agama)

   Hasil (folder Downloads):
     Guru Agama NTT.xlsx  -> sheet: Detail, Rekap, Tanpa Guru Agama, Gagal

   Perintah console:
     __ga.stats()    progres ringkas
     __ga.stop()     berhenti rapi (checkpoint disimpan)
     __ga.resume()   lanjut dari checkpoint
     __ga.reset()    hapus checkpoint
     __ga.export()   unduh ulang Excel dari data yang sudah ada
     __ga.retry()    ulangi sekolah yang gagal

   WAF SafeLine: 468 = diblokir. Script sekuensial, jeda adaptif,
   cooldown 60 detik otomatis. Jangan jalankan paralel.
   ========================================================================= */
(() => {
  'use strict';

  const CFG = {
    DELAY: 350, MIN_DELAY: 250, MAX_DELAY: 900,
    RETRY: 3, COOLDOWN: 60000, MAX_BLOCK: 25,
    KEY: 'ga_ntt_v1',
    AGAMA: /^Guru Agama/i,
    FILE: 'Guru Agama NTT.xlsx',
  };

  const $ = (t, s = '') => { const e = document.createElement(t); if (s) e.textContent = s; return e; };
  const wait = ms => new Promise(r => setTimeout(r, ms));

  /* ======================= XLSX mini writer ======================= */
  const CRC_T = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  const crc32 = u8 => {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  };
  const zipStore = files => {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const lh = new Uint8Array(30 + name.length);
      const dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, 0, true); dv.setUint16(12, 0, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true);
      lh.set(name, 30);
      parts.push(lh, data);

      const ch = new Uint8Array(46 + name.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true); cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, off, true);
      ch.set(name, 46);
      central.push(ch);

      off += lh.length + data.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true);

    const all = [...parts, ...central, eocd];
    const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let p = 0;
    for (const a of all) { out.set(a, p); p += a.length; }
    return out;
  };

  const xesc = s => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

  const colName = n => {
    let s = '';
    for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };

  const sheetXml = (rows, widths) => {
    const cols = widths.map((w, i) =>
      `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const body = rows.map((row, ri) => {
      const cells = row.map((v, ci) => {
        const ref = colName(ci) + (ri + 1);
        const style = ri === 0 ? ' s="1"' : '';
        if (v === null || v === undefined || v === '') return `<c r="${ref}"${style}/>`;
        if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
        return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
      }).join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `<dimension ref="A1:${colName(Math.max(0, (widths.length || 1) - 1))}${Math.max(1, rows.length)}"/>` +
      '<sheetViews><sheetView workbookViewId="0">' +
      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '</sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/>' +
      (cols ? `<cols>${cols}</cols>` : '') +
      `<sheetData>${body}</sheetData>` +
      '<autoFilter ref="A1:' + colName(Math.max(0, (widths.length || 1) - 1)) + rows.length + '"/>' +
      '</worksheet>';
  };

  const buildXlsx = sheets => {
    const files = [];
    const rels = [];
    const overrides = [];
    sheets.forEach((sh, i) => {
      const n = i + 1;
      files.push({ name: `xl/worksheets/sheet${n}.xml`, data: sheetXml(sh.rows, sh.widths) });
      rels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`);
      overrides.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    });
    const styleId = sheets.length + 1;
    rels.push(`<Relationship Id="rId${styleId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);

    files.unshift(
      {
        name: '[Content_Types].xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          overrides.join('') +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          '</Types>',
      },
      {
        name: '_rels/.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      },
      {
        name: 'xl/workbook.xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets>' + sheets.map((sh, i) =>
            `<sheet name="${xesc(sh.name).slice(0, 31)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
          '</sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          rels.join('') + '</Relationships>',
      },
      {
        name: 'xl/styles.xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<fonts count="2">' +
          '<font><sz val="11"/><name val="Calibri"/></font>' +
          '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
          '</fonts>' +
          '<fills count="3">' +
          '<fill><patternFill patternType="none"/></fill>' +
          '<fill><patternFill patternType="gray125"/></fill>' +
          '<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/><bgColor indexed="64"/></patternFill></fill>' +
          '</fills>' +
          '<borders count="1"><border/></borders>' +
          '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
          '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
          '<cellXfs count="2">' +
          '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
          '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
          '</cellXfs>' +
          '</styleSheet>',
      },
    );

    return zipStore(files);
  };

  const downloadBlob = (name, bytes, mime) => {
    const a = $('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  };

  /* ======================= state & checkpoint ======================= */
  const S = window.__ga = {
    running: false, stopped: false, done: false,
    i: 0, total: 0, delay: CFG.DELAY,
    rows: [], res: [], errs: [], blocked: 0, t0: 0,
  };

  const save = () => {
    try {
      localStorage.setItem(CFG.KEY, JSON.stringify({
        i: S.i, total: S.total, rows: S.rows, res: S.res, errs: S.errs, done: S.done,
      }));
    } catch (e) { console.warn('checkpoint gagal:', e.message); }
  };
  const load = () => {
    try {
      const j = JSON.parse(localStorage.getItem(CFG.KEY) || 'null');
      return j && Array.isArray(j.res) ? j : null;
    } catch { return null; }
  };

  /* ======================= HUD ======================= */
  let hud, hudBar, hudTxt;
  const hudInit = () => {
    if (hud && document.body.contains(hud)) return;
    hud = $('div');
    hud.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:288px;' +
      'background:#0f172a;color:#e2e8f0;font:12px/1.45 Segoe UI,Arial,sans-serif;' +
      'border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.35);padding:10px 12px';
    hud.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
      '<b style="font-size:12.5px">Guru Agama NTT</b>' +
      '<span id="ga-x" style="cursor:pointer;opacity:.7">–</span></div>' +
      '<div id="ga-bar" style="height:6px;background:#1e293b;border-radius:4px;overflow:hidden">' +
      '<div style="height:100%;width:0;background:#22c55e;transition:width .3s"></div></div>' +
      '<div id="ga-txt" style="margin-top:6px;white-space:pre-line;opacity:.9"></div>';
    document.body.appendChild(hud);
    hudBar = hud.querySelector('#ga-bar div');
    hudTxt = hud.querySelector('#ga-txt');
    hud.querySelector('#ga-x').onclick = () => hud.remove();
  };
  const guruCount = () => S.res.reduce((a, b) => a + (b.g ? b.g.length : 0), 0);
  const hudUpd = extra => {
    if (!hud || !document.body.contains(hud)) return;
    const pct = S.total ? (S.i / S.total) * 100 : 0;
    hudBar.style.width = pct.toFixed(1) + '%';
    const el = S.t0 ? (Date.now() - S.t0) / 1000 : 0;
    const eta = S.i ? Math.max(0, el / S.i * (S.total - S.i)) : 0;
    hudTxt.textContent =
      `${S.i}/${S.total} sekolah (${pct.toFixed(1)}%)\n` +
      `Guru agama: ${guruCount()} · gagal: ${S.errs.length} · blokir: ${S.blocked}\n` +
      `ETA ${Math.ceil(eta / 60)} mnt · delay ${S.delay} ms${extra ? '\n' + extra : ''}`;
  };

  /* ======================= HTTP ======================= */
  const ambilSekolah = async () => {
    const form = new URLSearchParams({
      postkolom: 'yes', sp_nama: 'on', sp_npsn: 'on', sp_bentuk: 'on',
      sp_kecamatan: 'on', sp_kab: 'on', bentukpendidikan: '0', statussekolah: '0',
      sp_id: 'on',
    });
    const r = await fetch('/ma74/rekapsp', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: form.toString(),
    });
    if (r.status !== 200) throw new Error('rekapsp HTTP ' + r.status);
    const j = await r.json();
    if (!Array.isArray(j) || !Array.isArray(j[1])) throw new Error('format rekapsp tak dikenal');
    return j[1].map(x => ({
      nama: x[0], npsn: String(x[1]), bentuk: x[2], kec: x[3], kab: x[4], sid: x[5],
    }));
  };

  const satu = async s => {
    if (!s.sid) return { ...s, err: 'sid tidak ada', g: [] };
    for (let att = 0; att < CFG.RETRY; att++) {
      try {
        const r = await fetch('/ma74/sekolahptk/' + s.sid + '/1', {
          headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        });
        if (r.status === 468 || r.status === 429 || r.status === 503) {
          S.blocked++;
          if (S.blocked > CFG.MAX_BLOCK) { S.stopped = true; return { ...s, err: 'WAF stop', g: [] }; }
          S.delay = Math.min(S.delay + 100, CFG.MAX_DELAY);
          console.warn(`%c[WAF] diblokir (${S.blocked}) — cooldown ${CFG.COOLDOWN / 1000}s`, 'color:#e67e22');
          hudUpd('cooldown WAF...');
          await wait(CFG.COOLDOWN);
          att--; continue;
        }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const list = await r.json();
        const arr = Array.isArray(list) ? list : [];
        const g = arr.filter(x => CFG.AGAMA.test(x.jabatan_ptk || '')).map(x => [
          x.nama || '', x.jenis_kelamin || '', x.tanggal_lahir || '', x.jabatan_ptk || '',
          x.nip || '', x.nuptk || '', x.nik || '', x.ptk_induk || '', x.last_update || '',
        ]);
        return { ...s, totalPTK: arr.length, g };
      } catch (e) {
        if (att === CFG.RETRY - 1) return { ...s, failed: true, err: String(e.message || e), g: [] };
        await wait(1000 * (att + 1));
      }
    }
  };

  /* ======================= Excel ======================= */
  const AGAMA = ['Islam', 'Kristen', 'Katolik', 'Hindu', 'Buddha', 'Konghucu', 'Lainnya'];
  const agamaDari = jabatan => {
    const suf = String(jabatan || '').replace(/^Guru Agama/i, '').trim().toLowerCase();
    // Dapodik menulis "Guru Agama Budha"
    if (suf.startsWith('budha')) return 'Buddha';
    return AGAMA.find(a => suf.startsWith(a.toLowerCase())) || 'Lainnya';
  };
  const widthOf = rows => {
    const n = rows[0].length;
    const w = [];
    for (let c = 0; c < n; c++) {
      let m = 10;
      for (let r = 0; r < Math.min(rows.length, 200); r++) {
        const v = rows[r][c];
        if (v != null) m = Math.max(m, String(v).length + 2);
      }
      w.push(Math.min(m, 45));
    }
    return w;
  };
  const tanggal = v => {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (v || '');
  };

  const bangunSheets = () => {
    const detail = [['Nama Sekolah', 'NPSN', 'Kabupaten/Kota', 'Bentuk Pendidikan', 'Nama PTK',
      'L/P', 'Tanggal Lahir', 'Jabatan PTK', 'NIP', 'NUPTK', 'NIK', 'Status Induk', 'Waktu Pembaruan']];
    const rekap = [['Nama Sekolah', 'NPSN', 'Kabupaten/Kota', 'Bentuk Pendidikan',
      ...AGAMA.map(a => 'Guru Agama ' + a), 'Total Guru Agama', 'Jumlah PTK']];
    const kosong = [['Nama Sekolah', 'NPSN', 'Kabupaten/Kota', 'Bentuk Pendidikan', 'Jumlah PTK']];

    const urut = [...S.res].sort((a, b) =>
      String(a.kab).localeCompare(String(b.kab)) || String(a.nama).localeCompare(String(b.nama)));

    for (const s of urut) {
      const c = Object.fromEntries(AGAMA.map(a => [a, 0]));
      for (const g of (s.g || [])) {
        c[agamaDari(g[3])]++;
        detail.push([s.nama, s.npsn, s.kab, s.bentuk, g[0], g[1], tanggal(g[2]),
          g[3], g[4], g[5], g[6], g[7], tanggal(g[8])]);
      }
      rekap.push([s.nama, s.npsn, s.kab, s.bentuk, ...AGAMA.map(a => c[a]),
        (s.g || []).length, s.totalPTK ?? '']);
      if (!(s.g || []).length) kosong.push([s.nama, s.npsn, s.kab, s.bentuk, s.totalPTK ?? '']);
    }

    const sheets = [
      { name: 'Detail', rows: detail, widths: widthOf(detail) },
      { name: 'Rekap', rows: rekap, widths: widthOf(rekap) },
      { name: 'Tanpa Guru Agama', rows: kosong, widths: widthOf(kosong) },
    ];

    const gagal = [['Nama Sekolah', 'NPSN', 'Kabupaten/Kota', 'Keterangan',
      ...(S.errs.length ? [] : [])]];
    if (S.errs.length) {
      const bad = S.res.filter(x => x.failed || x.err);
      for (const b of bad) gagal.push([b.nama, b.npsn, b.kab, b.err || 'gagal']);
      sheets.push({ name: 'Gagal', rows: gagal, widths: widthOf(gagal) });
    }
    return { sheets, nDetail: detail.length - 1 };
  };

  const exportExcel = () => {
    const { sheets, nDetail } = bangunSheets();
    const bytes = buildXlsx(sheets);
    downloadBlob(CFG.FILE, bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    console.log('%c↓ ' + CFG.FILE, 'color:#2563eb;font-weight:bold');
    console.log(`   ${nDetail} baris guru agama · ${S.res.length} sekolah · ${S.errs.length} gagal`);
    if (!window.__ga_notified) {
      window.__ga_notified = true;
      setTimeout(() => alert('Selesai.\n\n' + CFG.FILE + ' sudah ada di folder Downloads.\n' +
        nDetail + ' baris guru agama dari ' + S.res.length + ' sekolah.'), 400);
    }
    return bytes.length;
  };

  /* ======================= loop ======================= */
  const jalan = async () => {
    if (S.running) return S;
    S.running = true; S.stopped = false; S.done = false; S.t0 = Date.now();
    hudInit();

    if (!S.rows.length) {
      hudUpd('mengambil daftar sekolah...');
      S.rows = await ambilSekolah();
      S.total = S.rows.length;
      S.i = 0; S.res = []; S.errs = []; S.blocked = 0;
    }
    console.log(`%c▶ ${S.total} sekolah · delay ${S.delay}ms`, 'color:#16a34a;font-weight:bold');

    while (S.i < S.total && !S.stopped) {
      const s = S.rows[S.i];
      const out = await satu(s);
      S.res.push(out);
      if (out.failed || out.err) S.errs.push({ npsn: s.npsn, nama: s.nama, err: out.err });
      S.i++;
      if (S.i % 25 === 0) { save(); hudUpd(); }
      await wait(S.delay);
    }

    S.running = false;
    S.done = S.i >= S.total;
    save(); hudUpd(S.stopped ? 'DIHENTIKAN' : 'SELESAI');
    console.log(`%c${S.stopped ? '⏸ dihentikan' : '✓ selesai'} — ${S.i}/${S.total}`,
      'color:#16a34a;font-weight:bold');
    if (S.done) exportExcel();
    return S;
  };

  /* ======================= API ======================= */
  Object.assign(S, {
    stats() {
      console.table({
        progres: `${S.i}/${S.total}`, guru_agama: guruCount(), gagal: S.errs.length,
        blokir: S.blocked, delay_ms: S.delay, selesai: S.done,
      });
      return S;
    },
    stop() { S.stopped = true; console.log('stop diminta...'); return S; },
    reset() { localStorage.removeItem(CFG.KEY); location.reload(); },
    async resume() {
      const j = load();
      if (!j) { console.log('tidak ada checkpoint'); return jalan(); }
      Object.assign(S, {
        i: j.i, total: j.total, rows: j.rows || [], res: j.res || [],
        errs: j.errs || [], done: false,
      });
      console.log(`resume dari ${S.i}/${S.total}`);
      return jalan();
    },
    async retry() {
      if (S.running) return console.warn('sedang jalan');
      const bad = S.res.filter(x => x.failed || x.err);
      if (!bad.length) return console.log('tidak ada yang gagal');
      S.res = S.res.filter(x => !(x.failed || x.err));
      S.rows = bad.map(x => ({ nama: x.nama, npsn: x.npsn, kab: x.kab, kec: x.kec, bentuk: x.bentuk, sid: x.sid }));
      S.total = S.rows.length; S.i = 0; S.errs = []; S.stopped = false;
      console.log(`mengulang ${S.total} sekolah...`);
      return jalan();
    },
    export() { return exportExcel(); },
  });

  const cp = load();
  if (cp && cp.i > 0 && !cp.done) {
    console.log(`%c↺ checkpoint ditemukan (${cp.i}/${cp.total}) — __ga.resume() untuk lanjut, __ga.reset() untuk mulai baru`,
      'color:#e67e22;font-weight:bold');
  }
  return jalan();
})();
