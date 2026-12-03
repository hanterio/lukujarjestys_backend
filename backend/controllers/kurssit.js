const kurssitRouter = require('express').Router()
const Kurssi = require('../models/kurssi')
const Lukuvuosi = require('../models/lukuvuosi')
const { requireKouluHallinta, requireKouluEiPoistettu } = require('../utils/middleware')
const { getKouluTila } = require('../utils/kouluRequest')
const {
  getEffectiveLukuvuosiForRequest,
  blockIfRyhmatMuokkausEiSallittu,
  blockIfTehtavatMuokkausEiSallittu,
} = require('../utils/effectiveLukuvuosi')
const { kirjaaKurssiTyomaaraMuutokset } = require('../utils/tyomaaraLoki')
const {
  KURRE_EXPORT_MAPPING_VERSION,
  UNSUPPORTED_EXPORT_ITEMS,
  opettajatFromKurssit,
  validateExportData,
  buildKurreCsv,
} = require('../utils/kurreExport')
const {
  ASTEET,
  normalisoiAste,
  rakennaKopiointi,
} = require('../utils/lukuvuodenKopiointi')
const mongoose = require('mongoose')

const parseAineId = (value) => {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value === 'object') {
    const candidate = value.$oid ?? value._id ?? value.id
    if (candidate && mongoose.Types.ObjectId.isValid(candidate)) {
      return candidate
    }
    return null
  }
  return mongoose.Types.ObjectId.isValid(value) ? value : null
}

const parseRequiredAineId = (value) => {
  const aineId = parseAineId(value)
  return aineId ? String(aineId) : null
}

const PERIODI_REGEX = /^(\d+)\s*([A-Za-zÅÄÖåäö]*)$/

const normalizePeriodi = (raw) => {
  const s = String(raw ?? '').trim()
  const m = s.match(PERIODI_REGEX)
  if (!m) return null
  const runko = String(Number(m[1]))
  if (!runko || runko === '0') return null
  const suffix = String(m[2] || '').toUpperCase()
  return `${runko}${suffix}`
}

/** Vain skeeman mukaiset opetus-rivit (ei kurreOsio, _id, …) — estää tallennusvirheet. */
/**
 * Flat opettaja + valinnainen ryhmittely. Ryppäiden täytyy peittää täsmälleen flat-lista (kukin opettaja kerran).
 */
const sanitizeOpettajaJaRyppaat = (flatInput, ryppaatInput) => {
  const flat = Array.isArray(flatInput)
    ? [...new Set(flatInput.map((x) => String(x).trim().toUpperCase()).filter(Boolean))]
    : []
  if (!Array.isArray(ryppaatInput) || ryppaatInput.length === 0) {
    return { opettaja: flat, opettajaRyppaat: undefined }
  }
  const bundles = ryppaatInput
    .map((b) =>
      (Array.isArray(b) ? b : [b])
        .map((x) => String(x).trim().toUpperCase())
        .filter(Boolean)
    )
    .filter((b) => b.length > 0)
  const rykat = bundles.flat().sort()
  const ref = [...flat].sort()
  if (rykat.length !== ref.length) {
    return { opettaja: flat, opettajaRyppaat: undefined }
  }
  for (let i = 0; i < ref.length; i += 1) {
    if (rykat[i] !== ref[i]) {
      return { opettaja: flat, opettajaRyppaat: undefined }
    }
  }
  return { opettaja: flat, opettajaRyppaat: bundles }
}

const sanitizeOpetusInput = (input) => {
  if (!Array.isArray(input)) return []
  return input
    .map((r) => {
      if (!r || typeof r !== 'object') return null
      const periodi = normalizePeriodi(r.periodi)
      const tunnit_viikossa = Number(r.tunnit_viikossa)
      const palkki = String(r.palkki ?? '').trim() || '1'
      if (!periodi) return null
      if (!Number.isFinite(tunnit_viikossa) || tunnit_viikossa < 0) return null
      return { periodi, palkki, tunnit_viikossa }
    })
    .filter(Boolean)
}

