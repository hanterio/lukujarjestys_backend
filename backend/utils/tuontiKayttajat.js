const crypto = require('crypto')
const Kayttaja = require('../models/kayttaja')
const { parseKayttajaTuontiCsv, deriveNimiFromEmail } = require('./kayttajaTuontiCsv')
const { normalizeOpetunnus } = require('./opetunnus')

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const { findOpetunnusConflict } = require('./opetunnus')
const { lahetaSalasananNollaus } = require('./sendResetEmail')
const logger = require('./logger')

const RESET_VOIMASSA_MS = 60 * 60 * 1000
const MAX_RIVIT = 500

/**
 * @param {object} opts
 * @param {string} opts.csvText
 * @param {import('mongoose').Types.ObjectId} opts.kouluId
 * @param {boolean} [opts.paivitaOlemassa=true]
 * @param {boolean} [opts.lahetaKutsu=false]
 */
async function suoritaKayttajaTuonti({
  csvText,
  kouluId,
  paivitaOlemassa = true,
  lahetaKutsu = false,
}) {
  const { rows, parseVirheet } = parseKayttajaTuontiCsv(csvText)
  if (rows.length > MAX_RIVIT) {
    return {
      ok: false,
      error: `Enintään ${MAX_RIVIT} datariviä kerrallaan`,
      yhteenveto: null,
      rivit: [],
      parseVirheet,
    }
  }

  const yhteenveto = {
    luotu: 0,
    paivitetty: 0,
    ohitettu: 0,
    kutsuLahetetty: 0,
    virheet: parseVirheet.length,
  }
  const rivit = [...parseVirheet.map((p) => ({ ...p, tila: 'virhe' }))]

  const opetunnusVaratut = new Map()

  for (const row of rows) {
    const { riviNum, email, opetunnus, nimi, etunimi, sukunimi } = row

    if (opetunnus) {
      const prevEmail = opetunnusVaratut.get(opetunnus)
      if (prevEmail && prevEmail !== email) {
        yhteenveto.virheet += 1
        rivit.push({
          rivi: riviNum,
          email,
          tila: 'virhe',
          viesti: `Opetunnus ${opetunnus} toistuu tiedostossa (${prevEmail})`,
        })
        continue
      }
      opetunnusVaratut.set(opetunnus, email)
    }

    let kayttaja = await Kayttaja.findOne({ email })

    if (kayttaja) {
      if (String(kayttaja.koulu) !== String(kouluId)) {
        yhteenveto.virheet += 1
        rivit.push({
          rivi: riviNum,
          email,
          tila: 'virhe',
          viesti: 'Sähköposti on jo toisen koulun käyttäjällä',
        })
        continue
      }

      if (!paivitaOlemassa) {
        yhteenveto.ohitettu += 1
        rivit.push({
          rivi: riviNum,
          email,
          tila: 'ohitettu',
          viesti: 'Käyttäjä on jo olemassa',
        })
        continue
      }

      if (opetunnus !== undefined) {
        if (opetunnus) {
          const conflict = await findOpetunnusConflict(
            Kayttaja,
            kouluId,
            opetunnus,
            kayttaja._id,
          )
          if (conflict) {
            yhteenveto.virheet += 1
            rivit.push({
              rivi: riviNum,
              email,
              tila: 'virhe',
              viesti: `Opetunnus jo käytössä (${conflict.email || conflict.nimi})`,
            })
            continue
          }
        }
        kayttaja.opetunnus = opetunnus
      }

      if (etunimi) kayttaja.etunimi = etunimi
      if (sukunimi) kayttaja.sukunimi = sukunimi
      if (nimi && (!kayttaja.nimi || paivitaOlemassa)) kayttaja.nimi = nimi

      await kayttaja.save()
      yhteenveto.paivitetty += 1
      rivit.push({
        rivi: riviNum,
        email,
        tila: 'paivitetty',
        viesti: opetunnus ? `Opetunnus ${opetunnus}` : 'Tiedot päivitetty',
      })

      if (lahetaKutsu && !kayttaja.passwordHash) {
        const sent = await lahetaKutsuKayttajalle(kayttaja)
        if (sent) yhteenveto.kutsuLahetetty += 1
      }
      continue
    }

    if (opetunnus) {
      const conflict = await findOpetunnusConflict(Kayttaja, kouluId, opetunnus, null)
      if (conflict) {
        yhteenveto.virheet += 1
        rivit.push({
          rivi: riviNum,
          email,
          tila: 'virhe',
          viesti: `Opetunnus jo käytössä (${conflict.email || conflict.nimi})`,
        })
        continue
      }
    }

    kayttaja = await Kayttaja.create({
      email,
      nimi,
      etunimi: etunimi || undefined,
      sukunimi: sukunimi || undefined,
      opetunnus: opetunnus || undefined,
      rooli: 'teacher',
      koulu: kouluId,
    })

    yhteenveto.luotu += 1
    rivit.push({
      rivi: riviNum,
      email,
      tila: 'luotu',
      viesti: opetunnus ? `Tili luotu, opetunnus ${opetunnus}` : 'Tili luotu',
    })

    if (lahetaKutsu) {
      const sent = await lahetaKutsuKayttajalle(kayttaja)
      if (sent) yhteenveto.kutsuLahetetty += 1
    }
  }

  return {
    ok: true,
    yhteenveto,
    rivit: rivit.sort((a, b) => (a.rivi || 0) - (b.rivi || 0)),
    parseVirheet,
  }
}

