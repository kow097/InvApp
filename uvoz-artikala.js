const xlsx = require('xlsx');

const kod = (v) => {
    if (v === undefined || v === null) return '';
    const s = String(v).trim();
    return s === '0' ? '' : s;
};

const cijenaIz = (v) => {
    if (typeof v === 'number') return v;
    const s = String(v || '0').replace(/kn|€/gi, '').replace(/\s/g, '');
    const norm = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
    return parseFloat(norm) || 0;
};

function procitajExcel(datoteka) {
    const wb = xlsx.readFile(datoteka);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const redovi = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
    const zaglavlje = redovi[0] || [];
    const stupac = (ime, rezerva) => {
        const i = zaglavlje.findIndex(h => String(h).trim().toLowerCase() === ime.toLowerCase());
        return i >= 0 ? i : rezerva;
    };
    return {
        ws, redovi, zaglavlje,
        st: {
            sifra: stupac('SiArtikla', 0),
            naziv: stupac('NazArtikla', 1),
            cijena: stupac('MpCijArt', 5),
            barkod: stupac('Sifra', 13),
            barkod2: stupac('BarCode', 14),
        }
    };
}

function pripremiArtikle(redovi, st) {
    const artikli = [];
    const preskoceni = [];
    const duplikati = [];
    const vidjeni = new Map();

    redovi.slice(1).forEach((r, i) => {
        const red = i + 2;
        const sifra = kod(r[st.sifra]);
        const naziv = String(r[st.naziv] || '').trim();
        const n = kod(r[st.barkod]);
        const o = kod(r[st.barkod2]);
        const barkod = n || o;
        const barkod2 = o && o !== barkod ? o : null;

        if (!barkod) {
            if (naziv) preskoceni.push({ red, sifra, naziv, razlog: 'nema Šifre ni BarCodea' });
            return;
        }
        if (!naziv) {
            preskoceni.push({ red, sifra, naziv: `(kod ${barkod})`, razlog: 'nema naziva' });
            return;
        }
        for (const k of [barkod, barkod2].filter(Boolean)) {
            if (vidjeni.has(k)) duplikati.push({ kod: k, prvi: vidjeni.get(k), drugi: `${sifra} ${naziv}` });
            else vidjeni.set(k, `${sifra} ${naziv}`);
        }
        artikli.push({ sifra, naziv, cijena: cijenaIz(r[st.cijena]), barkod, barkod2 });
    });

    const prazni = redovi.length - 1 - artikli.length - preskoceni.length;
    return { artikli, preskoceni, duplikati, prazni };
}

function upisiArtikle(db, artikli) {
    return new Promise((resolve, reject) => {
        db.serialize(() => {
            db.run('BEGIN TRANSACTION');
            db.run('DELETE FROM artikli');
            const stmt = db.prepare('INSERT INTO artikli (sifra, naziv, cijena, barkod, barkod2) VALUES (?, ?, ?, ?, ?)');
            let greska = null;
            artikli.forEach(a => stmt.run(a.sifra, a.naziv, a.cijena, a.barkod, a.barkod2, e => { if (e && !greska) greska = e; }));
            stmt.finalize();
            db.run(greska ? 'ROLLBACK' : 'COMMIT', (e) => {
                if (greska || e) return reject(greska || e);
                db.get('SELECT COUNT(*) AS n FROM artikli', (e2, row) => e2 ? reject(e2) : resolve(row.n));
            });
        });
    });
}

async function uveziExcel(db, datoteka) {
    const { redovi, st } = procitajExcel(datoteka);
    const p = pripremiArtikle(redovi, st);
    const upisano = await upisiArtikle(db, p.artikli);
    return { success: true, count: upisano, procitano: redovi.length - 1, upisano, prazni: p.prazni, preskoceni: p.preskoceni, duplikati: p.duplikati };
}

function sazetakIzvjestaja(r) {
    const linije = [
        `Pročitano redaka: ${r.procitano}`,
        `Upisano artikala: ${r.upisano}`,
        `Prazni redovi (bez naziva i koda): ${r.prazni}`,
        `Preskočeni artikli: ${r.preskoceni.length}`,
        ...r.preskoceni.map(p => `  - ${p.sifra} ${p.naziv} (${p.razlog})`),
        `Kodovi koji se ponavljaju: ${r.duplikati.length}`,
        ...r.duplikati.map(d => `  - ${d.kod}: ${d.prvi}  <->  ${d.drugi}`),
    ];
    return linije.join('\r\n');
}

module.exports = { kod, cijenaIz, procitajExcel, pripremiArtikle, uveziExcel, sazetakIzvjestaja };
