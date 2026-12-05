// public/marketing/app.js
// SmartAd — frontend logika: skener, košarica, upload slike, ZIP export

// ── Sesija ────────────────────────────────────────────
// Generira se jednom po tab-u, čuva se dok je tab otvoren
let SESIJA_ID = sessionStorage.getItem('marketing_sesija') || genUUID();
sessionStorage.setItem('marketing_sesija', SESIJA_ID);

let trenutniArtikl = null;
let pendingUpload  = null; // čeka potvrdu zamjene slike
let skeniranoBarcode = null; // barkod koji je upravo skeniran (debounce)

// ── Init ──────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  await ucitajSyncStatus();
  await ucitajKosaricu();
  inicijalizirajSkener();

  document.getElementById('btn-sync').onclick        = sinkroniziraj;
  document.getElementById('btn-trazi').onclick       = () => traziArtikl(document.getElementById('barkod-input').value.trim());
  document.getElementById('barkod-input').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') traziArtikl(e.target.value.trim());
  });
  document.getElementById('btn-dodaj').onclick       = dodajUKosaricu;
  document.getElementById('btn-odustani').onclick    = zatvoriRezultat;
  document.getElementById('btn-export').onclick      = exportZip;
  document.getElementById('btn-obrisi-kosaricu').onclick = obrisiKosaricu;
  document.getElementById('kamera-input').onchange   = uploadSliku;
  document.getElementById('btn-zamijeni-da').onclick = () => posaljiSliku(true);
  document.getElementById('btn-zamijeni-ne').onclick = () => {
    document.getElementById('dijalog-overlay').hidden = true;
    pendingUpload = null;
  };

  // Modal event listeneri
  document.getElementById('btn-zatvori-modal')?.addEventListener('click', zatvoriSlikuModal);
  document.getElementById('slika-modal-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'slika-modal-overlay') zatvoriSlikuModal();
  });
  document.getElementById('btn-retake')?.addEventListener('click', retakeFoto);
});

// ── Sync ──────────────────────────────────────────────
async function ucitajSyncStatus() {
  try {
    const d = await fetch('/marketing/sync-status').then(r => r.json());
    const datum = d.zadnja_sync
      ? new Date(d.zadnja_sync).toLocaleString('hr-HR')
      : 'nikad';
    document.getElementById('sync-status').textContent =
      `${d.ukupno} artikala | ${datum}`;
  } catch {
    document.getElementById('sync-status').textContent = 'Status nedostupan';
  }
}

async function sinkroniziraj() {
  const btn = document.getElementById('btn-sync');
  btn.textContent = '⏳...';
  btn.disabled = true;
  try {
    const d = await fetch('/marketing/sync').then(r => r.json());
    if (d.success) {
      const poruka =
        `✅ Upisano ${d.upisano} artikala (pročitano ${d.procitano} redaka)\n` +
        `Prazni redovi: ${d.prazni}\n` +
        `Preskočeni artikli: ${d.preskoceni.length}\n` +
        `Kodovi koji se ponavljaju: ${d.duplikati.length}`;
      if ((d.preskoceni.length || d.duplikati.length) &&
          confirm(poruka + '\n\nOtvoriti detaljan popis?')) {
        window.open('/marketing/sync-izvjestaj', '_blank');
      } else if (!d.preskoceni.length && !d.duplikati.length) {
        alert(poruka);
      }
    } else {
      alert(`❌ ${d.error}`);
    }
    await ucitajSyncStatus();
  } catch (err) {
    alert(`❌ Greška: ${err.message}`);
  } finally {
    btn.textContent = '🔄 Sinkroniziraj';
    btn.disabled = false;
  }
}

// ── Skener ────────────────────────────────────────────
function inicijalizirajSkener() {
  if (typeof ZXing === 'undefined') {
    console.warn('[SmartAd] ZXing library nije učitana — ručni unos radi normalno.');
    return;
  }

  const codeReader = new ZXing.BrowserMultiFormatReader();
  codeReader.decodeFromVideoDevice(null, 'video', (result, err) => {
    if (result) {
      const barkod = result.getText();
      // Debounce — isti barkod ignoriramo 2 sekunde
      if (barkod === skeniranoBarcode) return;
      skeniranoBarcode = barkod;
      setTimeout(() => { skeniranoBarcode = null; }, 2000);

      document.getElementById('barkod-input').value = barkod;
      traziArtikl(barkod);
    }
  });
}