async function lahetaKutsuKayttajalle(kayttaja) {
  try {
    const token = crypto.randomBytes(32).toString('hex')
    kayttaja.passwordResetToken = token
    kayttaja.passwordResetExpires = new Date(Date.now() + RESET_VOIMASSA_MS)
    await kayttaja.save()
    const result = await lahetaSalasananNollaus(kayttaja.email, token)
    return result.lahetetty !== false
  } catch (e) {
    logger.error('kayttaja-tuonti kutsu:', e.message)
    return false
  }
}

/**
 * Luo yksi Kayttaja kouluun (sama validointi kuin CSV-tuonnissa uudelle riville).
 * @returns {Promise<{ ok: true, kayttaja: object, kutsuLahetetty: boolean } | { ok: false, error: string }>}
 */
async function luoKoulunKayttaja({
  kouluId,
  email: rawEmail,
  nimi: rawNimi,
  opetunnus: rawOpetunnus,
  rooli = 'teacher',
  lahetaKutsu = false,
}) {
  const email = String(rawEmail || '').trim().toLowerCase()
  if (!email || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'Kelvollinen sähköposti vaaditaan' }
  }

  if (rooli !== 'teacher' && rooli !== 'school_admin') {
    return { ok: false, error: 'rooli on oltava teacher tai school_admin' }
  }

  let opetunnus
  if (rawOpetunnus !== undefined && rawOpetunnus !== null && String(rawOpetunnus).trim() !== '') {
    const parsed = normalizeOpetunnus(rawOpetunnus)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    opetunnus = parsed.value
  }

  const olemassa = await Kayttaja.findOne({ email })
  if (olemassa) {
    if (String(olemassa.koulu) !== String(kouluId)) {
      return { ok: false, error: 'Sähköposti on jo toisen koulun käyttäjällä' }
    }
    return { ok: false, error: 'Käyttäjä on jo tässä koulussa — muokkaa listasta tai käytä joukkotuontia' }
  }

  if (opetunnus) {
    const conflict = await findOpetunnusConflict(Kayttaja, kouluId, opetunnus, null)
    if (conflict) {
      return {
        ok: false,
        error: `Opetunnus on jo käytössä (${conflict.nimi || conflict.email || 'toinen käyttäjä'})`,
      }
    }
  }

  const nimiTrim = String(rawNimi || '').trim()
  const nimi = nimiTrim || deriveNimiFromEmail(email)

  const kayttaja = await Kayttaja.create({
    email,
    nimi,
    opetunnus: opetunnus || undefined,
    rooli,
    koulu: kouluId,
  })

  let kutsuLahetetty = false
  if (lahetaKutsu) {
    kutsuLahetetty = await lahetaKutsuKayttajalle(kayttaja)
  }

  return {
    ok: true,
    kayttaja: {
      _id: kayttaja._id,
      email: kayttaja.email,
      nimi: kayttaja.nimi,
      rooli: kayttaja.rooli,
      opetunnus: kayttaja.opetunnus || null,
      hasPassword: false,
      luotu: kayttaja.luotu,
      kirjautuminen: 'Sähköposti',
      onMicrosoft: false,
    },
    kutsuLahetetty,
  }
}

module.exports = {
  suoritaKayttajaTuonti,
  lahetaKutsuKayttajalle,
  luoKoulunKayttaja,
  MAX_RIVIT,
}
