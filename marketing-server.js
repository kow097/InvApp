// marketing-server.js
// Sve /marketing/* rute — koristi better-sqlite3 iz marketing-db.js

const express  = require('express');
const router   = express.Router();
const path     = require('path');
const fs       = require('fs');
const archiver = require('archiver');
const multer   = require('multer');
const sharp    = require('sharp');
const { marketingDb } = require('./marketing-db');

// ── Multer — upload slika artikala ───────────────────
// Koristimo temp naziv (.tmp) da ne prepišemo staru sliku prije force provjere
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, 'slike-artikala');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    // Privremeni naziv — rename se radi tek nakon force provjere u ruti
    const barkod = req.body.barkod || 'unknown';
    cb(null, `${barkod}.tmp.jpg`);
  }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

// ── GET /marketing/ ──────────────────────────────────
// Serviraj marketing frontend
router.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'marketing', 'index.html'));
});

// ── GET /marketing/sync ──────────────────────────────
// Pokreni sinkronizaciju iz Access kopije
router.get('/sync', async (req, res) => {
  try {
    const { sinkronizirajArtikle } = require('./ares-sync');
    const rezultat = await sinkronizirajArtikle();
    res.json(rezultat);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /marketing/sync-izvjestaj ────────────────────
router.get('/sync-izvjestaj', (req, res) => {
  const p = path.join(__dirname, 'temp', 'sync-izvjestaj.txt');
  if (!fs.existsSync(p)) return res.status(404).send('Izvještaj još ne postoji. Pokreni sinkronizaciju.');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.sendFile(p);
});

// ── GET /marketing/sync-status ───────────────────────
// Datum zadnje sinkronizacije i broj artikala
router.get('/sync-status', (req, res) => {
  const row = marketingDb.prepare(`
    SELECT COUNT(*) as ukupno, MAX(zadnja_sync) as zadnja_sync
    FROM artikli_sync
  `).get();
  res.json(row);
});

// ── GET /marketing/artikl/:barkod ────────────────────
// Dohvati artikl po barkodu
// naziv_prikaz = naziv_custom ako postoji, inače naziv iz Access baze
router.get('/artikl/:barkod', (req, res) => {
  const artikl = marketingDb.prepare(`
    SELECT *,
      COALESCE(naziv_custom, naziv) AS naziv_prikaz
    FROM artikli_sync WHERE barkod = ?
  `).get(req.params.barkod);

  if (!artikl) {
    return res.status(404).json({ error: 'Artikl nije pronađen', barkod: req.params.barkod });
  }
  res.json(artikl);
});

// ── PUT /marketing/artikl/:barkod/naziv ──────────────
// Spremi korisnički ispravljen naziv (ostaje trajno, prioritet nad Access bazom)
router.put('/artikl/:barkod/naziv', (req, res) => {
  const { naziv_custom } = req.body;
  if (!naziv_custom || !naziv_custom.trim()) {
    return res.status(400).json({ error: 'Naziv ne može biti prazan' });
  }

  const barkod = req.params.barkod;
  const noviNaziv = naziv_custom.trim();

  const info = marketingDb.prepare(`
    UPDATE artikli_sync SET naziv_custom = ? WHERE barkod = ?
  `).run(noviNaziv, barkod);

  if (info.changes === 0) {
    return res.status(404).json({ error: 'Artikl nije pronađen' });
  }

  // Ažuriraj naziv i u svim aktivnim košaricama za ovaj artikl
  marketingDb.prepare(`
    UPDATE marketing_kosara SET naziv = ? WHERE barkod = ?
  `).run(noviNaziv, barkod);

  res.json({ success: true, barkod, naziv_custom: noviNaziv });
});

// ── POST /marketing/slika ────────────────────────────
// Upload fotografije artikla
// Multer sprema privremeni .tmp.jpg, tek zatim radimo rename u barkod.jpg
// Ako slika već postoji i force !== true, vraćamo 409 i brišemo .tmp
// NOVO: Generira i thumbnail verziju slike za košaricu
router.post('/slika', upload.single('slika'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nema datoteke' });

  const barkod = req.body.barkod;
  const force  = req.body.force === 'true';

  const relativePath  = `slike-artikala/${barkod}.jpg`;
  const thumbRelativePath = `slike-artikala/${barkod}_thumb.jpg`;
  const apsolutniPath = path.join(__dirname, relativePath);
  const thumbPath = path.join(__dirname, thumbRelativePath);
  const tmpPath       = req.file.path; // slike-artikala/barkod.tmp.jpg

  // Provjeri postoji li već finalna slika
  if (fs.existsSync(apsolutniPath) && !force) {
    // Obriši temp datoteku — original ostaje netaknut
    fs.unlinkSync(tmpPath);
    return res.status(409).json({
      error: 'Slika već postoji',
      vec_postoji: true,
      slika_path: relativePath
    });
  }

  try {
    // Generiraj thumbnail (150x150px, optimizirana kvaliteta)
    await sharp(tmpPath)
      .resize(150, 150, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 70, progressive: true })
      .toFile(thumbPath);

    // Optimiziraj i full-size sliku (max 1200px širina, smanji kvalitetu)
    await sharp(tmpPath)
      .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80, progressive: true })
      .toFile(apsolutniPath);

    // Obriši temp datoteku
    fs.unlinkSync(tmpPath);

    marketingDb.prepare(`UPDATE artikli_sync SET slika_path = ? WHERE barkod = ?`).run(relativePath, barkod);

    res.json({ success: true, slika_path: relativePath, thumb_path: thumbRelativePath });
  } catch (err) {
    // Cleanup u slučaju greške
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
    res.status(500).json({ error: 'Greška pri obradi slike: ' + err.message });
  }
});

