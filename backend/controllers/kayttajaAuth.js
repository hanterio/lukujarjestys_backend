const crypto = require('crypto')
const router = require('express').Router()
const bcrypt = require('bcrypt')
const jwt = require('jsonwebtoken')
const Kayttaja = require('../models/kayttaja')
const Koulu = require('../models/koulu')
const config = require('../utils/config')
const logger = require('../utils/logger')
const { generateUniqueTrialNimi } = require('../utils/kouluTrial')
const { lahetaSalasananNollaus } = require('../utils/sendResetEmail')
const middleware = require('../utils/middleware')
const { normalizeOpetunnus, findOpetunnusConflict } = require('../utils/opetunnus')
const { findKayttajaOpetunnusKirjautuminen } = require('../utils/opetunnusKirjautuminen')
const { kouluObjectIdKayttajasta } = require('../utils/kouluRequest')

const SALT_ROUNDS = 10

function signKayttajaToken (kayttaja) {
  return jwt.sign(
    {
      email: kayttaja.email,
      id: kayttaja._id,
      rooli: kayttaja.rooli,
      koulu: kayttaja.koulu
    },
    config.SECRET,
    { expiresIn: '8h' }
  )
}

/**
 * Rekisteröityminen sähköpostilla. Valinnainen aktivointitunnus: oikea → teacher + koulu;
 * tyhjä tai väärä → kokeilukoulu + school_admin.
 */
router.post('/rekisteroidy', async (req, res) => {
  const {
    etunimi,
    sukunimi,
    email,
    emailVahvistus,
    password,
    aktivointitunnus,
    ehdotHyvaksytty
  } = req.body

  if (!ehdotHyvaksytty) {
    return res.status(400).json({ error: 'Käyttöehdot ja tietosuoja on hyväksyttävä' })
  }

  const etu = (etunimi || '').trim()
  const suku = (sukunimi || '').trim()
  const em = (email || '').trim().toLowerCase()
  const emV = (emailVahvistus || '').trim().toLowerCase()

  if (!etu || !suku) {
    return res.status(400).json({ error: 'Etunimi ja sukunimi vaaditaan' })
  }
  if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
    return res.status(400).json({ error: 'Kelvollinen sähköposti vaaditaan' })
  }
  if (em !== emV) {
    return res.status(400).json({ error: 'Sähköpostiosoitteet eivät täsmää' })
  }
  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: 'Salasanan on oltava vähintään 8 merkkiä' })
  }

  const existing = await Kayttaja.findOne({ email: em })
  if (existing) {
    return res.status(400).json({ error: 'Tällä sähköpostilla on jo tili' })
  }

  const nimi = `${etu} ${suku}`.trim()
  const raw = (aktivointitunnus || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')

  let kouluId
  let rooli

  if (raw.length === 6) {
    const k = await Koulu.findOne({ aktivointitunnus: raw, tila: 'aktiivinen' })
    if (k) {
      kouluId = k._id
      rooli = 'teacher'
    }
  }

  if (!kouluId) {
    const trialNimi = await generateUniqueTrialNimi()
    const koulu = await Koulu.create({
      nimi: trialNimi,
      tila: 'kokeilu',
      kokeiluLoppuu: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    })
    kouluId = koulu._id
    rooli = 'school_admin'
  }

  const passwordHash = await bcrypt.hash(String(password), SALT_ROUNDS)

  const kayttaja = await Kayttaja.create({
    email: em,
    etunimi: etu,
    sukunimi: suku,
    nimi,
    rooli,
    koulu: kouluId,
    passwordHash
  })

  const token = signKayttajaToken(kayttaja)
  res.status(201).json({
    token,
    nimi: kayttaja.nimi,
    rooli: kayttaja.rooli,
    kayttajaId: String(kayttaja._id),
    email: kayttaja.email,
    opetunnus: kayttaja.opetunnus || undefined,
  })
})

