// Pokreni s: node import.js
const fs = require('fs');
const db = require('./database');
const { uveziExcel, sazetakIzvjestaja } = require('./uvoz-artikala');

const INPUT_FILE = 'baza.xlsx';

if (!fs.existsSync(INPUT_FILE)) {
    console.error("❌ GREŠKA: Ne vidim datoteku 'baza.xlsx'!");
    console.error("👉 Provjeri nalazi li se 'baza.xlsx' u ISTOJ mapi gdje i ovaj 'import.js'.");
    process.exit(1);
}

console.log(`⏳ Učitavam ${INPUT_FILE}...`);
db.ready
    .then(() => uveziExcel(db, INPUT_FILE))
    .then(r => {
        console.log('\n' + sazetakIzvjestaja(r));
        console.log(`\n🎉 USPJEH! Uvezeno ${r.upisano} artikala.`);
        console.log("Sada možeš pokrenuti aplikaciju (pokreni.bat).");
        process.exit(0);
    })
    .catch(err => {
        console.error("\n❌ KRITIČNA GREŠKA:", err.message);
        process.exit(1);
    });
