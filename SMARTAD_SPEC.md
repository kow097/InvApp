# SmartAd Automator — Specifikacija nadogradnje InvApp-a

## Kontekst projekta

Nadograđujemo postojeću **InvApp** aplikaciju (Node.js + Express + SQLite) s novim **Marketing modom** koji se zove **SmartAd Automator**. Originalna inventurna funkcionalnost mora ostati **potpuno nepromijenjena** — ne smije biti nijedan broken feature, nijedna promjena u postojećem kodu, osim tamo gdje je to eksplicitno navedeno u ovom dokumentu.

Aplikacija radi na Windows računalu u lokalnoj mreži i dostupna je mobilnim uređajima putem ngrok tunnela.

---

## ⚠️ KRITIČNA PRAVILA — OBAVEZNO PROČITATI PRIJE SVEGA

### 1. InvApp ostaje nepromijenjen
- **Nikako ne diraj** `server.js`, `admin.js`, `database.js`, `import.js`, `ocisti_skenove.js` osim ako nije eksplicitno navedeno u ovom dokumentu
- **Nikako ne diraj** postojeće rute, postojeće tablice u SQLite bazi, postojeće HTML/CSS/JS u `public/` folderu
- Sve što se dodaje mora biti **aditivno** — novi fajlovi, nove rute s prefiksom `/marketing/`, nove tablice u bazi

### 2. Access baza je NEDODIRLJIVA
- Access baza na lokaciji `C:\PoBr1\Aren281\Podatci\aresE` je **produkcijska baza cijelog POS sustava trgovine**
- **NIKADA** se ne otvara originalna datoteka za pisanje
- **NIKADA** se ne mijenja, ne briše, ne lockira originalna datoteka
- Jedina dozvoljena operacija nad originalom: `fs.copyFileSync` — čisto čitanje bajta, identično kao ručno kopiranje datoteke
- Sve čitanje podataka odvija se **isključivo iz kopije** u `temp/` folderu
- Svaka greška u ovoj bazi = zatvaranje trgovine

### 3. Slike se nikad ne brišu
- Jednom spremljena slika artikla ostaje trajno u `slike-artikala/` folderu
- Naziv slike je uvijek **barkod artikla** + `.jpg` (npr. `3858001234567.jpg`)
- Ako korisnik želi zamijeniti postojeću sliku, aplikacija mora prikazati dijalog: **"Već postoji slika, želiš li je zamijeniti?"**
- Nikakav automatski proces ne smije brisati slike

---

## Arhitektura nadogradnje

```
InvApp/
├── server.js                  ← MINIMALNA IZMJENA (samo mount + startup sync)
├── database.js                ← NE DIRATI
├── admin.js                   ← NE DIRATI
├── import.js                  ← NE DIRATI
├── ocisti_skenove.js          ← NE DIRATI
├── package.json               ← Dodati nove dependencije
├── public/                    ← NE DIRATI postojeće datoteke
│   └── (postojeće datoteke)
│
│   ── NOVO ──────────────────────────────────────────
├── marketing-server.js        ← Nova Express ruta
├── marketing-db.js            ← Inicijalizacija novih SQLite tablica
├── ares-sync.js               ← Modul za sinkronizaciju iz Access kopije
├── temp/                      ← Privremeni folder (gitignore)
│   └── aresE_kopija           ← Kopija Access datoteke (samo za čitanje)
├── slike-artikala/            ← Trajni folder za fotografije (gitignore)
│   └── 3858001234567.jpg      ← Naziv = barkod artikla
└── public/marketing/          ← Novi frontend za marketing mod
    ├── index.html
    ├── style.css
    └── app.js
```

---

## Access baza — stupci tablice `tbArtikla1Main`

Tablica ima ~47.000 artikala. Čitamo samo sljedeće stupce:

| Stupac | Naziv u bazi | Opis |
|--------|-------------|------|
| A | `SiArtikla` | ID artikla |
| B | `NazArtikla` | Naziv artikla |
| F | `MpCijArt` | Maloprodajna cijena (€) |
| I | `NazPdvArt` | PDV artikla |
| O | `BarCode` | Barkod artikla — ključni stupac |

Sve ostale stupce u tablici **ignoriramo**.

---