const emitKurssitPaivitetty = (request) => {
  try {
    const io = request.app.get('io')
    if (io && typeof io.emit === 'function') io.emit('kurssitPaivitetty')
  } catch {
    /* ei kaada tallennusta */
  }
}

let kurssiCache = null
let kurssiCacheTime = 0
/** Kasvaa invalidationissa — estää vanhan GET:n kirjoittamasta stale-cachea PATCH:n jälkeen. */
let kurssiCacheEpoch = 0

const invalidateKurssiCache = () => {
  kurssiCache = null
  kurssiCacheTime = 0
  kurssiCacheEpoch += 1
}

kurssitRouter.get('/', async (request, response, next) => {
  try {
    if (request.user?.rooli === 'teacher' && !request.kouluId) {
      return response.json([])
    }

    if (request.user?.rooli !== 'superadmin' && request.kouluId) {
      const tila = await getKouluTila(request)
      if (tila === 'poistettu') {
        return response.json([])
      }
    }

    const now = Date.now()
    const kouluId = request.kouluId?.toString()

    const { effective: aktiivinenVuosi, esikatselu } = await getEffectiveLukuvuosiForRequest(request)
    const lvKey = `${aktiivinenVuosi?._id?.toString() || 'none'}${esikatselu ? ':e' : ':p'}`

    if (
      kurssiCache &&
      now - kurssiCacheTime < 10000 &&
      kurssiCache._kouluId === kouluId &&
      kurssiCache._lukuvuosiId === lvKey
    ) {
      return response.json(kurssiCache._data)
    }

    if (!aktiivinenVuosi) {
      return response.json([])
    }

    const query = { lukuvuosiId: aktiivinenVuosi._id }

    // Suodatetaan koulun mukaan jos kouluId löytyy
    if (request.kouluId) {
      query.kouluId = request.kouluId
    }

    const epochAtStart = kurssiCacheEpoch
    const kurssit = await Kurssi.find(query).populate({
      path: 'aineId',
      strictPopulate: false
    })

    // Älä kirjoita cacheen, jos data invalidointiin haun aikana (esim. PATCH/era).
    if (epochAtStart === kurssiCacheEpoch) {
      kurssiCache = { _kouluId: kouluId, _lukuvuosiId: lvKey, _data: kurssit }
      kurssiCacheTime = Date.now()
    }

    response.json(kurssit)

  } catch (error) {
    next(error)
  }
})

kurssitRouter.post('/tuonti', requireKouluHallinta, requireKouluEiPoistettu, blockIfRyhmatMuokkausEiSallittu, async (request, response, next) => {
  try {
    if (!request.kouluId) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).'
      })
    }
    const { kurssit: rivit } = request.body
    if (!Array.isArray(rivit) || rivit.length === 0) {
      return response.status(400).json({ error: 'Bodyssa pitää olla taulukko "kurssit".' })
    }
    const { effective: aktiivinenVuosi } = await getEffectiveLukuvuosiForRequest(request)
    if (!aktiivinenVuosi) {
      return response.status(500).json({ error: 'Ei aktiivista lukuvuotta' })
    }
    let luotu = 0
    for (const body of rivit) {
      if (!body || !body.nimi) {
        continue
      }
      const aineId = parseRequiredAineId(body.aineId)
      if (!aineId) {
        return response.status(400).json({
          error: `Kurssilta "${body.nimi}" puuttuu oppiaine (aineId).`,
        })
      }
      const palkkiTuonti = String(body.palkki ?? '').trim()
      const kurssi = new Kurssi({
        nimi: body.nimi,
        aste: body.aste || 'lukio',
        luokka: Array.isArray(body.luokka) ? body.luokka : [],
        vvt: body.vvt != null ? String(body.vvt) : '',
        opiskelijat: body.opiskelijat != null ? String(body.opiskelijat) : '',
        opettaja: Array.isArray(body.opettaja) ? body.opettaja.map(String) : [],
        palkki: palkkiTuonti || null,
        opetus: sanitizeOpetusInput(body.opetus),
        lukuvuosiId: aktiivinenVuosi._id,
        kouluId: request.kouluId,
        vvtRyhmaId: body.vvtRyhmaId && String(body.vvtRyhmaId).trim()
          ? String(body.vvtRyhmaId).trim()
          : null,
        aineId,
      })
      await kurssi.save()
      luotu += 1
    }
    invalidateKurssiCache()
    emitKurssitPaivitetty(request)
    response.status(201).json({ luotu, yhteensa: rivit.length })
  } catch (error) {
    next(error)
  }
})

