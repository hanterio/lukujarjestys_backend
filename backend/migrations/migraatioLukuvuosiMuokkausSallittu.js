/**
 * Backfill: Lukuvuosi.muokkausSallittu (uusi per-vuosi opettajamuokkauslippu,
 * korvaa koulukohtaisen Koulu.kurssitMuokkausLukittu-lukon).
 *
 * Säännöt per koulu:
 *   - Oletusvuosi (Koulu.aktiivinenLukuvuosiId): muokkausSallittu = !kurssitMuokkausLukittu
 *     (opettajat saivat ennenkin muokata julkaistua vuotta, ellei lukko ollut päällä).
 *   - Muut vuodet (luonnokset + arkisto): muokkausSallittu = false (vain luku opettajille).
 *
 * Näkyvyys ("Näkyy opettajille") nojaa edelleen status-kenttään
 * (ARCHIVED = näkyy, ACTIVE ei-oletus = piilotettu), joten sitä ei migratoida.
 *
 * Ajo:  node migrations/migraatioLukuvuosiMuokkausSallittu.js
 * Kuiva-ajo: set DRY_RUN=1  (Windows) tai DRY_RUN=1 node ... (bash)
 * Vaatii .env:ssä MONGODB_URI.
 */
require('dotenv').config()
const mongoose = require('mongoose')

const Koulu = require('../models/koulu')
const Lukuvuosi = require('../models/lukuvuosi')

const MONGODB_URI = process.env.MONGODB_URI
const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true'

async function runMigration() {
  if (!MONGODB_URI) {
    console.error('MONGODB_URI puuttuu.')
    process.exit(1)
  }

  await mongoose.connect(MONGODB_URI)
  console.log('Yhdistetty.' + (DRY_RUN ? ' DRY_RUN' : ''))

  const koulut = await Koulu.find({})
    .select('_id nimi aktiivinenLukuvuosiId kurssitMuokkausLukittu')
    .lean()

  let oletusPaivitetty = 0
  let muutPaivitetty = 0

  for (const k of koulut) {
    const oletusId = k.aktiivinenLukuvuosiId ? String(k.aktiivinenLukuvuosiId) : ''
    const oletusSallittu = !k.kurssitMuokkausLukittu

    const vuodet = await Lukuvuosi.find({ kouluId: k._id }).select('_id name status').lean()
    for (const lv of vuodet) {
      const onOletus = oletusId && String(lv._id) === oletusId
      const sallittu = onOletus ? oletusSallittu : false
      if (!DRY_RUN) {
        await Lukuvuosi.updateOne({ _id: lv._id }, { $set: { muokkausSallittu: sallittu } })
      }
      if (onOletus) oletusPaivitetty++
      else muutPaivitetty++
    }
    console.log(
      `  ${k.nimi}: oletusvuosi muokkaus=${oletusSallittu}, muut vuodet read-only ` +
        `(${vuodet.length} vuotta)`,
    )
  }

  console.log(
    `Valmis. Oletusvuosia: ${oletusPaivitetty}, muita vuosia: ${muutPaivitetty}.` +
      (DRY_RUN ? ' (DRY_RUN: ei kirjoitettu)' : ''),
  )
  await mongoose.connection.close()
}

runMigration().catch((e) => {
  console.error(e)
  process.exit(1)
})
