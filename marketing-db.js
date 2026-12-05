// marketing-db.js
// Vlastita better-sqlite3 konekcija na inventura.db (odvojena od sqlite3 u database.js)
// SQLite WAL mode (već uključen u database.js) podržava više konekcija

const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'inventura.db');

// Otvori konekciju — WAL mode već je uključen, ne trebamo ga ponovo postavljati
const marketingDb = new Database(DB_PATH);

function inicijalizacija() {
  marketingDb.exec(`
    -- Artikli sinkronizirani iz Access kopije
    CREATE TABLE IF NOT EXISTS artikli_sync (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      barkod       TEXT UNIQUE NOT NULL,
      naziv        TEXT NOT NULL,
      naziv_custom TEXT,        -- korisnički ispravljen naziv; ima prednost nad naziv
      cijena       REAL DEFAULT 0,
      pdv          TEXT,
      slika_path   TEXT,
      zadnja_sync  DATETIME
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

  // Migration: dodaj naziv_custom ako stupac ne postoji (za postojeće instalacije)
  try {
    marketingDb.exec(`ALTER TABLE artikli_sync ADD COLUMN naziv_custom TEXT`);
    console.log('[MarketingDB] Migracija: dodan stupac naziv_custom.');
  } catch (e) {
    // Stupac već postoji — normalno pri svakom pokretanju osim prvog
  }

  console.log('[MarketingDB] Tablice inicijalizirane.');
}

module.exports = { marketingDb, inicijalizacija };