/** Poistaa kaikki koulun kurssit aktiiviselta lukuvuodelta (tuonnin "korvaa kaikki"). */
kurssitRouter.delete(
  '/koulu-kaikki',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  blockIfRyhmatMuokkausEiSallittu,
  async (request, response, next) => {
    try {
      if (!request.kouluId) {
        return response.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const { effective: aktiivinenVuosi } = await getEffectiveLukuvuosiForRequest(request)
      if (!aktiivinenVuosi) {
        return response.status(500).json({ error: 'Ei aktiivista lukuvuotta' })
      }
      const result = await Kurssi.deleteMany({
        kouluId: request.kouluId,
        lukuvuosiId: aktiivinenVuosi._id,
      })
      invalidateKurssiCache()
      emitKurssitPaivitetty(request)
      response.json({ poistettu: result.deletedCount })
    } catch (error) {
      next(error)
    }
  }
)

/**
 * Kopioi kurssit lukuvuodelta toiselle.
 * Body: {
 *   lahdeLukuvuosiId, kohdeLukuvuosiId,
 *   asteet: ['yläkoulu'|'lukio'|'alakoulu'],
 *   tila: 'identtinen'|'opettajat_siirtyvat',
 *   korvaaOlemassa?: boolean,
 *   dryRun?: boolean
 * }
 */
kurssitRouter.post(
  '/kopioi-lukuvuosi',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  async (request, response, next) => {
    try {
      if (!request.kouluId) {
        return response.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }

      const lahdeId = request.body?.lahdeLukuvuosiId
      const kohdeId = request.body?.kohdeLukuvuosiId
      const tila = String(request.body?.tila || 'identtinen').trim()
      const dryRun = Boolean(request.body?.dryRun)
      const korvaaOlemassa = Boolean(request.body?.korvaaOlemassa)

      if (!lahdeId || !mongoose.Types.ObjectId.isValid(lahdeId)) {
        return response.status(400).json({ error: 'lahdeLukuvuosiId puuttuu tai on virheellinen.' })
      }
      if (!kohdeId || !mongoose.Types.ObjectId.isValid(kohdeId)) {
        return response.status(400).json({ error: 'kohdeLukuvuosiId puuttuu tai on virheellinen.' })
      }
      if (String(lahdeId) === String(kohdeId)) {
        return response.status(400).json({ error: 'Lähde- ja kohdelukuvuosi eivät voi olla samat.' })
      }
      if (tila !== 'identtinen' && tila !== 'opettajat_siirtyvat') {
        return response.status(400).json({ error: 'tila: identtinen tai opettajat_siirtyvat.' })
      }

      let asteet = request.body?.asteet
      if (!Array.isArray(asteet) || asteet.length === 0) {
        asteet = [...ASTEET]
      }
      asteet = asteet.map(normalisoiAste).filter((a) => ASTEET.includes(a))
      if (asteet.length === 0) {
        return response.status(400).json({ error: 'Valitse vähintään yksi aste.' })
      }

      const [lahdeLv, kohdeLv] = await Promise.all([
        Lukuvuosi.findById(lahdeId).lean(),
        Lukuvuosi.findById(kohdeId).lean(),
      ])
      if (!lahdeLv || String(lahdeLv.kouluId) !== String(request.kouluId)) {
        return response.status(404).json({ error: 'Lähdelukuvuotta ei löytynyt.' })
      }
      if (!kohdeLv || String(kohdeLv.kouluId) !== String(request.kouluId)) {
        return response.status(404).json({ error: 'Kohdelukuvuotta ei löytynyt.' })
      }

      const asteSet = new Set(asteet)
      const kuuluuValittuun = (k) => asteSet.has(normalisoiAste(k.aste))

      const [lahdeKaikki, kohdeKaikki] = await Promise.all([
        Kurssi.find({ kouluId: request.kouluId, lukuvuosiId: lahdeLv._id }).lean(),
        Kurssi.find({ kouluId: request.kouluId, lukuvuosiId: kohdeLv._id }).select('_id aste').lean(),
      ])
      const lahdeKurssit = lahdeKaikki.filter(kuuluuValittuun)
      const kohdeOlemassaIds = kohdeKaikki.filter(kuuluuValittuun).map((k) => k._id)
      const kohdeOlemassa = kohdeOlemassaIds.length

      if (kohdeOlemassa > 0 && !korvaaOlemassa && !dryRun) {
        return response.status(409).json({
          error:
            `Kohdelukuvuodella on jo ${kohdeOlemassa} kurssia valituilla asteilla. ` +
            'Valitse korvaaOlemassa tai eri aste.',
          olemassa: kohdeOlemassa,
        })
      }

      let tulos
      try {
        tulos = rakennaKopiointi({
          lahdeKurssit,
          asteet,
          tila,
          kohdeKouluId: request.kouluId,
          kohdeLukuvuosiId: kohdeLv._id,
        })
      } catch (err) {
        return response.status(400).json({ error: err.message || 'Kopiointi epäonnistui.' })
      }

      if (dryRun) {
        return response.json({
          dryRun: true,
          lahde: { id: String(lahdeLv._id), name: lahdeLv.name },
          kohde: { id: String(kohdeLv._id), name: kohdeLv.name },
          tila,
          asteet,
          olemassaKohteessa: kohdeOlemassa,
          luotava: tulos.docs.length,
          yhteenveto: tulos.yhteenveto,
          siirrot: tulos.siirrot,
          varoitukset: tulos.varoitukset,
        })
      }

      let poistettu = 0
      if (korvaaOlemassa && kohdeOlemassaIds.length > 0) {
        const del = await Kurssi.deleteMany({ _id: { $in: kohdeOlemassaIds } })
        poistettu = del.deletedCount || 0
      }

      if (tulos.docs.length > 0) {
        await Kurssi.insertMany(tulos.docs, { ordered: false })
      }

      invalidateKurssiCache()
      emitKurssitPaivitetty(request)

      return response.status(201).json({
        dryRun: false,
        lahde: { id: String(lahdeLv._id), name: lahdeLv.name },
        kohde: { id: String(kohdeLv._id), name: kohdeLv.name },
        tila,
        asteet,
        poistettu,
        luotu: tulos.docs.length,
        yhteenveto: tulos.yhteenveto,
        siirrot: tulos.siirrot,
        varoitukset: tulos.varoitukset,
      })
    } catch (error) {
      next(error)
    }
  }
)

kurssitRouter.post('/kurre-vienti', requireKouluHallinta, requireKouluEiPoistettu, blockIfRyhmatMuokkausEiSallittu, async (request, response, next) => {
  try {
    if (!request.kouluId) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const include = {
      type2: request.body?.include?.type2 !== false,
      type4: request.body?.include?.type4 !== false,
      type8: request.body?.include?.type8 !== false,
    }
    const { effective: aktiivinenVuosi } = await getEffectiveLukuvuosiForRequest(request)
    if (!aktiivinenVuosi) {
      return response.status(500).json({ error: 'Ei aktiivista lukuvuotta' })
    }
    const kurssit = await Kurssi.find({
      kouluId: request.kouluId,
      lukuvuosiId: aktiivinenVuosi._id,
    })
      .populate({ path: 'aineId', strictPopulate: false })
      .lean()
    const opettajat = opettajatFromKurssit(kurssit)

    const validointi = validateExportData(kurssit, opettajat)
    const csv = buildKurreCsv({ kurssit, opettajat, include })
    const kouluSlug = String(request.user?.koulu?.nimi || 'koulu')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
    const pvm = new Date().toISOString().slice(0, 10)
    const filename = `kurre-vienti-${kouluSlug || 'koulu'}-${pvm}.csv`

    return response.json({
      filename,
      csv,
      mappingVersion: KURRE_EXPORT_MAPPING_VERSION,
      include,
      summary: {
        kurssit: kurssit.length,
        opettajat: opettajat.length,
        rivit: csv ? csv.split(/\r?\n/).length : 0,
      },
      validointi,
      unsupported: UNSUPPORTED_EXPORT_ITEMS,
    })
  } catch (error) {
    next(error)
  }
})

kurssitRouter.get('/:id', async (request, response, next) => {
  const kurssi = await Kurssi
    .findById(request.params.id)
    .populate({ path: 'aineId', strictPopulate: false })
    .lean()
  if (kurssi) {
    response.json(kurssi)
  } else {
    response.status(404).end()
  }
})

kurssitRouter.delete('/:id', requireKouluEiPoistettu, blockIfRyhmatMuokkausEiSallittu, async (request, response, next) => {
  await Kurssi.findByIdAndDelete(request.params.id)
  invalidateKurssiCache()

  emitKurssitPaivitetty(request)

  response.status(204).end()
})

kurssitRouter.post('/', requireKouluEiPoistettu, blockIfRyhmatMuokkausEiSallittu, async (request, response, next) => {
  const body = request.body

  if (!body.nimi) {
    return next(new Error('kurssin nimi puuttuu'))
  }
  if (!request.kouluId) {
    return response.status(400).json({
      error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).'
    })
  }
  const { effective: aktiivinenVuosi } = await getEffectiveLukuvuosiForRequest(request)
  if (!aktiivinenVuosi) {
    return response.status(500).json({ error: 'Ei aktiivista lukuvuotta' })
  }
  const aineId = parseRequiredAineId(body.aineId)
  if (!aineId) {
    return response.status(400).json({ error: 'Kurssilta puuttuu oppiaine (aineId).' })
  }
  const { opettaja: opFromBody, opettajaRyppaat: ryFromBody } = sanitizeOpettajaJaRyppaat(
    body.opettaja,
    body.opettajaRyppaat
  )
  const kurssi = new Kurssi({
    nimi: body.nimi,
    aste: body.aste,
    luokka: body.luokka,
    vvt: body.vvt,
    opiskelijat: body.opiskelijat,
    opettaja: opFromBody,
    opettajaRyppaat: ryFromBody,
    opetus: sanitizeOpetusInput(body.opetus),
    lukuvuosiId: aktiivinenVuosi._id,
    kouluId: request.kouluId,
    vvtRyhmaId: body.vvtRyhmaId && String(body.vvtRyhmaId).trim()
      ? String(body.vvtRyhmaId).trim()
      : null,
    aineId,
  })
  const savedKurssi = await kurssi.save()
  invalidateKurssiCache()
  emitKurssitPaivitetty(request)
  response.status(201).json(savedKurssi)
})