## Sinkronizacija s Access bazom (`ares-sync.js`)

### Princip rada

1. Pri **svakom pokretanju aplikacije** (i na zahtjev korisnika):
   - `fs.copyFileSync` kopira `C:\PoBr1\Aren281\Podatci\aresE` → `./temp/aresE_kopija`
   - Original se **nikad ne otvara direktno** — kopiranje je identično ručnom kopiranju datoteke
2. `mdb-reader` (čisti JavaScript, bez drivera, bez COM objekata) čita **samo** `tbArtikla1Main` iz kopije
3. Podaci se upisuju u SQLite tablicu `artikli_sync`
4. Kopija u `temp/` može se slobodno čitati i brisati — original je netaknut

### Implementacija

```javascript
// ares-sync.js
const fs = require('fs');
const path = require('path');
const MDBReader = require('mdb-reader');

const ACCESS_DB_PATH = 'C:\\PoBr1\\Aren281\\Podatci\\aresE';
const KOPIJA_PATH = path.join(__dirname, 'temp', 'aresE_kopija');
const TABLICA = 'tbArtikla1Main';

async function sinkronizirajArtikle(db) {
  // 1. Osiguraj temp folder
  const tempDir = path.join(__dirname, 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  // 2. Provjeri postoji li original
  if (!fs.existsSync(ACCESS_DB_PATH)) {
    throw new Error(`Access baza nije pronađena: ${ACCESS_DB_PATH}`);
  }

  // 3. Kopiraj (jedina operacija nad originalom)
  fs.copyFileSync(ACCESS_DB_PATH, KOPIJA_PATH);
  console.log(`[AresSync] Kopija kreirana: ${KOPIJA_PATH}`);

  // 4. Čitaj iz kopije — mdb-reader je čisti JS, ne otvara COM/ADODB
  const buffer = fs.readFileSync(KOPIJA_PATH);
  const reader = new MDBReader(buffer);
  const tablica = reader.getTable(TABLICA);
  const redovi = tablica.getData();

  console.log(`[AresSync] Pročitano ${redovi.length} artikala iz kopije`);

  // 5. Upiši u SQLite
  const insert = db.prepare(`
    INSERT OR REPLACE INTO artikli_sync
      (barkod, naziv, cijena, pdv, zadnja_sync)
    VALUES
      (@barkod, @naziv, @cijena, @pdv, datetime('now'))
  `);

  const upsertMany = db.transaction((artikli) => {
    for (const r of artikli) {
      const barkod = r['BarCode'] ? String(r['BarCode']).trim() : null;
      if (!barkod) continue; // preskoči artikle bez barkoda

      insert.run({
        barkod: barkod,
        naziv:  r['NazArtikla'] ? String(r['NazArtikla']).trim() : '',
        cijena: parseFloat(r['MpCijArt']) || 0,
        pdv:    r['NazPdvArt'] ? String(r['NazPdvArt']).trim() : '',
      });
    }
  });

  upsertMany(redovi);
  console.log(`[AresSync] Sinkronizacija završena`);

  return { success: true, count: redovi.length };
}

module.exports = { sinkronizirajArtikle };
```

---

## Nove SQLite tablice (`marketing-db.js`)

Inicijalizirati pri pokretanju aplikacije, **odvojeno od postojeće inicijalizacije baze**:

```javascript
// marketing-db.js
function inicijalizirajMarketingTablice(db) {
  db.exec(`
    -- Artikli sinkronizirani iz Access kopije
    CREATE TABLE IF NOT EXISTS artikli_sync (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      barkod      TEXT UNIQUE NOT NULL,
      naziv       TEXT NOT NULL,
      cijena      REAL DEFAULT 0,
      pdv         TEXT,
      slika_path  TEXT,        -- npr. "slike-artikala/3858001234567.jpg"
      zadnja_sync DATETIME
    );

    -- Artikli u aktivnoj marketing košarici
    CREATE TABLE IF NOT EXISTS marketing_kosara (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      sesija_id  TEXT NOT NULL,
      barkod     TEXT NOT NULL,
      naziv      TEXT NOT NULL,
      cijena     REAL,
      slika_path TEXT,
      dodano_u   DATETIME DEFAULT (datetime('now')),
      UNIQUE(sesija_id, barkod)
    );

    -- Log exportova
    CREATE TABLE IF NOT EXISTS marketing_export_log (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      sesija_id      TEXT NOT NULL,
      broj_artikala  INTEGER,
      kreirano_u     DATETIME DEFAULT (datetime('now'))
    );
  `);
}

module.exports = { inicijalizirajMarketingTablice };
```

