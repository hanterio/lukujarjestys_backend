const router = require('express').Router()
const mongoose = require('mongoose')
const Lukuvuosi = require('../models/lukuvuosi')
const Kurssi = require('../models/kurssi')
const Lukujarjestys = require('../models/lukujarjestys')
const Tehtava = require('../models/tehtava')
const TyomaaraKommentti = require('../models/tyomaaraKommentti')
const { requireKouluHallinta, requireKouluEiPoistettu } = require('../utils/middleware')
const { getEffectiveLukuvuosiForRequest } = require('../utils/effectiveLukuvuosi')
const { getAktiivinenLukuvuosiForKoulu } = require('../utils/resolveAktiivinenLukuvuosi')

/**
 * Julkaistu lukuvuosi + arkistoidut vuodet (opettajien vuosivalitsin).
 * Ei sisällä julkaisemattomia luonnosvuosia.
 */
router.get('/arkisto', async (req, res) => {
  try {
    const kid = req.kouluId
    if (!kid) {
      return res.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const julkaistu = await getAktiivinenLukuvuosiForKoulu(kid)
    const arkisto = await Lukuvuosi.find({ kouluId: kid, status: 'ARCHIVED' })
      .sort({ name: -1 })
      .lean()
    res.json({
      julkaistu: julkaistu
        ? {
            _id: julkaistu._id,
            name: julkaistu.name,
            status: julkaistu.status,
            createdAt: julkaistu.createdAt,
          }
        : null,
      arkisto: arkisto.map((lv) => ({
        _id: lv._id,
        name: lv.name,
        status: lv.status,
        createdAt: lv.createdAt,
      })),
    })
  } catch (error) {
    console.error('Lukuvuosi arkisto:', error)
    res.status(500).json({ error: 'Server error' })
  }
})

/** Julkaistu lukuvuosi (Koulu.aktiivinenLukuvuosiId / resolver), ei esikatselua. */
router.get('/julkaistu', async (req, res) => {
  try {
    const lv = await getAktiivinenLukuvuosiForKoulu(req.kouluId)
    if (!lv) {
      return res.status(404).json({ error: 'Ei julkaistua lukuvuotta' })
    }
    res.json(lv)
  } catch (error) {
    console.error('Lukuvuosi julkaistu:', error)
    res.status(500).json({ error: 'Server error' })
  }
})

/** GET: julkaistu lukuvuosi tai hallinnan esikatselu (X-Esikatselu-Lukuvuosi-Id). */
router.get('/active', async (req, res) => {
  try {
    const { effective } = await getEffectiveLukuvuosiForRequest(req)

    if (!effective) {
      return res.status(404).json({ error: 'Ei aktiivista lukuvuotta' })
    }

    res.json(effective)
  } catch (error) {
    console.error('Lukuvuosi virhe:', error)
    res.status(500).json({ error: 'Server error' })
  }
})

/** Lukuvuodet valitulle koululle (hallinnon valikkoon). */
router.get('/', requireKouluHallinta, async (req, res) => {
  try {
    const kid = req.kouluId
    if (!kid) {
      return res.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const lista = await Lukuvuosi.find({ kouluId: kid }).sort({ name: 1 }).lean()
    res.json(lista)
  } catch (error) {
    console.error('Lukuvuodet lista:', error)
    res.status(500).json({ error: 'Server error' })
  }
})

/** Merkitse vanha lukuvuosi arkistoksi (ei julkaistua vuotta). */
router.patch(
  '/:id/arkistoi',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  async (req, res, next) => {
    try {
      const kid = req.kouluId
      if (!kid) {
        return res.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const rawId = req.params.id
      if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
        return res.status(400).json({ error: 'Kelvollinen lukuvuosi-id vaaditaan' })
      }
      const lv = await Lukuvuosi.findById(rawId)
      if (!lv) {
        return res.status(404).json({ error: 'Lukuvuotta ei löydy' })
      }
      if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
        return res.status(400).json({ error: 'Lukuvuosi ei kuulu valitulle koululle.' })
      }
      const julkaistu = await getAktiivinenLukuvuosiForKoulu(kid)
      if (julkaistu && String(julkaistu._id) === String(lv._id)) {
        return res.status(400).json({
          error: 'Julkaistua lukuvuotta ei voi arkistoida. Julkaise ensin toinen lukuvuosi.',
        })
      }
      if (lv.status === 'ARCHIVED') {
        return res.json(lv)
      }
      lv.status = 'ARCHIVED'
      await lv.save()
      res.json(lv)
    } catch (error) {
      next(error)
    }
  },
)

/**
 * Näkyvyys opettajille. nakyy=true -> status ARCHIVED (näkyy valitsimessa),
 * nakyy=false -> status ACTIVE (piilotettu luonnos). Oletusvuotta ei voi piilottaa.
 */
router.patch(
  '/:id/nakyvyys',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  async (req, res, next) => {
    try {
      const kid = req.kouluId
      if (!kid) {
        return res.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const rawId = req.params.id
      if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
        return res.status(400).json({ error: 'Kelvollinen lukuvuosi-id vaaditaan' })
      }
      const nakyy = req.body?.nakyy
      if (typeof nakyy !== 'boolean') {
        return res.status(400).json({ error: 'Boolean-kenttä "nakyy" vaaditaan' })
      }
      const lv = await Lukuvuosi.findById(rawId)
      if (!lv) {
        return res.status(404).json({ error: 'Lukuvuotta ei löydy' })
      }
      if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
        return res.status(400).json({ error: 'Lukuvuosi ei kuulu valitulle koululle.' })
      }
      const julkaistu = await getAktiivinenLukuvuosiForKoulu(kid)
      const onOletus = julkaistu && String(julkaistu._id) === String(lv._id)
      if (onOletus && !nakyy) {
        return res.status(400).json({
          error: 'Oletusvuotta ei voi piilottaa. Aseta toinen vuosi oletukseksi ensin.',
        })
      }
      lv.status = nakyy ? 'ARCHIVED' : 'ACTIVE'
      await lv.save()
      res.json(lv)
    } catch (error) {
      next(error)
    }
  },
)

