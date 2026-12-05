 const express = require('express');
const bodyParser = require('body-parser');
const db = require('./database');
const path = require('path');
const xlsx = require('xlsx');
const { exec } = require('child_process');
const fs = require('fs');
const { uveziExcel, procitajExcel, kod, cijenaIz } = require('./uvoz-artikala');

const app = express();
const PORT = 3000;

app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- 1. LOGIN ---
app.post('/api/login', (req, res) => {
    const { pin } = req.body;
    db.get("SELECT ime FROM korisnici WHERE pin = ?", [pin], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) res.json({ success: true, ime: row.ime });
        else res.json({ success: false, message: "Netočan PIN" });
    });
});

// --- 2. KORISNICI ---
app.get('/api/users', (req, res) => {
    db.all("SELECT * FROM korisnici ORDER BY ime ASC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ data: rows });
    });
});

app.post('/api/users', (req, res) => {
    const { ime, pin } = req.body;
    if(!ime || !pin) return res.status(400).json({ error: "Fale podaci" });
    db.run("INSERT INTO korisnici (ime, pin) VALUES (?, ?)", [ime, pin], function(err) {
        if (err) return res.status(500).json({ error: "Vjerojatno PIN već postoji!" });
        res.json({ success: true, id: this.lastID });
    });
});

app.delete('/api/users/:id', (req, res) => {
    db.run("DELETE FROM korisnici WHERE id = ?", [req.params.id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// --- 3. SKENIRANJE ---
app.get('/api/search', (req, res) => {
    const q = req.query.q;
    if (!q || q.length < 2) return res.json({ data: [] });
    const sql = `SELECT * FROM artikli WHERE naziv LIKE ? OR barkod LIKE ? OR barkod2 LIKE ? LIMIT 20`;
    const param = `%${q}%`;
    db.all(sql, [param, param, param], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ data: rows });
    });
});

app.get('/api/artikl/:barkod', (req, res) => {
    const barkod = req.params.barkod;
    db.get("SELECT * FROM artikli WHERE barkod = ? OR barkod2 = ? ORDER BY barkod = ? DESC", [barkod, barkod, barkod], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) res.json({ success: true, data: row });
        else res.json({ success: false, message: "Nije pronađen" });
    });
});

app.post('/api/skeniraj', (req, res) => {
    const { barkod, naziv, kolicina, korisnik } = req.body;
    if (!korisnik) return res.status(400).json({ error: "Nema korisnika" });
    const sql = "INSERT INTO skenovi (barkod, naziv, kolicina, korisnik) VALUES (?, ?, ?, ?)";
    db.run(sql, [barkod, naziv, kolicina, korisnik], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true, id: this.lastID });
    });
});

app.get('/api/skenovi', (req, res) => {
    const korisnik = req.query.korisnik;
    const sql = `SELECT s.id, s.barkod, s.naziv, s.kolicina, COALESCE((SELECT cijena FROM artikli a WHERE a.barkod = s.barkod LIMIT 1), (SELECT cijena FROM artikli a WHERE a.barkod2 = s.barkod LIMIT 1)) AS cijena FROM skenovi s WHERE s.korisnik = ? ORDER BY s.id DESC`;
    db.all(sql, [korisnik], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ data: rows });
    });
});