---

## Backend rute (`marketing-server.js`)

```javascript
// marketing-server.js
const express  = require('express');
const router   = express.Router();
const path     = require('path');
const fs       = require('fs');
const archiver = require('archiver');
const XLSX     = require('xlsx');
const multer   = require('multer');

// Multer — upload slika artikala
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, 'slike-artikala');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    // Naziv slike = barkod.jpg, uvijek
    const barkod = req.body.barkod || 'unknown';
    cb(null, `${barkod}.jpg`);
  }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

// ── GET /marketing/sync ──────────────────────────────
// Pokreni sinkronizaciju iz Access kopije
router.get('/sync', async (req, res) => {
  try {
    const { sinkronizirajArtikle } = require('./ares-sync');
    const db = req.app.get('db');
    const rezultat = await sinkronizirajArtikle(db);
    res.json(rezultat);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /marketing/sync-status ───────────────────────
// Datum zadnje sinkronizacije i broj artikala
router.get('/sync-status', (req, res) => {
  const db = req.app.get('db');
  const row = db.prepare(`
    SELECT COUNT(*) as ukupno, MAX(zadnja_sync) as zadnja_sync
    FROM artikli_sync
  `).get();
  res.json(row);
});

// ── GET /marketing/artikl/:barkod ────────────────────
// Dohvati artikl po barkodu
router.get('/artikl/:barkod', (req, res) => {
  const db = req.app.get('db');
  const artikl = db.prepare(`
    SELECT * FROM artikli_sync WHERE barkod = ?
  `).get(req.params.barkod);

  if (!artikl) {
    return res.status(404).json({ error: 'Artikl nije pronađen', barkod: req.params.barkod });
  }
  res.json(artikl);
});

// ── POST /marketing/slika ────────────────────────────
// Upload fotografije artikla
// Ako slika već postoji, zahtijeva potvrdu (force: true)
router.post('/slika', upload.single('slika'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nema datoteke' });

  const db     = req.app.get('db');
  const barkod = req.body.barkod;
  const force  = req.body.force === 'true';

  const relativePath  = `slike-artikala/${barkod}.jpg`;
  const apsolutniPath = path.join(__dirname, relativePath);

  // Provjeri postoji li već slika
  if (fs.existsSync(apsolutniPath) && !force) {
    fs.unlinkSync(req.file.path); // obriši uploadanu datoteku
    return res.status(409).json({
      error: 'Slika već postoji',
      vec_postoji: true,
      slika_path: relativePath
    });
  }

  // Spremi (ili prepiši) sliku
  if (req.file.path !== apsolutniPath) {
    fs.renameSync(req.file.path, apsolutniPath);
  }

  db.prepare(`UPDATE artikli_sync SET slika_path = ? WHERE barkod = ?`).run(relativePath, barkod);

  res.json({ success: true, slika_path: relativePath });
});

// ── POST /marketing/kosara/dodaj ─────────────────────
// Dodaj artikl u košaricu (duplikati se ignoriraju)
router.post('/kosara/dodaj', (req, res) => {
  const db = req.app.get('db');
  const { sesija_id, barkod } = req.body;

  const artikl = db.prepare(`SELECT * FROM artikli_sync WHERE barkod = ?`).get(barkod);
  if (!artikl) return res.status(404).json({ error: 'Artikl nije pronađen' });

  try {
    db.prepare(`
      INSERT INTO marketing_kosara (sesija_id, barkod, naziv, cijena, slika_path)
      VALUES (?, ?, ?, ?, ?)
    `).run(sesija_id, barkod, artikl.naziv, artikl.cijena, artikl.slika_path);
    res.json({ success: true, vec_dodan: false, artikl });
  } catch (e) {
    // UNIQUE constraint — artikl već u košarici
    res.json({ success: true, vec_dodan: true, artikl });
  }
});

// ── GET /marketing/kosara/:sesija_id ─────────────────
router.get('/kosara/:sesija_id', (req, res) => {
  const db = req.app.get('db');
  const artikli = db.prepare(`
    SELECT * FROM marketing_kosara WHERE sesija_id = ? ORDER BY dodano_u DESC
  `).all(req.params.sesija_id);
  res.json(artikli);
});

// ── DELETE /marketing/kosara/:sesija_id/:barkod ──────
router.delete('/kosara/:sesija_id/:barkod', (req, res) => {
  const db = req.app.get('db');
  db.prepare(`
    DELETE FROM marketing_kosara WHERE sesija_id = ? AND barkod = ?
  `).run(req.params.sesija_id, req.params.barkod);
  res.json({ success: true });
});

// ── DELETE /marketing/kosara/:sesija_id ──────────────
router.delete('/kosara/:sesija_id', (req, res) => {
  const db = req.app.get('db');
  db.prepare(`DELETE FROM marketing_kosara WHERE sesija_id = ?`).run(req.params.sesija_id);
  res.json({ success: true });
});

// ── POST /marketing/export/:sesija_id ────────────────
// Generiraj ZIP: artikli.xlsx + slike/
router.post('/export/:sesija_id', async (req, res) => {
  const db = req.app.get('db');
  const artikli = db.prepare(`
    SELECT * FROM marketing_kosara WHERE sesija_id = ?
  `).all(req.params.sesija_id);

  if (artikli.length === 0) {
    return res.status(400).json({ error: 'Košarica je prazna' });
  }

  // Excel tablica
  const wsData = [['Barkod', 'Naziv', 'Cijena (€)', 'Datoteka slike']];
  for (const a of artikli) {
    wsData.push([
      a.barkod,
      a.naziv,
      a.cijena ? parseFloat(a.cijena).toFixed(2) : '',
      a.slika_path ? path.basename(a.slika_path) : 'NEMA SLIKE'
    ]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(wsData), 'Artikli');
  const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  // ZIP response
  const timestamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="marketing-${timestamp}.zip"`);

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.pipe(res);
  archive.append(xlsxBuffer, { name: 'artikli.xlsx' });

  for (const artikl of artikli) {
    if (artikl.slika_path) {
      const slikaPath = path.join(__dirname, artikl.slika_path);
      if (fs.existsSync(slikaPath)) {
        archive.file(slikaPath, { name: `slike/${path.basename(slikaPath)}` });
      }
    }
  }

  archive.finalize();

  // Log
  db.prepare(`
    INSERT INTO marketing_export_log (sesija_id, broj_artikala) VALUES (?, ?)
  `).run(req.params.sesija_id, artikli.length);
});

