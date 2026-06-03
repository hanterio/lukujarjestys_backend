const kouluRouter = require('express').Router()
const jwt = require('jsonwebtoken')
const Kayttaja = require('../models/kayttaja')
const Koulu = require('../models/koulu')
const Lukuvuosi = require('../models/lukuvuosi')
const mongoose = require('mongoose')
const config = require('../utils/config')
const { generateUniqueAktivointitunnus } = require('../utils/kouluTrial')
const middleware = require('../utils/middleware')
const { poistaKokeilukouluJaData } = require('../utils/poistaKokeilukoulu')
const { kouluObjectIdKayttajasta } = require('../utils/kouluRequest')
const { getAktiivinenLukuvuosiForKoulu } = require('../utils/resolveAktiivinenLukuvuosi')
const { getEffectiveLukuvuosiForRequest } = require('../utils/effectiveLukuvuosi')
const logger = require('../utils/logger')
const { normalizeOpetunnus, findOpetunnusConflict } = require('../utils/opetunnus')
const { suoritaKayttajaTuonti, lahetaKutsuKayttajalle } = require('../utils/tuontiKayttajat')
const viikonpaivat = ['ma', 'ti', 'ke', 'to', 'pe']

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

const normalizeAikatauluProfiili = (raw) => {
  const normAste = (asteRaw) => {
    const paivatIn = Array.isArray(asteRaw?.paivat) ? asteRaw.paivat : []
    return {
      paivat: paivatIn
        .filter((p) => viikonpaivat.includes(String(p?.paiva || '')))
        .map((p) => ({
          paiva: p.paiva,
          slotit: (Array.isArray(p.slotit) ? p.slotit : [])
            .filter((s) => Number.isFinite(Number(s?.slot)))
            .map((s) => ({
              slot: Math.max(1, Math.floor(Number(s.slot))),
              alkaa: String(s.alkaa || '').trim(),
              loppuu: String(s.loppuu || '').trim(),
              optimize: s.optimize !== false
            }))
            .filter((s) => HHMM_RE.test(s.alkaa) && HHMM_RE.test(s.loppuu))
            .sort((a, b) => a.slot - b.slot)
        }))
        .sort((a, b) => viikonpaivat.indexOf(a.paiva) - viikonpaivat.indexOf(b.paiva))
    }
  }
  return {
    alakoulu: normAste(raw?.alakoulu),
    ylakoulu: normAste(raw?.ylakoulu),
    lukio: normAste(raw?.lukio)
  }
}

kouluRouter.get('/me', async (request, response) => {
  const u = request.user
  let k = u.koulu
  const kid = kouluObjectIdKayttajasta(u)
  if (!k && request.kouluId) {
    k = await Koulu.findById(request.kouluId).lean()
  }
  if (kid && (!k || k.tila == null)) {
    k = await Koulu.findById(kid).lean()
  }
  const kouluData = k
    ? {
        _id: k._id,
        nimi: k.nimi,
        tila: k.tila,
        kurssitMuokkausLukittu: !!k.kurssitMuokkausLukittu,
        ...(k.tila === 'aktiivinen' && k.aktivointitunnus
          ? { aktivointitunnus: k.aktivointitunnus }
          : {})
      }
    : null
  const kouluPoistettu = !!(k && k.tila === 'poistettu')

  let aktiivinenLukuvuosi = null
  const kouluRefId = request.kouluId || kid || (k && k._id)
  if (kouluRefId) {
    const lv = await getAktiivinenLukuvuosiForKoulu(kouluRefId)
    if (lv) {
      aktiivinenLukuvuosi = {
        _id: lv._id,
        name: lv.name,
        status: lv.status,
      }
    }
  }

  /** Vain jos esikatselu eroaa julkaistusta (sama id = ei erillistä kenttää). */
  let esikatseluLukuvuosi = null
  const eff = await getEffectiveLukuvuosiForRequest(request)
  if (
    eff.esikatselu &&
    eff.effective &&
    aktiivinenLukuvuosi &&
    eff.effective._id.toString() !== aktiivinenLukuvuosi._id.toString()
  ) {
    esikatseluLukuvuosi = {
      _id: eff.effective._id,
      name: eff.effective.name,
      status: eff.effective.status,
    }
  }

  response.json({
    koulu: kouluData,
    rooli: u.rooli,
    needsLiity: u.rooli === 'teacher' && !u.koulu,
    needsKouluAktivointi: u.rooli === 'school_admin' && k && k.tila === 'kokeilu',
    kouluPoistettu,
    kurssitMuokkausLukittu: !!k?.kurssitMuokkausLukittu,
    /** Koululle julkaistu lukuvuosi (opettajat näkevät tämän). */
    aktiivinenLukuvuosi,
    /** Kun hallinta käyttää esikatselua, eri kuin aktiivinenLukuvuosi. */
    esikatseluLukuvuosi,
  })
})

