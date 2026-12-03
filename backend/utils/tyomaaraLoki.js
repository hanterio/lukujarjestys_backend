const TyomaaraKommentti = require('../models/tyomaaraKommentti')
const {
  getEffectiveLukuvuosiForRequest,
  lukuvuosiMuokkausSallittu,
} = require('./effectiveLukuvuosi')
const { laskeOpettajienVvtYhteensa } = require('./opettajaVvtYhteensa')

const formatLuku = (value) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value ?? '')
  return n.toFixed(2).replace('.', ',')
}

const formatVvtMuutos = (ennen, jalkeen) => {
  const a = Number(ennen)
  const b = Number(jalkeen)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return ''
  if (Math.abs(a - b) < 1e-9) return ''
  return ` VVT ${formatLuku(a)} → ${formatLuku(b)}`
}

const normalisoiOpettajat = (lista) =>
  [...new Set(
    (Array.isArray(lista) ? lista : [])
      .map((o) => String(o || '').trim().toUpperCase())
      .filter(Boolean)
  )]

/**
 * Kirjaa automaattisen työmäärälokirivin vain, kun tehtävien muokkaus
 * on lukittu opettajilta (lukuvuosi.tehtavatMuokkausSallittu === false).
 */
async function kirjaaTyomaaraLoki (request, { opettaja, teksti, kouluId, lukuvuosiId }) {
  try {
    const tunnus = String(opettaja || '').trim().toUpperCase()
    const viesti = String(teksti || '').trim()
    if (!tunnus || !viesti) return null

    const { effective } = await getEffectiveLukuvuosiForRequest(request)
    if (!effective) return null
    if (lukuvuosiMuokkausSallittu(effective, 'tehtavatMuokkausSallittu')) {
      return null
    }

    const koulu = kouluId || request.kouluId
    const lukuvuosi = lukuvuosiId || effective._id
    if (!koulu || !lukuvuosi) return null

    const nimi =
      request.user?.nimi ||
      request.user?.name ||
      request.user?.opettaja ||
      ''

    const rivi = await TyomaaraKommentti.create({
      opettaja: tunnus,
      teksti: viesti,
      pvm: new Date(),
      kouluId: koulu,
      lukuvuosiId: lukuvuosi,
      lisaajaNimi: nimi,
      tyyppi: 'loki',
    })
    return rivi
  } catch (error) {
    console.error('Työmäärälokin kirjoitus epäonnistui:', error.message || error)
    return null
  }
}

async function kirjaaTyomaaraLokiOpettajille (request, { opettajat, teksti, kouluId, lukuvuosiId }) {
  const lista = normalisoiOpettajat(opettajat)
  const tulokset = []
  for (const opettaja of lista) {
    const rivi = await kirjaaTyomaaraLoki(request, {
      opettaja,
      teksti,
      kouluId,
      lukuvuosiId,
    })
    if (rivi) tulokset.push(rivi)
  }
  return tulokset
}

function tehtavaMaaraTeksti (tehtava) {
  if (!tehtava) return ''
  if (tehtava.rahana) {
    return `${formatLuku(tehtava.eur ?? 0)} €`
  }
  return `${formatLuku(tehtava.vvt ?? 0)} vvt`
}

async function haeVvtSummatEnnenJalkeen (kouluId, lukuvuosiId, { kurssiId, ennen, jalkeen }) {
  const id = String(kurssiId || '')
  if (!id || !kouluId || !lukuvuosiId) {
    return { ennenSummat: {}, jalkeenSummat: {} }
  }

  try {
    const [ennenSummat, jalkeenSummat] = await Promise.all([
      laskeOpettajienVvtYhteensa(kouluId, lukuvuosiId, {
        overrideById: {
          [id]: {
            eiTyomaaraan: Boolean(ennen.eiTyomaaraan),
            vvt: ennen.vvt,
            opettaja: [...(ennen.opettaja || [])],
          },
        },
      }),
      laskeOpettajienVvtYhteensa(kouluId, lukuvuosiId, {
        overrideById: {
          [id]: {
            eiTyomaaraan: Boolean(jalkeen.eiTyomaaraan),
            vvt: jalkeen.vvt,
            opettaja: [...(jalkeen.opettaja || [])],
          },
        },
      }),
    ])
    return { ennenSummat, jalkeenSummat }
  } catch (error) {
    console.error('VVT-yhteensä laskenta lokia varten epäonnistui:', error.message || error)
    return { ennenSummat: {}, jalkeenSummat: {} }
  }
}

/**
 * Kirjaa kurssimuutokset, jotka vaikuttavat työmäärään:
 * eiTyomaaraan, vvt, opettajalistan muutokset.
 */