module.exports = router;
```

---

## Integracija u `server.js`

Dodati **samo ove retke** na kraj `server.js`, prije `app.listen()`:

```javascript
// ── SmartAd Marketing mod ───────────────────────────
const { inicijalizirajMarketingTablice } = require('./marketing-db');
const marketingRouter = require('./marketing-server');

inicijalizirajMarketingTablice(db); // db = postojeća SQLite instanca u server.js

app.set('db', db); // izloži db instancu routerima
app.use('/marketing', marketingRouter);
app.use('/slike-artikala', express.static(path.join(__dirname, 'slike-artikala')));

// Automatska sinkronizacija pri pokretanju
setTimeout(async () => {
  const { sinkronizirajArtikle } = require('./ares-sync');
  console.log('[Startup] Sinkronizacija artikala iz Access baze...');
  try {
    const r = await sinkronizirajArtikle(db);
    console.log(`[Startup] Sinkronizirano ${r.count} artikala`);
  } catch (err) {
    console.error('[Startup] Sync greška (aplikacija nastavlja raditi):', err.message);
  }
}, 2000);
// ────────────────────────────────────────────────────
```

**Napomena:** Ako varijabla `db` u `server.js` ima drugačiji naziv, koristi taj naziv. Ne mijenjaj ništa drugo u `server.js`.

---

## Frontend (`public/marketing/`)

### `index.html`

Mobitel-first dizajn. Optimizirano za korištenje u hodu u trgovini.

```html
<!DOCTYPE html>
<html lang="hr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
  <title>SmartAd — Marketing Skener</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>

  <header>
    <h1>📦 SmartAd</h1>
    <div id="sync-status">Učitavanje...</div>
    <button id="btn-sync">🔄 Sinkroniziraj</button>
  </header>

  <!-- SKENER -->
  <section id="sekcija-skener">
    <video id="video" autoplay playsinline></video>
    <div id="manual-input">
      <input type="text" id="barkod-input" placeholder="Upiši barkod..." inputmode="numeric">
      <button id="btn-trazi">Traži</button>
    </div>
  </section>

  <!-- REZULTAT SKENIRANJA -->
  <section id="sekcija-rezultat" hidden>
    <div id="artikl-kartica">
      <div id="artikl-slika-wrap">
        <img id="artikl-slika" src="" alt="">
        <div id="nema-slike-prompt" hidden>
          <p>⚠️ Artikl nema sliku</p>
          <label for="kamera-input" class="btn-foto">📷 Fotografiraj</label>
          <input type="file" id="kamera-input" accept="image/*" capture="environment" hidden>
        </div>
      </div>
      <div id="artikl-info">
        <h2 id="artikl-naziv"></h2>
        <p id="artikl-cijena"></p>
        <p id="artikl-barkod"></p>
      </div>
    </div>
    <button id="btn-dodaj">+ Dodaj u košaricu</button>
    <button id="btn-odustani">Odustani</button>
  </section>

  <!-- DIJALOG: zamjena postojeće slike -->
  <div id="dijalog-zamjena" hidden>
    <div class="dijalog-sadrzaj">
      <p>Već postoji slika za ovaj artikl.<br>Želiš li je zamijeniti?</p>
      <button id="btn-zamijeni-da">Da, zamijeni</button>
      <button id="btn-zamijeni-ne">Ne, zadrži staru</button>
    </div>
  </div>

  <!-- KOŠARICA -->
  <section id="sekcija-kosara">
    <h2>Košarica (<span id="kosara-count">0</span>)</h2>
    <ul id="kosara-lista"></ul>
    <div id="kosara-akcije">
      <button id="btn-export" disabled>📥 Izvezi ZIP</button>
      <button id="btn-obrisi-kosaricu">🗑️ Očisti</button>
    </div>
  </section>

  <script src="https://unpkg.com/@zxing/library@latest/umd/index.min.js"></script>
  <script src="app.js"></script>