/** Kurssit-välilehden opettajamuokkauksen lukitus (school_admin / superadmin valitulle koululle). */
kouluRouter.patch(
  '/kurssit-lukittu',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const lukittu = request.body?.lukittu
    if (typeof lukittu !== 'boolean') {
      return response.status(400).json({ error: 'Boolean-kenttä "lukittu" vaaditaan.' })
    }
    const paivitetty = await Koulu.findByIdAndUpdate(
      kid,
      { kurssitMuokkausLukittu: lukittu },
      { new: true, runValidators: true },
    ).lean()
    if (!paivitetty) {
      return response.status(404).json({ error: 'Koulua ei löytynyt.' })
    }
    return response.json({ kurssitMuokkausLukittu: !!paivitetty.kurssitMuokkausLukittu })
  },
)

kouluRouter.post('/aktivoi', middleware.requireKouluEiPoistettu, async (request, response) => {
  const u = request.user
  if (!u.rooli || u.rooli !== 'school_admin') {
    return response.status(403).json({ error: 'vain koulun ylläpitäjä' })
  }
  const trialId = kouluObjectIdKayttajasta(u)
  if (!trialId) {
    return response.status(400).json({ error: 'Koulua ei ole tiedossa' })
  }
  const nimi = (request.body.nimi || '').trim()
  if (!nimi) {
    return response.status(400).json({ error: 'Koulun nimi puuttuu' })
  }
  const k = await Koulu.findById(trialId)
  if (!k || k.tila !== 'kokeilu') {
    return response.status(400).json({ error: 'koulu ei ole kokeilutilassa' })
  }
  const aktivointitunnus = await generateUniqueAktivointitunnus()
  k.nimi = nimi
  k.tila = 'aktiivinen'
  k.aktivointitunnus = aktivointitunnus
  await k.save()
  response.json({
    aktivointitunnus,
    koulu: { _id: k._id, nimi: k.nimi, tila: k.tila }
  })
})