/** Erätallennus: päivittää useita kursseja yhdellä pyynnöllä ja emittoi socketin kerran. */
kurssitRouter.patch('/era', requireKouluHallinta, requireKouluEiPoistettu, blockIfRyhmatMuokkausEiSallittu, async (request, response, next) => {
  try {
    const lista = request.body?.kurssit
    if (!Array.isArray(lista) || lista.length === 0) {
      return response.status(400).json({ error: 'kurssit-taulukko puuttuu tai on tyhjä' })
    }
    if (lista.length > 300) {
      return response.status(400).json({ error: 'Liian monta kurssia yhdellä kertaa (max 300).' })
    }

    const tallennetut = []
    const virheet = []

    for (const item of lista) {
      const id = item?.id || item?._id
      if (!id) {
        virheet.push({ id: null, error: 'id puuttuu' })
        continue
      }

      try {
        const kurssi = await Kurssi.findById(id)
        if (!kurssi) {
          virheet.push({ id: String(id), error: 'Kurssia ei löydy' })
          continue
        }
        if (
          request.kouluId &&
          kurssi.kouluId &&
          kurssi.kouluId.toString() !== request.kouluId.toString()
        ) {
          virheet.push({ id: String(id), nimi: kurssi.nimi, error: 'kurssi kuuluu toiselle koululle' })
          continue
        }
        if (item.__v !== undefined && item.__v !== kurssi.__v) {
          virheet.push({
            id: String(id),
            nimi: kurssi.nimi,
            error: 'Kurssia on muokattu toisaalla. Päivitä sivu.',
          })
          continue
        }
        if (item.opetus === undefined) {
          virheet.push({ id: String(id), nimi: kurssi.nimi, error: 'opetus puuttuu' })
          continue
        }
        if (!Array.isArray(item.opetus)) {
          virheet.push({ id: String(id), nimi: kurssi.nimi, error: 'opetus pitää olla taulukko' })
          continue
        }

        kurssi.opetus = sanitizeOpetusInput(item.opetus)
        const saved = await kurssi.save()
        tallennetut.push({ id: String(saved._id), nimi: saved.nimi, __v: saved.__v })
      } catch (error) {
        virheet.push({
          id: String(id),
          error: error.message || 'Tallennus epäonnistui.',
        })
      }
    }

    invalidateKurssiCache()
    response.json({ tallennetut, virheet })
    // Emitoi vasta kun HTTP-vastaus on lähtenyt — estää localhost/Vite-proxyssa
    // tilanteen, jossa clientin socket-GET jää odottamaan kesken olevan PATCH:n kanssa.
    if (tallennetut.length > 0) {
      setImmediate(() => emitKurssitPaivitetty(request))
    }
  } catch (error) {
    next(error)
  }
})

