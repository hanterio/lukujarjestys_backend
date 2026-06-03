/** Opetunnus / opelyhenne Kurressa ja kurssidatassa (koulukohtainen, muoto vaihtelee). */

const OPETUNNUS_MAX = 32
/** Kirjainkoko säilyy (koulukohtainen käytäntö). */
const OPETUNNUS_RE =
  /^[A-Za-zÅÄÖåäöÜü0-9][A-Za-zÅÄÖåäöÜü0-9._/-]*$/

/**
 * @param {unknown} raw
 * @returns {{ ok: true, value: string | null } | { ok: false, error: string }}
 */
function normalizeOpetunnus(raw) {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null }
  }
  const s = String(raw).trim()
  if (s === '') {
    return { ok: true, value: null }
  }
  const value = s
  if (value.length > OPETUNNUS_MAX) {
    return { ok: false, error: `Opetunnus on enintään ${OPETUNNUS_MAX} merkkiä` }
  }
  if (!OPETUNNUS_RE.test(value)) {
    return {
      ok: false,
      error:
        'Opetunnus: kirjaimet (iso/pieni, myös Å Ä Ö), numerot sekä . _ / - sallittu; ei välilyöntejä',
    }
  }
  return { ok: true, value }
}

/** @returns {Promise<object|null>} toinen käyttäjä samalla opetunnuksella koulussa */
async function findOpetunnusConflict(Kayttaja, kouluId, opetunnus, excludeKayttajaId) {
  if (!opetunnus || !kouluId) return null
  const q = { koulu: kouluId, opetunnus }
  if (excludeKayttajaId) {
    q._id = { $ne: excludeKayttajaId }
  }
  return Kayttaja.findOne(q).select('nimi email').lean()
}

module.exports = { normalizeOpetunnus, findOpetunnusConflict, OPETUNNUS_MAX }