async function patchMuokkausLippu (req, res, next, kentta) {
  try {
    const kid = req.kouluId
    if (!kid) {
      return res.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const rawId = req.params.id
    if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
      return res.status(400).json({ error: 'Kelvollinen lukuvuosi-id vaaditaan' })
    }
    const sallittu = req.body?.sallittu
    if (typeof sallittu !== 'boolean') {
      return res.status(400).json({ error: 'Boolean-kenttä "sallittu" vaaditaan' })
    }
    const lv = await Lukuvuosi.findById(rawId)
    if (!lv) {
      return res.status(404).json({ error: 'Lukuvuotta ei löydy' })
    }
    if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
      return res.status(400).json({ error: 'Lukuvuosi ei kuulu valitulle koululle.' })
    }
    lv[kentta] = sallittu
    lv.muokkausSallittu = sallittu && lv.ryhmatMuokkausSallittu && lv.tehtavatMuokkausSallittu
    await lv.save()
    res.json(lv)
  } catch (error) {
    next(error)
  }
}

/** Saavatko opettajat muokata ryhmiä (opetunnukset). */
router.patch(
  '/:id/ryhmat-muokkaus',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  (req, res, next) => patchMuokkausLippu(req, res, next, 'ryhmatMuokkausSallittu'),
)

/** Saavatko opettajat muokata tehtäviä (työmäärälaskuri). */
router.patch(
  '/:id/tehtavat-muokkaus',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  (req, res, next) => patchMuokkausLippu(req, res, next, 'tehtavatMuokkausSallittu'),
)

/** @deprecated Käytä /ryhmat-muokkaus ja /tehtavat-muokkaus. Asettaa molemmat. */
router.patch(
  '/:id/muokkaus',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  async (req, res, next) => {
    try {
      const kid = req.kouluId
      if (!kid) {
        return res.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const rawId = req.params.id
      if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
        return res.status(400).json({ error: 'Kelvollinen lukuvuosi-id vaaditaan' })
      }
      const sallittu = req.body?.sallittu
      if (typeof sallittu !== 'boolean') {
        return res.status(400).json({ error: 'Boolean-kenttä "sallittu" vaaditaan' })
      }
      const lv = await Lukuvuosi.findById(rawId)
      if (!lv) {
        return res.status(404).json({ error: 'Lukuvuotta ei löydy' })
      }
      if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
        return res.status(400).json({ error: 'Lukuvuosi ei kuulu valitulle koululle.' })
      }
      lv.ryhmatMuokkausSallittu = sallittu
      lv.tehtavatMuokkausSallittu = sallittu
      lv.muokkausSallittu = sallittu
      await lv.save()
      res.json(lv)
    } catch (error) {
      next(error)
    }
  },
)