kurssitRouter.put('/:id', requireKouluEiPoistettu, blockIfRyhmatMuokkausEiSallittu, async (request, response, next) => {
  try {
    const body = request.body

    const kurssi = await Kurssi.findById(request.params.id)

    if (!kurssi) {
      return response.status(404).end()
    }
    if (body.__v !== kurssi.__v) {
      return response.status(409).json({
        error: 'Kurssia on muokattu toisaalla. Päivitä sivu.'
      })
    }

    const ennen = {
      nimi: kurssi.nimi,
      vvt: kurssi.vvt,
      opettaja: [...(kurssi.opettaja || [])],
      eiTyomaaraan: Boolean(kurssi.eiTyomaaraan),
      kouluId: kurssi.kouluId,
      lukuvuosiId: kurssi.lukuvuosiId,
    }

    kurssi.nimi = body.nimi
    kurssi.aste = body.aste
    kurssi.luokka = body.luokka
    kurssi.vvt = body.vvt
    kurssi.opiskelijat = body.opiskelijat
    const { opettaja: opPut, opettajaRyppaat: ryPut } = sanitizeOpettajaJaRyppaat(
      body.opettaja,
      body.opettajaRyppaat
    )
    kurssi.opettaja = opPut
    kurssi.opettajaRyppaat = ryPut
    kurssi.opetus = sanitizeOpetusInput(body.opetus)
    if (body.aineId !== undefined) {
      const aineId = parseRequiredAineId(body.aineId)
      if (!aineId) {
        return response.status(400).json({
          error: 'Kurssilta puuttuu oppiaine (aineId).',
        })
      }
      kurssi.aineId = aineId
    }
    if (body.vvtRyhmaId !== undefined) {
      kurssi.vvtRyhmaId = body.vvtRyhmaId && String(body.vvtRyhmaId).trim()
        ? String(body.vvtRyhmaId).trim()
        : null
    }
    if (body.eiTyomaaraan !== undefined) {
      kurssi.eiTyomaaraan = Boolean(body.eiTyomaaraan)
    }

    const savedKurssi = await kurssi.save()
    await kirjaaKurssiTyomaaraMuutokset(request, {
      ennen,
      jalkeen: savedKurssi,
    })
    invalidateKurssiCache()

    // 🔥 LISÄÄ TÄMÄ
    emitKurssitPaivitetty(request)
    response.json(savedKurssi)

  } catch (error) {
    next(error)
  }
})