router.post('/kirjaudu', async (req, res) => {
  const rawTunnus = String(req.body.email ?? req.body.tunnus ?? '').trim()
  const password = req.body.password

  if (!rawTunnus || password === null || password === undefined || String(password) === '') {
    return res.status(400).json({ error: 'Tunnus ja salasana vaaditaan' })
  }

  let kayttaja
  if (rawTunnus.includes('@')) {
    const email = rawTunnus.toLowerCase()
    kayttaja = await Kayttaja.findOne({ email })
  } else {
    kayttaja = await findKayttajaOpetunnusKirjautuminen(rawTunnus)
    if (!kayttaja) {
      return res.status(401).json({
        error: 'Väärä opetunnus tai salasana. Muilla kouluilla kirjaudutaan sähköpostilla.',
      })
    }
  }

  if (!kayttaja || !kayttaja.passwordHash) {
    return res.status(401).json({
      error: rawTunnus.includes('@')
        ? 'Väärä sähköposti tai salasana'
        : 'Väärä opetunnus tai salasana',
    })
  }

  const ok = await bcrypt.compare(String(password), kayttaja.passwordHash)
  if (!ok) {
    return res.status(401).json({
      error: rawTunnus.includes('@')
        ? 'Väärä sähköposti tai salasana'
        : 'Väärä opetunnus tai salasana',
    })
  }

  const token = signKayttajaToken(kayttaja)
  res.json({
    token,
    nimi: kayttaja.nimi,
    rooli: kayttaja.rooli,
    kayttajaId: String(kayttaja._id),
    email: kayttaja.email,
    opetunnus: kayttaja.opetunnus || undefined,
  })
})

router.get('/me', middleware.flexUserExtractor, async (req, res) => {
  const u = req.user
  if (!u?.rooli) {
    return res.status(400).json({ error: 'Vain sähköposti-/Microsoft-tili' })
  }
  const kayttaja = await Kayttaja.findById(u._id).populate('koulu', 'nimi').lean()
  if (!kayttaja) {
    return res.status(404).json({ error: 'Käyttäjää ei löydy' })
  }
  res.json({
    kayttajaId: String(kayttaja._id),
    email: kayttaja.email,
    nimi: kayttaja.nimi,
    etunimi: kayttaja.etunimi,
    sukunimi: kayttaja.sukunimi,
    rooli: kayttaja.rooli,
    opetunnus: kayttaja.opetunnus || null,
    hasPassword: Boolean(kayttaja.passwordHash),
    onMicrosoft: Boolean(kayttaja.microsoftId),
    kouluId: kayttaja.koulu?._id ? String(kayttaja.koulu._id) : null,
    kouluNimi: kayttaja.koulu?.nimi || null,
  })
})

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

router.patch('/me', middleware.flexUserExtractor, async (req, res) => {
  const u = req.user
  if (!u?.rooli) {
    return res.status(400).json({ error: 'Vain sähköposti-/Microsoft-tili' })
  }

  const { nimi: rawNimi, email: rawEmail, opetunnus: rawOpetunnus } = req.body || {}
  const muutaNimi = rawNimi !== undefined
  const muutaEmail = rawEmail !== undefined
  const muutaOpetunnus = rawOpetunnus !== undefined
  if (!muutaNimi && !muutaEmail && !muutaOpetunnus) {
    return res.status(400).json({ error: 'Anna vähintään yksi kenttä (nimi, email, opetunnus)' })
  }

  const kayttaja = await Kayttaja.findById(u._id)
  if (!kayttaja) {
    return res.status(404).json({ error: 'Käyttäjää ei löydy' })
  }

  if (muutaNimi) {
    const nimi = String(rawNimi || '').trim()
    if (!nimi) {
      return res.status(400).json({ error: 'Nimi ei voi olla tyhjä' })
    }
    kayttaja.nimi = nimi
  }

  if (muutaEmail) {
    if (kayttaja.microsoftId) {
      return res.status(400).json({
        error: 'Microsoft-kirjautuneen sähköpostia ei voi muuttaa täällä',
      })
    }
    const email = String(rawEmail || '').trim().toLowerCase()
    if (!email || !EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Kelvollinen sähköposti vaaditaan' })
    }
    const existing = await Kayttaja.findOne({ email, _id: { $ne: kayttaja._id } })
    if (existing) {
      return res.status(400).json({ error: 'Sähköposti on jo toisen käyttäjän käytössä' })
    }
    kayttaja.email = email
  }

  if (muutaOpetunnus) {
    const parsed = normalizeOpetunnus(rawOpetunnus)
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error })
    }
    const kid = kouluObjectIdKayttajasta(kayttaja) || kayttaja.koulu
    if (parsed.value && kid) {
      const conflict = await findOpetunnusConflict(Kayttaja, kid, parsed.value, kayttaja._id)
      if (conflict) {
        return res.status(400).json({
          error: `Opetunnus on jo käytössä koulussasi (${conflict.nimi || conflict.email || 'toinen käyttäjä'})`,
        })
      }
    }
    kayttaja.opetunnus = parsed.value
  }

  await kayttaja.save()

  res.json({
    kayttajaId: String(kayttaja._id),
    email: kayttaja.email,
    nimi: kayttaja.nimi,
    rooli: kayttaja.rooli,
    opetunnus: kayttaja.opetunnus || null,
    hasPassword: Boolean(kayttaja.passwordHash),
    onMicrosoft: Boolean(kayttaja.microsoftId),
  })
})

