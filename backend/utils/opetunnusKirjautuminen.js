const mongoose = require('mongoose')
const Kayttaja = require('../models/kayttaja')
const { normalizeOpetunnus } = require('./opetunnus')

/** Helsingin normaalilyseo — ainoa koulu, jolla opetunnus + salasana -kirjautuminen. */
const HNL_KOULU_ID = new mongoose.Types.ObjectId('69cc1858f37f1373e6e237ba')

const OPETUNNUS_LOGIN_KOULU_IDS = (process.env.OPETUNNUS_LOGIN_KOULU_IDS || String(HNL_KOULU_ID))
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((id) => new mongoose.Types.ObjectId(id))

function opetunnusKirjautuminenSallittu (kouluId) {
  if (!kouluId) return false
  const kid = kouluId._id || kouluId
  return OPETUNNUS_LOGIN_KOULU_IDS.some((allowed) => allowed.equals(kid))
}

/**
 * Hae Kayttaja opetunnuksella vain sallituilla kouluilla (oletus: HNL).
 * @param {string} rawTunnus
 * @returns {Promise<import('../models/kayttaja')|null>}
 */
async function findKayttajaOpetunnusKirjautuminen (rawTunnus) {
  const trimmed = String(rawTunnus ?? '').trim()
  if (!trimmed || trimmed.includes('@')) return null

  const norm = normalizeOpetunnus(trimmed)
  if (!norm.ok) return null

  for (const kouluId of OPETUNNUS_LOGIN_KOULU_IDS) {
    let kayttaja = null
    if (norm.value) {
      kayttaja = await Kayttaja.findOne({ koulu: kouluId, opetunnus: norm.value })
    }
    if (!kayttaja) {
      const esc = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      kayttaja = await Kayttaja.findOne({
        koulu: kouluId,
        opetunnus: new RegExp(`^${esc}$`, 'i'),
      })
    }
    if (kayttaja) return kayttaja
  }
  return null
}

module.exports = {
  HNL_KOULU_ID,
  OPETUNNUS_LOGIN_KOULU_IDS,
  opetunnusKirjautuminenSallittu,
  findKayttajaOpetunnusKirjautuminen,
}