const onKouluHallinta = (user) =>
  user?.rooli === 'superadmin' ||
  user?.rooli === 'school_admin' ||
  user?.admin === true

const TEACHER_PATCH_KENTAT = new Set(['vvtRyhmaId', 'eiTyomaaraan'])

/** PATCH: hallinta saa täyden muokkauksen; opettaja vain vvtRyhmaId/eiTyomaaraan kun tehtävämuokkaus on päällä. */
kurssitRouter.patch('/:id', requireKouluEiPoistettu, async (request, response, next) => {
  const body = request.body || {}
  const bodyKeys = Object.keys(body).filter((k) => k !== '__v')
  const onlyTeacherAllowed =
    bodyKeys.length > 0 && bodyKeys.every((k) => TEACHER_PATCH_KENTAT.has(k))
  const hallinta = onKouluHallinta(request.user)

  const ajaPatch = async () => {
    try {
      const kurssi = await Kurssi.findById(request.params.id)

      if (!kurssi) {
        return response.status(404).end()
      }
      if (
        request.kouluId &&
        kurssi.kouluId &&
        kurssi.kouluId.toString() !== request.kouluId.toString()
      ) {
        return response.status(403).json({ error: 'kurssi kuuluu toiselle koululle' })
      }
      if (body.__v !== undefined && body.__v !== kurssi.__v) {
        return response.status(409).json({
          error: 'Kurssia on muokattu toisaalla. Päivitä sivu.',
        })
      }

      const ennen = {
        nimi: kurssi.nimi,
        vvt: kurssi.vvt,
        opettaja: [...(kurssi.opettaja || [])],
        eiTyomaaraan: Boolean(kurssi.eiTyomaaraan),
        kouluId: kurssi.kouluId,
        lukuvuosiId: kurssi.lukuvuosiId,
      }

      if (hallinta) {
        if (body.opetus !== undefined) {
          if (!Array.isArray(body.opetus)) {
            return response.status(400).json({ error: 'opetus pitää olla taulukko' })
          }
          kurssi.opetus = sanitizeOpetusInput(body.opetus)
        }
        if (body.luokka !== undefined) {
          if (!Array.isArray(body.luokka)) {
            return response.status(400).json({ error: 'luokka pitää olla taulukko' })
          }
          kurssi.luokka = body.luokka
            .map((x) => String(x ?? '').trim())
            .filter(Boolean)
        }
        if (body.palkki !== undefined) {
          const p = String(body.palkki ?? '').trim()
          kurssi.palkki = p || null
        }
        if (body.opettaja !== undefined || body.opettajaRyppaat !== undefined) {
          const flatSrc = body.opettaja !== undefined ? body.opettaja : kurssi.opettaja
          const rySrc = body.opettajaRyppaat !== undefined ? body.opettajaRyppaat : undefined
          const { opettaja: opPatch, opettajaRyppaat: ryPatch } = sanitizeOpettajaJaRyppaat(
            flatSrc,
            rySrc
          )
          kurssi.opettaja = opPatch
          kurssi.opettajaRyppaat = ryPatch
        }
      }

      if (body.vvtRyhmaId !== undefined) {
        kurssi.vvtRyhmaId = body.vvtRyhmaId && String(body.vvtRyhmaId).trim()
          ? String(body.vvtRyhmaId).trim()
          : null
      }
      if (body.eiTyomaaraan !== undefined) {
        kurssi.eiTyomaaraan = Boolean(body.eiTyomaaraan)
      }

      const savedKurssi = await kurssi.save()
      await kirjaaKurssiTyomaaraMuutokset(request, {
        ennen,
        jalkeen: savedKurssi,
      })
      invalidateKurssiCache()
      emitKurssitPaivitetty(request)
      response.json(savedKurssi)
    } catch (error) {
      next(error)
    }
  }

  if (hallinta) {
    return blockIfRyhmatMuokkausEiSallittu(request, response, (err) => {
      if (err) return next(err)
      return ajaPatch()
    })
  }

  if (!onlyTeacherAllowed) {
    return response.status(403).json({ error: 'vain koulun hallinto' })
  }

  return blockIfTehtavatMuokkausEiSallittu(request, response, (err) => {
    if (err) return next(err)
    return ajaPatch()
  })
})

module.exports = kurssitRouter