kouluRouter.post('/liity', async (request, response) => {
  const u = request.user
  if (!u.rooli) {
    return response.status(400).json({ error: 'Kayttaja-tili vaaditaan' })
  }
  if (u.koulu) {
    return response.status(400).json({ error: 'Olet jo liitetty kouluun' })
  }
  const raw = (request.body.tunnus || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  if (raw.length !== 6) {
    return response.status(400).json({ error: 'Aktivointitunnus on 6 merkkiä' })
  }
  const k = await Koulu.findOne({ aktivointitunnus: raw, tila: 'aktiivinen' })
  if (!k) {
    return response.status(400).json({ error: 'Virheellinen aktivointitunnus' })
  }
  const kayttaja = await Kayttaja.findById(u._id)
  if (!kayttaja) {
    return response.status(401).json({ error: 'käyttäjä ei löydy' })
  }
  if (kayttaja.koulu) {
    return response.status(400).json({ error: 'Olet jo liitetty kouluun' })
  }
  kayttaja.koulu = k._id
  kayttaja.rooli = 'teacher'
  await kayttaja.save()

  const token = jwt.sign(
    {
      email: kayttaja.email,
      id: kayttaja._id,
      rooli: kayttaja.rooli,
      koulu: kayttaja.koulu
    },
    config.SECRET,
    { expiresIn: '8h' }
  )
  response.json({
    token,
    koulu: { _id: k._id, nimi: k.nimi, tila: k.tila }
  })
})

/**
 * Kokeilukoulun ylläpitäjä syöttää toisen (jo aktiivisen) koulun aktivointitunnuksen:
 * siirtyy opettajaksi kyseiseen kouluun; tyhjä kokeilukoulu ja sen tiedot poistetaan.
 */
kouluRouter.post('/liity-kokeilusta', middleware.requireKouluEiPoistettu, async (request, response) => {
  const u = request.user
  if (!u.rooli || u.rooli !== 'school_admin') {
    return response.status(403).json({ error: 'Toiminto on kokeilukoulun ylläpitäjälle' })
  }
  const trialId = kouluObjectIdKayttajasta(u)
  if (!trialId) {
    return response.status(400).json({ error: 'Koulua ei ole tiedossa' })
  }
  const kTrialCheck = await Koulu.findById(trialId).select('tila')
  if (!kTrialCheck || kTrialCheck.tila !== 'kokeilu') {
    return response.status(400).json({ error: 'Koulusi ei ole kokeilutilassa' })
  }
  const raw = (request.body.tunnus || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  if (raw.length !== 6) {
    return response.status(400).json({ error: 'Aktivointitunnus on 6 merkkiä' })
  }
  const kohde = await Koulu.findOne({ aktivointitunnus: raw, tila: 'aktiivinen' })
  if (!kohde) {
    return response.status(400).json({ error: 'Virheellinen aktivointitunnus' })
  }
  if (kohde._id.toString() === trialId.toString()) {
    return response.status(400).json({ error: 'Et voi liittyä omaan kokeilukouluusi tällä lomakkeella' })
  }
  const kayttaja = await Kayttaja.findById(u._id)
  if (!kayttaja) {
    return response.status(401).json({ error: 'käyttäjä ei löydy' })
  }
  const nykyinen = kayttaja.koulu?.toString()
  if (nykyinen !== trialId.toString()) {
    return response.status(400).json({ error: 'Koulun tila on muuttunut — päivitä sivu' })
  }
  const kokeiluKouluId = trialId

  kayttaja.koulu = kohde._id
  kayttaja.rooli = 'teacher'
  await kayttaja.save()

  let siivousEpäonnistui = false
  try {
    await poistaKokeilukouluJaData(kokeiluKouluId)
  } catch (err) {
    logger.error('liity-kokeilusta: kokeilukoulun poisto epäonnistui', err.message)
    siivousEpäonnistui = true
  }

  const token = jwt.sign(
    {
      email: kayttaja.email,
      id: kayttaja._id,
      rooli: kayttaja.rooli,
      koulu: kayttaja.koulu
    },
    config.SECRET,
    { expiresIn: '8h' }
  )
  response.json({
    token,
    koulu: { _id: kohde._id, nimi: kohde.nimi, tila: kohde.tila },
    ...(siivousEpäonnistui ? { siivousEpäonnistui: true } : {})
  })
})

/** Koulun Kayttaja-käyttäjät. school_admin, superadmin (koulu valittu) tai vanha Opettaja-admin (oletuskoulu). */
kouluRouter.get('/kayttajat', async (request, response) => {
  const u = request.user
  let kid = request.kouluId
  if (!u?.rooli) {
    if (u?.admin === true && kid) {
      // Vanha POST /api/login — sama oletuskoulu kuin middleware
    } else {
      return response.status(403).json({ error: 'Ei oikeuksia' })
    }
  } else if (u.rooli === 'school_admin') {
    kid = kouluObjectIdKayttajasta(u)
  } else if (u.rooli !== 'superadmin') {
    return response.status(403).json({ error: 'Ei oikeuksia' })
  }
  if (!kid) {
    return response.status(400).json({
      error: 'Koulu ei ole tiedossa. Superadmin: valitse koulu ylävalikosta.'
    })
  }

  const rivit = await Kayttaja.find({ koulu: kid })
    .select('email nimi rooli etunimi sukunimi luotu microsoftId opetunnus passwordHash')
    .sort({ luotu: 1 })
    .lean()

  const list = rivit.map((k) => ({
    _id: k._id,
    email: k.email,
    nimi: k.nimi,
    etunimi: k.etunimi,
    sukunimi: k.sukunimi,
    rooli: k.rooli,
    opetunnus: k.opetunnus || null,
    hasPassword: Boolean(k.passwordHash),
    luotu: k.luotu,
    kirjautuminen: k.microsoftId ? 'Microsoft' : (k.email ? 'Sähköposti' : '—')
  }))

  response.json(list)
})

/** Vaihda saman koulun käyttäjän rooli (teacher ↔ school_admin). Vähintään yksi ylläpitäjä. */
kouluRouter.patch(
  '/kayttajat/:kayttajaId/rooli',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Superadmin: valitse koulu ylävalikosta.',
      })
    }
    const rawId = request.params.kayttajaId
    if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
      return response.status(400).json({ error: 'Kelvollinen käyttäjätunniste vaaditaan' })
    }
    const uusiRooli = request.body?.rooli
    if (uusiRooli !== 'teacher' && uusiRooli !== 'school_admin') {
      return response.status(400).json({ error: 'rooli on oltava teacher tai school_admin' })
    }

    const kohde = await Kayttaja.findById(rawId)
    if (!kohde) {
      return response.status(404).json({ error: 'Käyttäjää ei löydy' })
    }
    if (String(kohde.koulu) !== String(kid)) {
      return response.status(403).json({ error: 'Käyttäjä ei kuulu valitulle koululle' })
    }
    if (kohde.rooli === 'superadmin') {
      return response.status(403).json({ error: 'Superadmin-roolia ei voi muuttaa tällä rajapinnalla' })
    }
    if (kohde.rooli !== 'teacher' && kohde.rooli !== 'school_admin') {
      return response.status(400).json({ error: 'Roolia ei voi muuttaa' })
    }

    if (kohde.rooli === 'school_admin' && uusiRooli === 'teacher') {
      const yllapitajia = await Kayttaja.countDocuments({
        koulu: kid,
        rooli: 'school_admin',
      })
      if (yllapitajia <= 1) {
        return response.status(400).json({
          error: 'Koululla pitää olla vähintään yksi ylläpitäjä',
        })
      }
    }

    kohde.rooli = uusiRooli
    await kohde.save()
    return response.json({ rooli: kohde.rooli })
  },
)