// ── Pretraga artikla ──────────────────────────────────
async function traziArtikl(barkod) {
  if (!barkod) return;
  barkod = barkod.trim();
  if (!barkod) return;

  try {
    const r = await fetch(`/marketing/artikl/${encodeURIComponent(barkod)}`);
    if (!r.ok) {
      alert(`⚠️ Artikl "${barkod}" nije pronađen u bazi.\nPokušaj sinkronizaciju.`);
      return;
    }
    trenutniArtikl = await r.json();
    prikaziArtikl(trenutniArtikl);
  } catch (err) {
    alert(`❌ Greška pri pretrazi: ${err.message}`);
  }
}

function prikaziArtikl(a) {
  document.getElementById('sekcija-rezultat').hidden = false;
  // naziv_prikaz = naziv_custom ako postoji, inače naziv iz Access baze
  document.getElementById('artikl-naziv').textContent  = a.naziv_prikaz || a.naziv || '(bez naziva)';
  document.getElementById('artikl-cijena').textContent = a.cijena
    ? `${parseFloat(a.cijena).toFixed(2)} €`
    : '';
  document.getElementById('artikl-barkod').textContent = `Barkod: ${a.barkod}`;

  const slika    = document.getElementById('artikl-slika');
  const nemaSlike = document.getElementById('nema-slike-prompt');
  const kameraInput = document.getElementById('kamera-input');

  if (a.slika_path) {
    slika.src         = `/${a.slika_path}?t=${Date.now()}`; // cache bust
    slika.hidden      = false;
    nemaSlike.hidden  = true;
  } else {
    slika.src        = '';
    slika.hidden     = true;
    nemaSlike.hidden = false;
    kameraInput.dataset.barkod = a.barkod;
  }

  // Scroll na rezultat
  document.getElementById('sekcija-rezultat').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function zatvoriRezultat() {
  document.getElementById('sekcija-rezultat').hidden = true;
  document.getElementById('barkod-input').value = '';
  trenutniArtikl = null;
}

// ── Upload slike ──────────────────────────────────────
async function uploadSliku(e) {
  const file = e.target.files[0];
  if (!file) return;
  pendingUpload = { file, barkod: e.target.dataset.barkod };
  // Resetiraj input da se može ponovo koristiti
  e.target.value = '';
  await posaljiSliku(false);
}

async function posaljiSliku(force) {
  if (!pendingUpload) return;
  document.getElementById('dijalog-overlay').hidden = true;

  const formData = new FormData();
  formData.append('slika',  pendingUpload.file);
  formData.append('barkod', pendingUpload.barkod);
  formData.append('force',  force ? 'true' : 'false');

  try {
    const r = await fetch('/marketing/slika', { method: 'POST', body: formData });
    const d = await r.json();

    if (r.status === 409) {
      // Slika već postoji — prikaži dijalog za potvrdu
      document.getElementById('dijalog-overlay').hidden = false;
      return;
    }

    if (d.success) {
      // Ažuriraj trenutni artikl i prikaži novu sliku
      if (trenutniArtikl) {
        trenutniArtikl.slika_path = d.slika_path;
        prikaziArtikl(trenutniArtikl);
      }
      pendingUpload = null;
      alert('✅ Slika spremljena!');
      // Ažuriraj košaricu (slika_path se možda promijenila)
      await ucitajKosaricu();
    } else {
      alert(`❌ Greška: ${d.error || 'Nepoznata greška'}`);
    }
  } catch (err) {
    alert(`❌ Greška pri uploadu: ${err.message}`);
  }
}

// ── Košarica ──────────────────────────────────────────
async function dodajUKosaricu() {
  if (!trenutniArtikl) return;

  try {
    const d = await fetch('/marketing/kosara/dodaj', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sesija_id: SESIJA_ID, barkod: trenutniArtikl.barkod })
    }).then(r => r.json());

    if (d.vec_dodan) {
      alert('ℹ️ Ovaj artikl je već u košarici.');
    } else {
      zatvoriRezultat();
      await ucitajKosaricu();
    }
  } catch (err) {
    alert(`❌ Greška: ${err.message}`);
  }
}