/** Vaihda tai aseta salasana (kirjautuneena). */
router.patch('/me/salasana', middleware.flexUserExtractor, async (req, res) => {
  const u = req.user
  if (!u?.rooli) {
    return res.status(400).json({ error: 'Vain sähköposti-/Microsoft-tili' })
  }
  const nykyinen = req.body?.nykyinenSalasana
  const uusi = req.body?.uusiSalasana
  if (!uusi || String(uusi).length < 8) {
    return res.status(400).json({ error: 'Uuden salasanan on oltava vähintään 8 merkkiä' })
  }

  const kayttaja = await Kayttaja.findById(u._id)
  if (!kayttaja) {
    return res.status(404).json({ error: 'Käyttäjää ei löydy' })
  }

  if (kayttaja.passwordHash) {
    if (!nykyinen) {
      return res.status(400).json({ error: 'Nykyinen salasana vaaditaan' })
    }
    const ok = await bcrypt.compare(String(nykyinen), kayttaja.passwordHash)
    if (!ok) {
      return res.status(401).json({ error: 'Nykyinen salasana on väärä' })
    }
  }

  kayttaja.passwordHash = await bcrypt.hash(String(uusi), SALT_ROUNDS)
  kayttaja.passwordResetToken = undefined
  kayttaja.passwordResetExpires = undefined
  await kayttaja.save()

  res.json({ ok: true })
})

const RESET_VOIMASSA_MS = 60 * 60 * 1000

/**
 * Pyydä salasanan nollaus sähköpostiin.
 * Toimii myös tileille, joilla ei vielä ole salasanaa (esim. vain Microsoft-kirjautuminen).
 * Vastaus sama kaikille — ei paljasta onko sähköposti rekisteröity.
 */
router.post('/unohtunut-salasana', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase()
  const okVastaus = {
    viesti:
      'Jos sähköposti on rekisteröity ja siihen voi kirjautua salasanalla, olemme lähettäneet nollauslinkin.'
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Kelvollinen sähköposti vaaditaan' })
  }

  try {
    const kayttaja = await Kayttaja.findOne({ email })
    if (kayttaja) {
      const token = crypto.randomBytes(32).toString('hex')
      kayttaja.passwordResetToken = token
      kayttaja.passwordResetExpires = new Date(Date.now() + RESET_VOIMASSA_MS)
      await kayttaja.save()
      await lahetaSalasananNollaus(email, token)
    }
  } catch (e) {
    logger.error('unohtunut-salasana:', e.message)
  }

  res.json(okVastaus)
})

/**
 * Aseta uusi salasana nollauslinkin tokenilla.
 */
router.post('/nollaa-salasana', async (req, res) => {
  const token = (req.body.token || '').trim()
  const password = req.body.password

  if (!token || token.length < 20) {
    return res.status(400).json({ error: 'Virheellinen tai puuttuva linkki' })
  }
  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: 'Salasanan on oltava vähintään 8 merkkiä' })
  }

  const kayttaja = await Kayttaja.findOne({
    passwordResetToken: token,
    passwordResetExpires: { $gt: new Date() }
  })

  if (!kayttaja) {
    return res.status(400).json({ error: 'Linkki on vanhentunut tai virheellinen. Pyydä uusi nollaus.' })
  }

  kayttaja.passwordHash = await bcrypt.hash(String(password), SALT_ROUNDS)
  kayttaja.passwordResetToken = undefined
  kayttaja.passwordResetExpires = undefined
  await kayttaja.save()

  const jwtToken = signKayttajaToken(kayttaja)
  res.json({
    token: jwtToken,
    nimi: kayttaja.nimi,
    rooli: kayttaja.rooli,
    kayttajaId: String(kayttaja._id),
    email: kayttaja.email,
    opetunnus: kayttaja.opetunnus || undefined,
  })
})

module.exports = router
