/**
 * Poistaa legacy-kokoelman `opettajas` (vanhat Opettaja-tilit).
 * Aja vasta kun koodi ei enää käytä Opettaja-mallia (vaiheet 4–5).
 *
 *   node migrations/dropOpettajas.js
 *
 * Vaatii MONGODB_URI (.env). Ei koske Kayttaja-tilejä eikä kurssidatan opetunnuksia.
 */
require('dotenv').config()
const mongoose = require('mongoose')

async function main () {
  const uri = process.env.MONGODB_URI
  if (!uri) {
    console.error('MONGODB_URI puuttuu')
    process.exit(1)
  }
  await mongoose.connect(uri)
  const cols = await mongoose.connection.db.listCollections({ name: 'opettajas' }).toArray()
  if (cols.length === 0) {
    console.log('Kokoelmaa opettajas ei löydy — ei tehtävää.')
  } else {
    await mongoose.connection.db.dropCollection('opettajas')
    console.log('Kokoelma opettajas poistettu.')
  }
  await mongoose.connection.close()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