/** Päivitä lukuvuoden nimi (sama koulu, uniikki nimi per koulu). */
router.patch(
  '/:id',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  async (req, res, next) => {
    try {
      const kid = req.kouluId
      if (!kid) {
        return res.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const rawId = req.params.id
      if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
        return res.status(400).json({ error: 'Kelvollinen lukuvuosi-id vaaditaan' })
      }
      const name = (req.body?.name || '').trim()
      if (!name) {
        return res.status(400).json({ error: 'Lukuvuoden nimi puuttuu' })
      }
      const lv = await Lukuvuosi.findById(rawId)
      if (!lv) {
        return res.status(404).json({ error: 'Lukuvuotta ei löydy' })
      }
      if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
        return res.status(400).json({ error: 'Lukuvuosi ei kuulu valitulle koululle.' })
      }
      if (lv.name === name) {
        return res.json(lv)
      }
      lv.name = name
      await lv.save()
      res.json(lv)
    } catch (error) {
      next(error)
    }
  },
)

/** Poista lukuvuosi (ei julkaistua; vain tyhjä vuosi). */
router.delete(
  '/:id',
  requireKouluHallinta,
  requireKouluEiPoistettu,
  async (req, res, next) => {
    try {
      const kid = req.kouluId
      if (!kid) {
        return res.status(400).json({
          error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
        })
      }
      const rawId = req.params.id
      if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
        return res.status(400).json({ error: 'Kelvollinen lukuvuosi-id vaaditaan' })
      }
      const lv = await Lukuvuosi.findById(rawId)
      if (!lv) {
        return res.status(404).json({ error: 'Lukuvuotta ei löydy' })
      }
      if (!lv.kouluId || String(lv.kouluId) !== String(kid)) {
        return res.status(400).json({ error: 'Lukuvuosi ei kuulu valitulle koululle.' })
      }
      const julkaistu = await getAktiivinenLukuvuosiForKoulu(kid)
      if (julkaistu && String(julkaistu._id) === String(lv._id)) {
        return res.status(400).json({
          error: 'Julkaistua lukuvuotta ei voi poistaa. Julkaise ensin toinen lukuvuosi.',
        })
      }
      const lvId = lv._id
      const [kurssit, lukujarjestykset, tehtavat, kommentit] = await Promise.all([
        Kurssi.countDocuments({ lukuvuosiId: lvId }),
        Lukujarjestys.countDocuments({ lukuvuosiId: lvId }),
        Tehtava.countDocuments({ lukuvuosiId: lvId }),
        TyomaaraKommentti.countDocuments({ lukuvuosiId: lvId }),
      ])
      const osat = []
      if (kurssit) osat.push(`${kurssit} kurssia`)
      if (lukujarjestykset) osat.push(`${lukujarjestykset} lukujärjestystä`)
      if (tehtavat) osat.push(`${tehtavat} tehtävää`)
      if (kommentit) osat.push(`${kommentit} kommenttia`)
      if (osat.length > 0) {
        return res.status(400).json({
          error: `Lukuvuotta ei voi poistaa, koska siinä on dataa (${osat.join(', ')}).`,
        })
      }
      await Lukuvuosi.findByIdAndDelete(lvId)
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  },
)

/** Luo uusi lukuvuosi valitulle koululle (nimi esim. 2026–2027). */
router.post('/', requireKouluHallinta, requireKouluEiPoistettu, async (req, res, next) => {
  try {
    const kid = req.kouluId
    if (!kid) {
      return res.status(400).json({
        error: 'Koulu ei ole tiedossa. Valitse koulu (superadmin).',
      })
    }
    const name = (req.body.name || '').trim()
    if (!name) {
      return res.status(400).json({ error: 'Lukuvuoden nimi puuttuu' })
    }
    // Uusi vuosi on oletuksena piilotettu luonnos (status ACTIVE = ei näy
    // opettajien valitsimessa) eikä opettajamuokkausta sallita ennen kuin
    // ylläpitäjä avaa sen taulukon ruksilla.
    const doc = await Lukuvuosi.create({
      name,
      status: 'ACTIVE',
      muokkausSallittu: false,
      ryhmatMuokkausSallittu: false,
      tehtavatMuokkausSallittu: false,
      kouluId: kid,
    })
    res.status(201).json(doc)
  } catch (error) {
    next(error)
  }
})

module.exports = router