</body>
</html>
```

### `app.js`

```javascript
// Sesija — generira se jednom, čuva se dok je tab otvoren
let SESIJA_ID = sessionStorage.getItem('marketing_sesija') || genUUID();
sessionStorage.setItem('marketing_sesija', SESIJA_ID);

let trenutniArtikl  = null;
let pendingUpload   = null; // čeka potvrdu zamjene slike

// ── Init ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  await ucitajSyncStatus();
  await ucitajKosaricu();
  inicijalizirajSkener();

  document.getElementById('btn-sync').onclick        = sinkroniziraj;
  document.getElementById('btn-trazi').onclick       = () => traziArtikl(document.getElementById('barkod-input').value.trim());
  document.getElementById('barkod-input').onkeypress = (e) => { if (e.key === 'Enter') traziArtikl(e.target.value.trim()); };
  document.getElementById('btn-dodaj').onclick       = dodajUKosaricu;
  document.getElementById('btn-odustani').onclick    = () => { document.getElementById('sekcija-rezultat').hidden = true; };
  document.getElementById('btn-export').onclick      = exportZip;
  document.getElementById('btn-obrisi-kosaricu').onclick = obrisiKosaricu;
  document.getElementById('kamera-input').onchange   = uploadSliku;
  document.getElementById('btn-zamijeni-da').onclick = () => posaljiSliku(true);
  document.getElementById('btn-zamijeni-ne').onclick = () => {
    document.getElementById('dijalog-zamjena').hidden = true;
    pendingUpload = null;
  };
});

// ── Sync ─────────────────────────────────────────────
async function ucitajSyncStatus() {
  const d = await fetch('/marketing/sync-status').then(r => r.json());
  const datum = d.zadnja_sync ? new Date(d.zadnja_sync).toLocaleString('hr') : 'nikad';
  document.getElementById('sync-status').textContent = `${d.ukupno} artikala | ${datum}`;
}