/** Aseta tai tyhjennä käyttäjän opetunnus (sama koulu). */
kouluRouter.patch(
  '/kayttajat/:kayttajaId/opetunnus',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Superadmin: valitse koulu ylävalikosta.',
      })
    }
    const rawId = request.params.kayttajaId
    if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
      return response.status(400).json({ error: 'Kelvollinen käyttäjätunniste vaaditaan' })
    }

    const parsed = normalizeOpetunnus(request.body?.opetunnus)
    if (!parsed.ok) {
      return response.status(400).json({ error: parsed.error })
    }

    const kohde = await Kayttaja.findById(rawId)
    if (!kohde) {
      return response.status(404).json({ error: 'Käyttäjää ei löydy' })
    }
    if (String(kohde.koulu) !== String(kid)) {
      return response.status(403).json({ error: 'Käyttäjä ei kuulu valitulle koululle' })
    }

    if (parsed.value) {
      const conflict = await findOpetunnusConflict(Kayttaja, kid, parsed.value, kohde._id)
      if (conflict) {
        return response.status(400).json({
          error: `Opetunnus on jo käytössä (${conflict.nimi || conflict.email || 'toinen käyttäjä'})`,
        })
      }
    }

    kohde.opetunnus = parsed.value
    await kohde.save()
    return response.json({ opetunnus: kohde.opetunnus || null })
  },
)

/**
 * Joukkotuonti CSV:stä (email + opetunnus; etunimi/sukunimi valinnaisia).
 * body: { csv: string, paivitaOlemassa?: boolean, lahetaKutsu?: boolean }
 */
/** Lähetä salasanan asetus -sähköposti yhdelle käyttäjälle (sama linkki kuin unohtunut salasana). */
kouluRouter.post(
  '/kayttajat/:kayttajaId/kutsu',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Superadmin: valitse koulu ylävalikosta.',
      })
    }
    const rawId = request.params.kayttajaId
    if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
      return response.status(400).json({ error: 'Kelvollinen käyttäjätunniste vaaditaan' })
    }
    const kohde = await Kayttaja.findById(rawId)
    if (!kohde) {
      return response.status(404).json({ error: 'Käyttäjää ei löydy' })
    }
    if (String(kohde.koulu) !== String(kid)) {
      return response.status(403).json({ error: 'Käyttäjä ei kuulu valitulle koululle' })
    }
    if (!kohde.email) {
      return response.status(400).json({ error: 'Käyttäjällä ei ole sähköpostia' })
    }
    const lahetetty = await lahetaKutsuKayttajalle(kohde)
    if (!lahetetty) {
      return response.status(503).json({
        error: 'Sähköpostia ei voitu lähettää (tarkista RESEND-asetukset; linkki voi olla palvelimen lokissa)',
      })
    }
    return response.json({ lahetetty: true, email: kohde.email })
  },
)