async function kirjaaKurssiTyomaaraMuutokset (request, { ennen, jalkeen }) {
  if (!ennen || !jalkeen) return []

  const nimi = String(jalkeen.nimi || ennen.nimi || 'ryhmä').trim() || 'ryhmä'
  const kouluId = jalkeen.kouluId || ennen.kouluId
  const lukuvuosiId = jalkeen.lukuvuosiId || ennen.lukuvuosiId
  const kurssiId = String(jalkeen._id || jalkeen.id || '')
  const rivit = []

  const vanhatOpe = normalisoiOpettajat(ennen.opettaja)
  const uudetOpe = normalisoiOpettajat(jalkeen.opettaja)
  const { ennenSummat, jalkeenSummat } = await haeVvtSummatEnnenJalkeen(
    kouluId,
    lukuvuosiId,
    { kurssiId, ennen, jalkeen }
  )

  if (Boolean(ennen.eiTyomaaraan) !== Boolean(jalkeen.eiTyomaaraan)) {
    const kohdeOpettajat = uudetOpe.length ? uudetOpe : vanhatOpe
    for (const opettaja of kohdeOpettajat) {
      const muutos = formatVvtMuutos(
        ennenSummat[opettaja] || 0,
        jalkeenSummat[opettaja] || 0
      )
      const teksti = jalkeen.eiTyomaaraan
        ? `Ryhmä poistettu työmäärästä: ${nimi}${muutos}`
        : `Ryhmä palautettu työmäärään: ${nimi}${muutos}`
      rivit.push(
        await kirjaaTyomaaraLoki(request, {
          opettaja,
          teksti,
          kouluId,
          lukuvuosiId,
        })
      )
    }
  }

  const vanhaVvt = Number(String(ennen.vvt ?? '').replace(',', '.'))
  const uusiVvt = Number(String(jalkeen.vvt ?? '').replace(',', '.'))
  if (
    Number.isFinite(vanhaVvt) &&
    Number.isFinite(uusiVvt) &&
    Math.abs(vanhaVvt - uusiVvt) >= 1e-9
  ) {
    for (const opettaja of uudetOpe) {
      const muutos = formatVvtMuutos(
        ennenSummat[opettaja] || 0,
        jalkeenSummat[opettaja] || 0
      )
      rivit.push(
        await kirjaaTyomaaraLoki(request, {
          opettaja,
          teksti: `Ryhmän VVT muutettu: ${nimi} ${formatLuku(vanhaVvt)} → ${formatLuku(uusiVvt)}${muutos ? ` ·${muutos}` : ''}`,
          kouluId,
          lukuvuosiId,
        })
      )
    }
  }

  const vanhaSet = new Set(vanhatOpe)
  const uusiSet = new Set(uudetOpe)
  const lisatyt = uudetOpe.filter((ope) => !vanhaSet.has(ope))
  const poistetut = vanhatOpe.filter((ope) => !uusiSet.has(ope))
  const jaaneet = uudetOpe.filter((ope) => vanhaSet.has(ope))
  const onVaihto = lisatyt.length > 0 && poistetut.length > 0
  const opettajajakoMuuttui = lisatyt.length > 0 || poistetut.length > 0

  for (const ope of lisatyt) {
    const muutos = formatVvtMuutos(
      ennenSummat[ope] || 0,
      jalkeenSummat[ope] || 0
    )
    const teksti = onVaihto
      ? `${ope} lisätty opettajaksi: ${nimi} (tilalle ${poistetut.join(', ')})${muutos}`
      : `${ope} lisätty opettajaksi: ${nimi}${muutos}`
    rivit.push(
      await kirjaaTyomaaraLoki(request, {
        opettaja: ope,
        teksti,
        kouluId,
        lukuvuosiId,
      })
    )
  }
  for (const ope of poistetut) {
    const muutos = formatVvtMuutos(
      ennenSummat[ope] || 0,
      jalkeenSummat[ope] || 0
    )
    const teksti = onVaihto
      ? `${ope} poistettu opettajista: ${nimi} (tilalle ${lisatyt.join(', ')})${muutos}`
      : `${ope} poistettu opettajista: ${nimi}${muutos}`
    rivit.push(
      await kirjaaTyomaaraLoki(request, {
        opettaja: ope,
        teksti,
        kouluId,
        lukuvuosiId,
      })
    )
  }

  // Jäljelle jääneet: osuus ryhmän VVT:stä muuttuu, vaikka heitä ei lisätty/poistettu.
  if (opettajajakoMuuttui) {
    for (const ope of jaaneet) {
      const muutos = formatVvtMuutos(
        ennenSummat[ope] || 0,
        jalkeenSummat[ope] || 0
      )
      if (!muutos) continue
      const syy = [
        poistetut.length ? `poistettu ${poistetut.join(', ')}` : '',
        lisatyt.length ? `lisätty ${lisatyt.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(', ')
      rivit.push(
        await kirjaaTyomaaraLoki(request, {
          opettaja: ope,
          teksti: `${ope}: osuus ryhmästä ${nimi} muuttui (${syy})${muutos}`,
          kouluId,
          lukuvuosiId,
        })
      )
    }
  }

  return rivit.filter(Boolean)
}

module.exports = {
  formatLuku,
  normalisoiOpettajat,
  kirjaaTyomaaraLoki,
  kirjaaTyomaaraLokiOpettajille,
  kirjaaKurssiTyomaaraMuutokset,
  tehtavaMaaraTeksti,
  lukuvuosiMuokkausSallittu,
}