async function sinkroniziraj() {
  const btn = document.getElementById('btn-sync');
  btn.textContent = '⏳...';
  btn.disabled = true;
  const d = await fetch('/marketing/sync').then(r => r.json());
  btn.textContent = '🔄 Sinkroniziraj';
  btn.disabled = false;
  d.success ? alert(`✅ Sinkronizirano ${d.count} artikala`) : alert(`❌ ${d.error}`);
  await ucitajSyncStatus();
}

// ── Skener ───────────────────────────────────────────
function inicijalizirajSkener() {
  const codeReader = new ZXing.BrowserMultiFormatReader();
  codeReader.decodeFromVideoDevice(null, 'video', (result) => {
    if (result) traziArtikl(result.getText());
  });
}

async function traziArtikl(barkod) {
  if (!barkod) return;
  const r = await fetch(`/marketing/artikl/${encodeURIComponent(barkod)}`);
  if (!r.ok) { alert(`Artikl "${barkod}" nije pronađen u bazi.`); return; }
  trenutniArtikl = await r.json();
  prikaziArtikl(trenutniArtikl);
}

function prikaziArtikl(a) {
  document.getElementById('sekcija-rezultat').hidden = false;
  document.getElementById('artikl-naziv').textContent  = a.naziv;
  document.getElementById('artikl-cijena').textContent = a.cijena ? `${parseFloat(a.cijena).toFixed(2)} €` : '';
  document.getElementById('artikl-barkod').textContent = a.barkod;

  const slika    = document.getElementById('artikl-slika');
  const nemaSlike = document.getElementById('nema-slike-prompt');

  if (a.slika_path) {
    slika.src    = `/${a.slika_path}?t=${Date.now()}`; // cache bust
    slika.hidden  = false;
    nemaSlike.hidden = true;
  } else {
    slika.hidden     = true;
    nemaSlike.hidden = false;
    document.getElementById('kamera-input').dataset.barkod = a.barkod;
  }
}

// ── Upload slike ─────────────────────────────────────
async function uploadSliku(e) {
  const file = e.target.files[0];
  if (!file) return;
  pendingUpload = { file, barkod: e.target.dataset.barkod };
  await posaljiSliku(false);
}

async function posaljiSliku(force) {
  if (!pendingUpload) return;
  document.getElementById('dijalog-zamjena').hidden = true;

  const formData = new FormData();
  formData.append('slika', pendingUpload.file);
  formData.append('barkod', pendingUpload.barkod);
  formData.append('force', force ? 'true' : 'false');

  const r = await fetch('/marketing/slika', { method: 'POST', body: formData });
  const d = await r.json();

  if (r.status === 409) {
    // Slika već postoji — prikaži dijalog
    document.getElementById('dijalog-zamjena').hidden = false;
    return;
  }

  if (d.success) {
    trenutniArtikl.slika_path = d.slika_path;
    prikaziArtikl(trenutniArtikl);
    pendingUpload = null;
    alert('✅ Slika spremljena!');
  }
}

// ── Košarica ─────────────────────────────────────────
async function dodajUKosaricu() {
  if (!trenutniArtikl) return;
  const d = await fetch('/marketing/kosara/dodaj', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sesija_id: SESIJA_ID, barkod: trenutniArtikl.barkod })
  }).then(r => r.json());

  if (d.vec_dodan) {
    alert('Ovaj artikl je već u košarici.');
  } else {
    document.getElementById('sekcija-rezultat').hidden = true;
    trenutniArtikl = null;
    await ucitajKosaricu();
  }
}

async function ucitajKosaricu() {
  const artikli = await fetch(`/marketing/kosara/${SESIJA_ID}`).then(r => r.json());
  document.getElementById('kosara-count').textContent = artikli.length;
  document.getElementById('btn-export').disabled = artikli.length === 0;

  const lista = document.getElementById('kosara-lista');
  lista.innerHTML = '';
  for (const a of artikli) {
    const li = document.createElement('li');
    li.innerHTML = `
      <img src="${a.slika_path ? '/' + a.slika_path : ''}" class="thumb" ${!a.slika_path ? 'style="display:none"' : ''}>
      <div class="info">
        <strong>${a.naziv}</strong>
        <span>${a.cijena ? parseFloat(a.cijena).toFixed(2) + ' €' : ''}</span>
        ${!a.slika_path ? '<span class="upozorenje">⚠️ Nema slike</span>' : ''}
      </div>
      <button class="btn-ukloni" data-barkod="${a.barkod}">✕</button>
    `;
    li.querySelector('.btn-ukloni').onclick = () => ukloniIzKosarice(a.barkod);
    lista.appendChild(li);
  }
}

