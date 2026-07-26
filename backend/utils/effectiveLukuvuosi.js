const mongoose = require('mongoose')
const Lukuvuosi = require('../models/lukuvuosi')
const { getAktiivinenLukuvuosiForKoulu } = require('./resolveAktiivinenLukuvuosi')

/**
 * Hallinta (school_admin, superadmin) voi pyytää tietoja toiselta
 * lukuvuodelta otsakkeella X-Esikatselu-Lukuvuosi-Id — opettajat eivät lähetä sitä.
 * Julkaistu lukuvuosi kaikille: Koulu.aktiivinenLukuvuosiId + resolver.
 *
 * Arkisto: X-Tarkastelu-Lukuvuosi-Id — opettajat vain luku; hallinta voi muokata.
 */
function canUseEsikatseluLukuvuosi (user) {
  if (!user) return false
  return user.rooli === 'school_admin' || user.rooli === 'superadmin'
}

function lukuvuosiKuuluuKouluun (lvLean, kouluId) {
  if (!lvLean?.kouluId || !kouluId) return true
  return String(lvLean.kouluId) === String(kouluId)
}

async function loadLukuvuosiById (idRaw) {
  if (!idRaw || !mongoose.Types.ObjectId.isValid(idRaw)) return null
  const lvLean = await Lukuvuosi.findById(idRaw).lean()
  if (!lvLean) return null
  const lvDoc = await Lukuvuosi.findById(idRaw)
  return { lean: lvLean, doc: lvDoc }
}

/** Lukee erillisen muokkauslipun; vanha muokkausSallittu on varalla. */
function lukuvuosiMuokkausSallittu (lv, kentta) {
  if (!lv) return true
  if (lv[kentta] !== undefined && lv[kentta] !== null) {
    return lv[kentta] !== false
  }
  return lv.muokkausSallittu !== false
}

/**
 * @returns {{
 *   effective: import('mongoose').Document|null,
 *   published: import('mongoose').Document|null,
 *   esikatselu: boolean,
 *   arkistoTarkastelu: boolean
 * }}
 */
async function getEffectiveLukuvuosiForRequest (request) {
  const published = await getAktiivinenLukuvuosiForKoulu(request.kouluId)
  const publishedId = published?._id?.toString() || ''

  /**
   * Hallinnan esikatselu: mikä tahansa muu kuin oletusvuosi (luonnos tai
   * näkyvä vuosi), aina muokattavissa hallinnalle. Yläpalkin valitsin näyttää
   * ylläpitäjälle kaikki vuodet ja asettaa tämän otsakkeen.
   */
  const esikatseluRaw = request.get('x-esikatselu-lukuvuosi-id')
  if (esikatseluRaw && canUseEsikatseluLukuvuosi(request.user)) {
    const loaded = await loadLukuvuosiById(esikatseluRaw)
    if (
      loaded &&
      lukuvuosiKuuluuKouluun(loaded.lean, request.kouluId) &&
      loaded.lean._id.toString() !== publishedId
    ) {
      return {
        effective: loaded.doc,
        published,
        esikatselu: true,
        arkistoTarkastelu: false,
      }
    }
  }

  /** Arkistotarkastelu: ARCHIVED-vuosi (opettajat vain luku, hallinta muokkaa). */
  const tarkasteluRaw = request.get('x-tarkastelu-lukuvuosi-id')
  if (tarkasteluRaw) {
    if (publishedId && tarkasteluRaw === publishedId) {
      return { effective: published, published, esikatselu: false, arkistoTarkastelu: false }
    }
    const loaded = await loadLukuvuosiById(tarkasteluRaw)
    if (
      loaded &&
      lukuvuosiKuuluuKouluun(loaded.lean, request.kouluId) &&
      loaded.lean.status === 'ARCHIVED'
    ) {
      return {
        effective: loaded.doc,
        published,
        esikatselu: false,
        arkistoTarkastelu: true,
      }
    }
  }

  return { effective: published, published, esikatselu: false, arkistoTarkastelu: false }
}

function blockIfLukuvuosiMuokkausEiSallittu (kentta, virheviesti) {
  return async (request, response, next) => {
    try {
      if (canUseEsikatseluLukuvuosi(request.user)) {
        return next()
      }
      const { effective } = await getEffectiveLukuvuosiForRequest(request)
      if (!lukuvuosiMuokkausSallittu(effective, kentta)) {
        return response.status(403).json({ error: virheviesti })
      }
      return next()
    } catch (error) {
      return next(error)
    }
  }
}

const blockIfRyhmatMuokkausEiSallittu = blockIfLukuvuosiMuokkausEiSallittu(
  'ryhmatMuokkausSallittu',
  'Ryhmien muokkaus ei ole sallittu opettajille tällä lukuvuodella.',
)

const blockIfTehtavatMuokkausEiSallittu = blockIfLukuvuosiMuokkausEiSallittu(
  'tehtavatMuokkausSallittu',
  'Tehtävien muokkaus ei ole sallittu opettajille tällä lukuvuodella.',
)

/** @deprecated Käytä blockIfRyhmatMuokkausEiSallittu / blockIfTehtavatMuokkausEiSallittu. */
const blockIfArkistoTarkastelu = blockIfRyhmatMuokkausEiSallittu

module.exports = {
  canUseEsikatseluLukuvuosi,
  lukuvuosiMuokkausSallittu,
  getEffectiveLukuvuosiForRequest,
  blockIfRyhmatMuokkausEiSallittu,
  blockIfTehtavatMuokkausEiSallittu,
  blockIfArkistoTarkastelu,
}
