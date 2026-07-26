/**
 * Kopioi Lukuvuosi.muokkausSallittu -> ryhmatMuokkausSallittu + tehtavatMuokkausSallittu
 * jos uudet kentät puuttuvat.
 *
 * Ajo: node migrations/migraatioLukuvuosiMuokkausEroteltu.js
 * Kuiva-ajo: DRY_RUN=1 node migrations/migraatioLukuvuosiMuokkausEroteltu.js
 */
require('dotenv').config()
const mongoose = require('mongoose')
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

  const vuodet = await Lukuvuosi.find({}).select('_id name muokkausSallittu ryhmatMuokkausSallittu tehtavatMuokkausSallittu').lean()
  let paivitetty = 0

  for (const lv of vuodet) {
    const vanha = lv.muokkausSallittu !== false
    const tarvitseeRyhmat = lv.ryhmatMuokkausSallittu === undefined || lv.ryhmatMuokkausSallittu === null
    const tarvitseeTehtavat = lv.tehtavatMuokkausSallittu === undefined || lv.tehtavatMuokkausSallittu === null
    if (!tarvitseeRyhmat && !tarvitseeTehtavat) continue

    const $set = {}
    if (tarvitseeRyhmat) $set.ryhmatMuokkausSallittu = vanha
    if (tarvitseeTehtavat) $set.tehtavatMuokkausSallittu = vanha

    if (!DRY_RUN) {
      await Lukuvuosi.updateOne({ _id: lv._id }, { $set })
    }
    paivitetty++
    console.log(`  ${lv.name}: ryhmat=${$set.ryhmatMuokkausSallittu ?? lv.ryhmatMuokkausSallittu}, tehtavat=${$set.tehtavatMuokkausSallittu ?? lv.tehtavatMuokkausSallittu}`)
  }

  console.log(`Valmis. Päivitetty ${paivitetty} / ${vuodet.length} vuotta.` + (DRY_RUN ? ' (DRY_RUN)' : ''))
  await mongoose.connection.close()
}

runMigration().catch((e) => {
  console.error(e)
  process.exit(1)
})