async function ukloniIzKosarice(barkod) {
  await fetch(`/marketing/kosara/${SESIJA_ID}/${encodeURIComponent(barkod)}`, { method: 'DELETE' });
  await ucitajKosaricu();
}

async function obrisiKosaricu() {
  if (!confirm('Obrisati sve artikle iz košarice?')) return;
  await fetch(`/marketing/kosara/${SESIJA_ID}`, { method: 'DELETE' });
  await ucitajKosaricu();
}

// ── Export ZIP ───────────────────────────────────────
async function exportZip() {
  const btn = document.getElementById('btn-export');
  btn.textContent = '⏳ Priprema...';
  btn.disabled = true;

  const r = await fetch(`/marketing/export/${SESIJA_ID}`, { method: 'POST' });
  if (!r.ok) {
    const err = await r.json();
    alert(`❌ ${err.error}`);
    btn.textContent = '📥 Izvezi ZIP';
    btn.disabled = false;
    return;
  }

  const blob = await r.blob();
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `marketing-${new Date().toISOString().slice(0, 10)}.zip`;
  a.click();
  URL.revokeObjectURL(url);

  btn.textContent = '📥 Izvezi ZIP';

  if (confirm('ZIP preuzet! Isprazniti košaricu za novu sesiju?')) {
    await fetch(`/marketing/kosara/${SESIJA_ID}`, { method: 'DELETE' });
    SESIJA_ID = genUUID();
    sessionStorage.setItem('marketing_sesija', SESIJA_ID);
    await ucitajKosaricu();
  } else {
    btn.disabled = false;
  }
}

// ── Util ─────────────────────────────────────────────
function genUUID() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}
```

---

## `package.json` — nove dependencije

```json
"archiver":   "^6.0.0",
"mdb-reader": "^2.4.0",
"multer":     "^1.4.5-lts.1",
"xlsx":       "^0.18.5"
```

Instalacija:
```bash
npm install archiver mdb-reader multer xlsx
```

---

## `.gitignore` — dodati

```
temp/
slike-artikala/
```

---

## Redoslijed implementacije

1. `npm install archiver mdb-reader multer xlsx`
2. Kreiraj prazne foldere `temp/` i `slike-artikala/`
3. Napiši `ares-sync.js` — testiraj izolirano (`node ares-sync.js`)
4. Napiši `marketing-db.js` i inicijaliziraj tablice
5. Napiši `marketing-server.js`
6. Dodaj minimalne retke u `server.js`
7. Kreiraj `public/marketing/` (HTML + CSS + JS)
8. Testiraj cijeli flow end-to-end
9. **Provjeri da originalni InvApp radi nepromijenjeno**
10. **Provjeri datum izmjene `aresE` datoteke — mora biti identičan kao prije pokretanja**

---

## Checklist provjere

- [ ] InvApp inventurna stranica radi normalno
- [ ] Sve postojeće inventurne rute rade
- [ ] `aresE` original ima isti datum izmjene kao prije pokretanja aplikacije
- [ ] `temp/aresE_kopija` postoji nakon pokretanja
- [ ] `/marketing/` stranica se otvara na mobitelu putem ngrok URL-a
- [ ] Skeniranje barkoda prikazuje naziv i cijenu
- [ ] Artikl bez slike nudi fotografiranje kamerom
- [ ] Fotografiranje sprema `slike-artikala/BARKOD.jpg`
- [ ] Sljedeći put kad se skenira isti artikl — slika se odmah prikazuje
- [ ] Ponovni upload slike prikazuje dijalog za potvrdu zamjene
- [ ] Košarica pamti artikle između osvježavanja stranice (ista sesija)
- [ ] ZIP sadrži `artikli.xlsx` i `slike/` folder s fotografijama
- [ ] Aplikacija se normalno pokreće s `pokreni.bat`