async function ucitajKosaricu() {
  try {
    const artikli = await fetch(`/marketing/kosara/${SESIJA_ID}`).then(r => r.json());
    document.getElementById('kosara-count').textContent = artikli.length;
    document.getElementById('btn-export').disabled = artikli.length === 0;

    const lista = document.getElementById('kosara-lista');
    lista.innerHTML = '';

    for (const a of artikli) {
      const li = document.createElement('li');
      const imaSliku = !!a.slika_path;
      // Koristi thumbnail za prikaz u košarici (optimizacija performansi)
      const thumbSrc = imaSliku ? `/marketing/slika/${encodeURIComponent(a.barkod)}/thumb?t=${Date.now()}` : '';

      li.innerHTML = `
        <img
          src="${thumbSrc}"
          class="thumb ${imaSliku ? 'thumb-clickable' : ''}"
          ${!imaSliku ? 'style="display:none"' : ''}
          alt=""
          data-barkod="${escHtml(a.barkod)}"
          data-full-src="${imaSliku ? '/' + a.slika_path : ''}"
        >
        <div class="info">
          <div class="naziv-wrap">
            <strong class="naziv-tekst">${escHtml(a.naziv)}</strong>
            <button class="btn-edit-naziv" data-barkod="${escHtml(a.barkod)}" data-naziv="${escHtml(a.naziv)}" title="Uredi naziv">✏️</button>
          </div>
          <div class="naziv-edit-wrap" style="display:none">
            <input type="text" class="naziv-input" value="${escHtml(a.naziv)}">
            <button class="btn-naziv-spremi">✔</button>
            <button class="btn-naziv-odustani">✕</button>
          </div>
          <span>${a.cijena ? parseFloat(a.cijena).toFixed(2) + ' €' : ''}</span>
          ${!imaSliku ? '<span class="upozorenje">⚠️ Nema slike</span>' : ''}
        </div>
        <button class="btn-ukloni" data-barkod="${escHtml(a.barkod)}" title="Ukloni">✕</button>
      `;

      // Edit naziv
      const btnEdit    = li.querySelector('.btn-edit-naziv');
      const nazivTekst = li.querySelector('.naziv-tekst');
      const editWrap   = li.querySelector('.naziv-edit-wrap');
      const nazivInput = li.querySelector('.naziv-input');
      const btnSpremi  = li.querySelector('.btn-naziv-spremi');
      const btnOdustani= li.querySelector('.btn-naziv-odustani');

      btnEdit.addEventListener('click', () => {
        nazivTekst.closest('.naziv-wrap').style.display = 'none';
        editWrap.style.display = 'flex';
        nazivInput.focus();
        nazivInput.select();
      });

      btnOdustani.addEventListener('click', () => {
        editWrap.style.display = 'none';
        nazivTekst.closest('.naziv-wrap').style.display = 'flex';
      });

      btnSpremi.addEventListener('click', () => spremiNaziv(a.barkod, nazivInput.value, li));
      nazivInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') spremiNaziv(a.barkod, nazivInput.value, li);
        if (e.key === 'Escape') btnOdustani.click();
      });

      // Klik na thumbnail — otvori modal s full-size slikom
      const thumbImg = li.querySelector('.thumb-clickable');
      if (thumbImg) {
        thumbImg.addEventListener('click', () => otvoriSlikuModal(a.barkod, thumbImg.dataset.fullSrc, a.naziv));
      }

      li.querySelector('.btn-ukloni').addEventListener('click', () => ukloniIzKosarice(a.barkod));
      lista.appendChild(li);
    }
  } catch (err) {
    console.error('[SmartAd] Greška pri učitavanju košarice:', err);
  }
}