app.put('/api/skeniraj/:id', (req, res) => {
    const { kolicina } = req.body;
    db.run("UPDATE skenovi SET kolicina = ? WHERE id = ?", [kolicina, req.params.id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.delete('/api/skeniraj/:id', (req, res) => {
    db.run("DELETE FROM skenovi WHERE id = ?", [req.params.id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// --- 4. LOKALNO UČITAVANJE BAZE ---
app.post('/api/load-local-db', async (req, res) => {
    const INPUT_FILE = 'baza.xlsx';
    if (!fs.existsSync(INPUT_FILE)) {
        return res.status(404).json({ error: "Ne mogu pronaći 'baza.xlsx' u mapi aplikacije!" });
    }
    try {
        const r = await uveziExcel(db, INPUT_FILE);
        console.log(`✅ Baza učitana: ${r.upisano} artikala (preskočeno ${r.preskoceni.length}, duplikata ${r.duplikati.length}).`);
        res.json(r);
    } catch (err) {
        console.error("❌ Greška kod uvoza:", err);
        res.status(500).json({ error: "Greška pri čitanju Excel datoteke. Provjeri je li ispravna." });
    }
});

// --- 5. EXPORT ---
app.get('/api/export', (req, res) => {
    const INPUT_FILE = 'baza.xlsx';
    if (!fs.existsSync(INPUT_FILE)) return res.status(500).send("Greška: Nema datoteke baza.xlsx!");

    db.all(`SELECT barkod, SUM(kolicina) as ukupno FROM skenovi GROUP BY barkod`, [], (err, scannedRows) => {
        if (err) return res.status(500).send("Greška baze");

        const skenirano = {};
        scannedRows.forEach(row => skenirano[row.barkod] = row.ukupno);

        try {
            const { ws, redovi, st } = procitajExcel(INPUT_FILE);
            const zadnji = xlsx.utils.decode_range(ws['!ref']).e.c;
            const stKol = zadnji + 1;
            const stIznos = zadnji + 2;
            const glavni = new Set(redovi.slice(1).map(r => kod(r[st.barkod])).filter(Boolean));

            redovi.forEach((r, i) => {
                while (r.length <= zadnji) r.push('');
                if (i === 0) {
                    r[stKol] = "Inventura_Kolicina";
                    r[stIznos] = "Inventura_Iznos";
                    return;
                }
                const cijena = cijenaIz(r[st.cijena]);
                r[st.cijena] = cijena;
                const n = kod(r[st.barkod]);
                const o = kod(r[st.barkod2]);
                const kolicina = (n ? skenirano[n] || 0 : 0) + (o && o !== n && !glavni.has(o) ? skenirano[o] || 0 : 0);
                r[stKol] = kolicina;
                r[stIznos] = Math.round(cijena * kolicina * 100) / 100;
            });

            const newWorkbook = xlsx.utils.book_new();
            xlsx.utils.book_append_sheet(newWorkbook, xlsx.utils.aoa_to_sheet(redovi), "Stanje");
            const buffer = xlsx.write(newWorkbook, { type: 'buffer', bookType: 'xlsx' });

            res.setHeader('Content-Disposition', `attachment; filename="Inventura_Final_${new Date().toISOString().slice(0,10)}.xlsx"`);
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.send(buffer);
        } catch (e) { res.status(500).send("Greška Excela: " + e.message); }
    });
});

// --- 6. RESET ---
app.post('/api/reset-inventory', (req, res) => {
    db.run("DELETE FROM skenovi", (err) => {
        if (err) return res.status(500).json({ error: err.message });
        db.run("DELETE FROM sqlite_sequence WHERE name='skenovi'", () => {
            res.json({ success: true });
        });
    });
});

// --- 7. SHUTDOWN ---
app.post('/api/shutdown', (req, res) => {
    res.json({ success: true });
    setTimeout(() => { exec('taskkill /F /IM node.exe /IM ngrok.exe', () => process.exit(0)); }, 1000);
});

// ── SmartAd Marketing mod ───────────────────────────
const { inicijalizacija } = require('./marketing-db');
const marketingRouter     = require('./marketing-server');

inicijalizacija(); // kreira tablice artikli_sync, marketing_kosara, marketing_export_log

app.use('/marketing', marketingRouter);
app.use('/slike-artikala', express.static(path.join(__dirname, 'slike-artikala')));

// Automatska sinkronizacija pri pokretanju (greška ne zaustavlja aplikaciju)
setTimeout(async () => {
    const { sinkronizirajArtikle } = require('./ares-sync');
    console.log('[Startup] Sinkronizacija artikala iz Access baze...');
    try {
        const r = await sinkronizirajArtikle();
        console.log(`[Startup] Sinkronizirano ${r.count} artikala`);
    } catch (err) {
        console.error('[Startup] Sync greška (aplikacija nastavlja raditi):', err.message);
    }
}, 2000);
// ────────────────────────────────────────────────────

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 SERVER POKRENUT (HTTP)`);
});