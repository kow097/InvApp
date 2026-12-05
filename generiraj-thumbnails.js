// generiraj-thumbnails.js
// Skripta za generiranje thumbnails za sve postojeće slike

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const SLIKE_DIR = path.join(__dirname, 'slike-artikala');

async function generirajThumbnails() {
  console.log('🔄 Započinjem generiranje thumbnails...\n');

  if (!fs.existsSync(SLIKE_DIR)) {
    console.error('❌ Direktorij slike-artikala ne postoji!');
    return;
  }

  const files = fs.readdirSync(SLIKE_DIR);
  const imageFiles = files.filter(f => 
    f.endsWith('.jpg') && 
    !f.endsWith('_thumb.jpg') && 
    !f.endsWith('.tmp.jpg')
  );

  console.log(`📁 Pronađeno ${imageFiles.length} slika\n`);

  let uspjesno = 0;
  let preskoceno = 0;
  let greske = 0;

  for (const file of imageFiles) {
    const fullPath = path.join(SLIKE_DIR, file);
    const thumbName = file.replace('.jpg', '_thumb.jpg');
    const thumbPath = path.join(SLIKE_DIR, thumbName);

    // Provjeri postoji li već thumbnail
    if (fs.existsSync(thumbPath)) {
      console.log(`⏭️  ${file} - thumbnail već postoji`);
      preskoceno++;
      continue;
    }

    try {
      await sharp(fullPath)
        .resize(150, 150, { fit: 'cover', position: 'center' })
        .jpeg({ quality: 70, progressive: true })
        .toFile(thumbPath);
      
      console.log(`✅ ${file} → ${thumbName}`);
      uspjesno++;
    } catch (err) {
      console.error(`❌ ${file} - greška: ${err.message}`);
      greske++;
    }
  }

  console.log('\n' + '='.repeat(50));
  console.log(`📊 REZULTATI:`);
  console.log(`   ✅ Uspješno generirano: ${uspjesno}`);
  console.log(`   ⏭️  Preskočeno (već postoji): ${preskoceno}`);
  console.log(`   ❌ Greške: ${greske}`);
  console.log('='.repeat(50));
}

// Pokreni
generirajThumbnails().catch(err => {
  console.error('❌ Fatalna greška:', err);
  process.exit(1);
});