async function spremiNaziv(barkod, noviNaziv, li) {
  noviNaziv = noviNaziv.trim();
  if (!noviNaziv) { alert('Naziv ne može biti prazan.'); return; }

  try {
    const r = await fetch(`/marketing/artikl/${encodeURIComponent(barkod)}/naziv`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ naziv_custom: noviNaziv })
    });
    const d = await r.json();
    if (!d.success) { alert(`❌ ${d.error}`); return; }

    // Ažuriraj prikaz u listi bez ponovnog učitavanja
    const nazivTekst = li.querySelector('.naziv-tekst');
    const editWrap   = li.querySelector('.naziv-edit-wrap');
    const nazivWrap  = li.querySelector('.naziv-wrap');
    nazivTekst.textContent = noviNaziv;
    editWrap.style.display = 'none';
    nazivWrap.style.display = 'flex';

    // Ažuriraj trenutni artikl ako je isti barkod prikazan
    if (trenutniArtikl && trenutniArtikl.barkod === barkod) {
      trenutniArtikl.naziv = noviNaziv;
      document.getElementById('artikl-naziv').textContent = noviNaziv;
    }
  } catch (err) {
    alert(`❌ Greška: ${err.message}`);
  }
}

async function ukloniIzKosarice(barkod) {
  try {
    await fetch(`/marketing/kosara/${SESIJA_ID}/${encodeURIComponent(barkod)}`, { method: 'DELETE' });
    await ucitajKosaricu();
  } catch (err) {
    alert(`❌ Greška: ${err.message}`);
  }
}

async function obrisiKosaricu() {
  if (!confirm('Obrisati sve artikle iz košarice?')) return;
  try {
    await fetch(`/marketing/kosara/${SESIJA_ID}`, { method: 'DELETE' });
    await ucitajKosaricu();
  } catch (err) {
    alert(`❌ Greška: ${err.message}`);
  }
}

// ── Export ZIP ────────────────────────────────────────
async function exportZip() {
  const btn = document.getElementById('btn-export');
  btn.textContent = '⏳ Priprema...';
  btn.disabled = true;

  try {
    const r = await fetch(`/marketing/export/${SESIJA_ID}`, { method: 'POST' });

    if (!r.ok) {
      const err = await r.json();
      alert(`❌ ${err.error}`);
      return;
    }

    const blob = await r.blob();
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `marketing-${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    if (confirm('✅ ZIP preuzet!\n\nIsprazniti košaricu za novu sesiju?')) {
      await fetch(`/marketing/kosara/${SESIJA_ID}`, { method: 'DELETE' });
      SESIJA_ID = genUUID();
      sessionStorage.setItem('marketing_sesija', SESIJA_ID);
      await ucitajKosaricu();
    } else {
      btn.disabled = false;
    }
  } catch (err) {
    alert(`❌ Greška pri exportu: ${err.message}`);
    btn.disabled = false;
  } finally {
    btn.textContent = '📥 Izvezi ZIP';
  }
}

// ── Util ──────────────────────────────────────────────
function genUUID() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Modal za prikaz slike u punoj rezoluciji ──────────
function otvoriSlikuModal(barkod, fullSrc, naziv) {
  const modal = document.getElementById('slika-modal');
  const modalImg = document.getElementById('modal-slika');
  const modalNaziv = document.getElementById('modal-naziv');
  const btnRetake = document.getElementById('btn-retake');

  modalImg.src = fullSrc + '?t=' + Date.now();
  modalNaziv.textContent = naziv;
  modal.hidden = false;

  // Postavi barkod za retake funkcionalnost
  btnRetake.dataset.barkod = barkod;
}

function zatvoriSlikuModal() {
  document.getElementById('slika-modal').hidden = true;
}

async function retakeFoto() {
  const barkod = document.getElementById('btn-retake').dataset.barkod;
  if (!barkod) return;

  // Triggeriraj file input za novu fotografiju
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.capture = 'environment'; // Koristi stražnju kameru na mobitelu

  input.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    // Postavi pending upload i forsiraj zamjenu
    pendingUpload = { file, barkod };
    
    // Zatvori modal
    zatvoriSlikuModal();
    
    // Forsiraj upload (bez dijaloga za potvrdu)
    await posaljiSliku(true);
  };

  input.click();
}