// ── POST /marketing/kosara/dodaj ─────────────────────
// Dodaj artikl u košaricu (duplikati se ignoriraju)
router.post('/kosara/dodaj', (req, res) => {
  const { sesija_id, barkod } = req.body;

  const artikl = marketingDb.prepare(`
    SELECT *, COALESCE(naziv_custom, naziv) AS naziv_prikaz
    FROM artikli_sync WHERE barkod = ?
  `).get(barkod);
  if (!artikl) return res.status(404).json({ error: 'Artikl nije pronađen' });

  try {
    marketingDb.prepare(`
      INSERT INTO marketing_kosara (sesija_id, barkod, naziv, cijena, slika_path)
      VALUES (?, ?, ?, ?, ?)
    `).run(sesija_id, barkod, artikl.naziv_prikaz, artikl.cijena, artikl.slika_path);
    res.json({ success: true, vec_dodan: false, artikl });
  } catch (e) {
    // UNIQUE constraint — artikl već u košarici
    res.json({ success: true, vec_dodan: true, artikl });
  }
});

// ── GET /marketing/kosara/:sesija_id ─────────────────
router.get('/kosara/:sesija_id', (req, res) => {
  const artikli = marketingDb.prepare(`
    SELECT * FROM marketing_kosara WHERE sesija_id = ? ORDER BY dodano_u DESC
  `).all(req.params.sesija_id);
  res.json(artikli);
});

// ── DELETE /marketing/kosara/:sesija_id/:barkod ──────
router.delete('/kosara/:sesija_id/:barkod', (req, res) => {
  marketingDb.prepare(`
    DELETE FROM marketing_kosara WHERE sesija_id = ? AND barkod = ?
  `).run(req.params.sesija_id, req.params.barkod);
  res.json({ success: true });
});

// ── DELETE /marketing/kosara/:sesija_id ──────────────
router.delete('/kosara/:sesija_id', (req, res) => {
  marketingDb.prepare(`DELETE FROM marketing_kosara WHERE sesija_id = ?`).run(req.params.sesija_id);
  res.json({ success: true });
});

// ── POST /marketing/export/:sesija_id ────────────────
// Generiraj ZIP: artikli.txt + slike/
// Format artikli.txt: "Naziv artikla\t\t\t\tCijena,XX€"  (kao ručni popis)
router.post('/export/:sesija_id', async (req, res) => {
  const artikli = marketingDb.prepare(`
    SELECT * FROM marketing_kosara WHERE sesija_id = ?
  `).all(req.params.sesija_id);

  if (artikli.length === 0) {
    return res.status(400).json({ error: 'Košarica je prazna' });
  }

  // Tekstualni popis — format: Naziv\t\t\t\t\tCijena,XX€
  const linije = artikli.map(a => {
    const naziv  = a.naziv || '';
    const cijena = a.cijena
      ? parseFloat(a.cijena).toFixed(2).replace('.', ',') + '€'
      : '';
    return `${naziv}\t\t\t\t\t${cijena}`;
  });
  const txtBuffer = Buffer.from(linije.join('\r\n'), 'utf8');

  // ZIP response
  const timestamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="marketing-${timestamp}.zip"`);

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err) => { throw err; });
  archive.pipe(res);

  // Dodaj tekstualni popis
  archive.append(txtBuffer, { name: 'artikli.txt' });

  // Dodaj slike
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
  marketingDb.prepare(`
    INSERT INTO marketing_export_log (sesija_id, broj_artikala) VALUES (?, ?)
  `).run(req.params.sesija_id, artikli.length);
});

// ── GET /marketing/slika/:barkod/thumb ───────────────
// Generiraj thumbnail za postojeću sliku (ako ne postoji)
router.get('/slika/:barkod/thumb', async (req, res) => {
  const barkod = req.params.barkod;
  const relativePath = `slike-artikala/${barkod}.jpg`;
  const thumbRelativePath = `slike-artikala/${barkod}_thumb.jpg`;
  const apsolutniPath = path.join(__dirname, relativePath);
  const thumbPath = path.join(__dirname, thumbRelativePath);

  // Ako thumbnail već postoji, vrati ga
  if (fs.existsSync(thumbPath)) {
    return res.sendFile(thumbPath);
  }

  // Ako originalna slika ne postoji, vrati 404
  if (!fs.existsSync(apsolutniPath)) {
    return res.status(404).json({ error: 'Slika ne postoji' });
  }

  try {
    // Generiraj thumbnail
    await sharp(apsolutniPath)
      .resize(150, 150, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 70, progressive: true })
      .toFile(thumbPath);

    res.sendFile(thumbPath);
  } catch (err) {
    res.status(500).json({ error: 'Greška pri generiranju thumbnails: ' + err.message });
  }
});

module.exports = router;
