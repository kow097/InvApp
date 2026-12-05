const sqlite3 = require('sqlite3').verbose();
const dbName = 'inventura.db';
let spremno;
const ready = new Promise(r => { spremno = r; });

const db = new sqlite3.Database(dbName, (err) => {
    if (err) {
        console.error("Greška baze:", err.message);
    } else {
        console.log("✅ Spojen na SQLite bazu.");
        // WAL mode za brži rad s više korisnika odjednom
        db.run("PRAGMA journal_mode = WAL;");
        initDb();
    }
});

function initDb() {
  db.serialize(() => {
    // 1. ŠIFARNIK (Podaci iz tvog Excela)
    db.run(`CREATE TABLE IF NOT EXISTS artikli (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sifra TEXT,   -- Stupac A
        naziv TEXT,   -- Stupac B
        cijena REAL,  -- Stupac F
        barkod TEXT   -- Stupac N (Sifra)
    )`);

    // 2. SKENOVI (Rezultati)
    db.run(`CREATE TABLE IF NOT EXISTS skenovi (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        barkod TEXT,
        naziv TEXT,
        kolicina INTEGER,
        korisnik TEXT,
        vrijeme TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);

    // 3. KORISNICI (PIN sustav)
    db.run(`CREATE TABLE IF NOT EXISTS korisnici (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ime TEXT,
        pin TEXT UNIQUE
    )`);

    db.run("ALTER TABLE artikli ADD COLUMN barkod2 TEXT", () => {});
    db.run("CREATE INDEX IF NOT EXISTS idx_artikli_barkod ON artikli(barkod)");
    db.run("CREATE INDEX IF NOT EXISTS idx_artikli_barkod2 ON artikli(barkod2)", () => spremno());
  });
}

db.ready = ready;
module.exports = db;