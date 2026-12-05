// ares-sync.js
// Kopira Access bazu (JEDINA operacija nad originalom: fs.copyFileSync)
// i čita podatke isključivo iz kopije putem mdb-reader (čisti JS, bez COM/ADODB)

const fs   = require('fs');
const path = require('path');
const MDBReader = require('mdb-reader').default;
const { marketingDb } = require('./marketing-db');
const { sazetakIzvjestaja } = require('./uvoz-artikala');

const ACCESS_DB_PATH = 'C:\\PoBr1\\Aren281\\Podatci\\aresE.mdb';
const KOPIJA_PATH    = path.join(__dirname, 'temp', 'aresE_kopija');
const TABLICA        = 'tbArtikla1Main';

async function sinkronizirajArtikle() {
  // 1. Osiguraj temp folder
  const tempDir = path.join(__dirname, 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  // 2. Provjeri postoji li original
  if (!fs.existsSync(ACCESS_DB_PATH)) {
    throw new Error(`Access baza nije pronađena: ${ACCESS_DB_PATH}`);
  }

  // 3. Kopiraj — jedina dozvoljena operacija nad originalom
  //    Identično ručnom kopiranju datoteke, original se ne otvara za pisanje
  fs.copyFileSync(ACCESS_DB_PATH, KOPIJA_PATH);
  console.log(`[AresSync] Kopija kreirana: ${KOPIJA_PATH}`);

  // 4. Čitaj iz kopije — mdb-reader je čisti JS, ne otvara COM/ADODB
  const buffer = fs.readFileSync(KOPIJA_PATH);
  const reader = new MDBReader(buffer);
  const tablica = reader.getTable(TABLICA);
  const redovi  = tablica.getData();


  // 5. Upiši u SQLite (better-sqlite3 — sinkroni transakcija)
  // VAŽNO: ON CONFLICT DO UPDATE čuva naziv_custom i slika_path nepromijenjene!
  // INSERT OR REPLACE bi obrisao cijeli red i izgubio te podatke.
  const insert = marketingDb.prepare(`
    INSERT INTO artikli_sync (barkod, naziv, cijena, pdv, zadnja_sync)
    VALUES (@barkod, @naziv, @cijena, @pdv, datetime('now'))
    ON CONFLICT(barkod) DO UPDATE SET
      naziv       = excluded.naziv,
      cijena      = excluded.cijena,
      pdv         = excluded.pdv,
      zadnja_sync = excluded.zadnja_sync
    -- naziv_custom i slika_path se NIKAD ne diraju ovdje
  `);

  const preskoceni = [];
  const duplikati  = [];
  const vidjeni    = new Map();
  let prazni = 0;

  const upsertMany = marketingDb.transaction((artikli) => {
    for (const r of artikli) {
      const barCode = r['BarCode'] ? String(r['BarCode']).trim() : null;
      const sifra   = r['Sifra']   ? String(r['Sifra']).trim()   : null;
      const barkod  = (barCode && barCode !== '0') ? barCode
                    : (sifra  && sifra  !== '0') ? sifra
                    : null;
      const naziv = r['NazArtikla'] ? String(r['NazArtikla']).trim() : '';
      const opis  = `${r['SiArtikla'] ?? ''} ${naziv}`.trim();

      if (!barkod) {
        if (naziv) preskoceni.push({ sifra: r['SiArtikla'], naziv, razlog: 'nema Šifre ni BarCodea' });
        else prazni++;
        continue;
      }
      if (vidjeni.has(barkod)) duplikati.push({ kod: barkod, prvi: vidjeni.get(barkod), drugi: opis });
      else vidjeni.set(barkod, opis);

      insert.run({
        barkod,
        naziv,
        cijena: parseFloat(r['MpCijArt']) || 0,
        pdv:    r['NazPdvArt'] ? String(r['NazPdvArt']).trim() : '',
      });
    }
  });

  upsertMany(redovi);

  const izvjestaj = {
    success:   true,
    procitano: redovi.length,
    upisano:   vidjeni.size,
    count:     vidjeni.size,
    ukupnoUBazi: marketingDb.prepare('SELECT COUNT(*) AS n FROM artikli_sync').get().n,
    prazni,
    preskoceni,
    duplikati,
  };

  try {
    fs.writeFileSync(path.join(tempDir, 'sync-izvjestaj.txt'), sazetakIzvjestaja(izvjestaj), 'utf8');
  } catch (e) {
    console.error('[AresSync] Izvještaj nije spremljen:', e.message);
  }

  console.log(`[AresSync] Pročitano ${izvjestaj.procitano}, upisano ${izvjestaj.upisano}, preskočeno ${preskoceni.length}, duplikata ${duplikati.length}`);
  return izvjestaj;
}

module.exports = { sinkronizirajArtikle };