/** Lähetä kutsu kaikille valitun koulun käyttäjille, joilla ei ole salasanaa. */
kouluRouter.post(
  '/kayttajat/kutsu-ilman-salasanaa',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Superadmin: valitse koulu ylävalikosta.',
      })
    }
    const kayttajat = await Kayttaja.find({
      koulu: kid,
      email: { $exists: true, $ne: '' },
      $or: [{ passwordHash: { $exists: false } }, { passwordHash: null }],
    })
    let lahetetty = 0
    let epaonnistui = 0
    for (const k of kayttajat) {
      const ok = await lahetaKutsuKayttajalle(k)
      if (ok) lahetetty += 1
      else epaonnistui += 1
    }
    return response.json({
      yhteensa: kayttajat.length,
      lahetetty,
      epaonnistui,
    })
  },
)

kouluRouter.post(
  '/kayttajat/tuonti',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Superadmin: valitse koulu ylävalikosta.',
      })
    }
    const csv = request.body?.csv
    if (!csv || typeof csv !== 'string' || !csv.trim()) {
      return response.status(400).json({ error: 'csv-kenttä vaaditaan (UTF-8, erotin ;)' })
    }

    const paivitaOlemassa = request.body?.paivitaOlemassa !== false
    const lahetaKutsu = request.body?.lahetaKutsu === true

    const result = await suoritaKayttajaTuonti({
      csvText: csv,
      kouluId: kid,
      paivitaOlemassa,
      lahetaKutsu,
    })

    if (!result.ok) {
      return response.status(400).json({ error: result.error })
    }

    return response.json({
      yhteenveto: result.yhteenveto,
      rivit: result.rivit,
    })
  },
)

/**
 * Aseta koulun aktiivinen lukuvuosi (kurssit, tuonti, raportit).
 * Superadmin: valittu koulu otsakkeesta (request.kouluId).
 */
kouluRouter.patch(
  '/aktiivinen-lukuvuosi',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response, next) => {
    try {
      const kid = request.kouluId
      if (!kid) {
        return response.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const raw = request.body.lukuvuosiId
      if (!raw || !mongoose.Types.ObjectId.isValid(raw)) {
        return response.status(400).json({ error: 'Kelvollinen lukuvuosiId vaaditaan' })
      }
      const lv = await Lukuvuosi.findById(raw).lean()
      if (!lv) {
        return response.status(404).json({ error: 'Lukuvuotta ei löydy' })
      }
      if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
        return response.status(400).json({
          error: 'Lukuvuosi ei kuulu valitulle koululle.',
        })
      }
      await Koulu.findByIdAndUpdate(kid, { aktiivinenLukuvuosiId: lv._id })
      response.json({
        aktiivinenLukuvuosi: {
          _id: lv._id,
          name: lv.name,
          status: lv.status,
        },
      })
    } catch (error) {
      next(error)
    }
  }
)

kouluRouter.get(
  '/aikataulu-profiili',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const koulu = await Koulu.findById(kid).select('aikatauluProfiili').lean()
    return response.json(
      koulu?.aikatauluProfiili || {
        alakoulu: { paivat: [] },
        ylakoulu: { paivat: [] },
        lukio: { paivat: [] }
      }
    )
  }
)

kouluRouter.patch(
  '/aikataulu-profiili',
  middleware.requireKouluHallinta,
  middleware.requireKouluEiPoistettu,
  async (request, response) => {
    const kid = request.kouluId
    if (!kid) {
      return response.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const profiili = normalizeAikatauluProfiili(request.body || {})
    const paivitetty = await Koulu.findByIdAndUpdate(
      kid,
      { aikatauluProfiili: profiili },
      { new: true, runValidators: true }
    ).select('aikatauluProfiili').lean()
    return response.json(paivitetty?.aikatauluProfiili || profiili)
  }
)

module.exports = kouluRouter
