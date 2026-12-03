const tyomaaraOpvRouter = require('express').Router()
const TyomaaraOpv = require('../models/tyomaaraOpv')
const middleware = require('../utils/middleware')
const {
  getEffectiveLukuvuosiForRequest,
  blockIfTehtavatMuokkausEiSallittu,
} = require('../utils/effectiveLukuvuosi')
const { kirjaaTyomaaraLoki, formatLuku } = require('../utils/tyomaaraLoki')

const idsEqual = (a, b) => Boolean(a && b && String(a) === String(b))

function parseOpv (raw) {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(',', '.'))
  if (!Number.isFinite(n) || n < 0) return NaN
  return n
}

tyomaaraOpvRouter.get('/',
  async (request, response, next) => {
    try {
      if (request.user?.rooli === 'teacher' && !request.kouluId) {
        return response.json([])
      }
      if (!request.kouluId) {
        if (request.user?.rooli === 'superadmin') {
          return response.json([])
        }
        return response.status(403).json({ error: 'koulu puuttuu' })
      }
      const { effective } = await getEffectiveLukuvuosiForRequest(request)
      if (!effective) return response.json([])

      const rivit = await TyomaaraOpv.find({
        kouluId: request.kouluId,
        lukuvuosiId: effective._id,
      })
      response.json(rivit)
    } catch (error) {
      next(error)
    }
  }
)

tyomaaraOpvRouter.put('/:opettaja',
  middleware.requireKouluEiPoistettu,
  blockIfTehtavatMuokkausEiSallittu,
  async (request, response, next) => {
    try {
      if (!request.kouluId) {
        return response.status(400).json({ error: 'koulu puuttuu' })
      }

      const opettaja = String(request.params.opettaja || '').trim().toUpperCase()
      if (!opettaja) {
        return response.status(400).json({ error: 'opettaja puuttuu' })
      }

      const opv = parseOpv(request.body?.opv)
      if (opv === null) {
        return response.status(400).json({ error: 'opv puuttuu' })
      }
      if (Number.isNaN(opv)) {
        return response.status(400).json({ error: 'virheellinen opv' })
      }

      const { effective } = await getEffectiveLukuvuosiForRequest(request)
      if (!effective) {
        return response.status(400).json({ error: 'Ei aktiivista lukuvuotta' })
      }

      const existing = await TyomaaraOpv.findOne({
        kouluId: request.kouluId,
        lukuvuosiId: effective._id,
        opettaja,
      })
      const vanhaOpv = existing ? Number(existing.opv) : null

      const saved = await TyomaaraOpv.findOneAndUpdate(
        {
          kouluId: request.kouluId,
          lukuvuosiId: effective._id,
          opettaja,
        },
        {
          $set: { opv },
          $setOnInsert: {
            kouluId: request.kouluId,
            lukuvuosiId: effective._id,
            opettaja,
          },
        },
        { new: true, upsert: true, runValidators: true }
      )

      if (vanhaOpv === null || !Number.isFinite(vanhaOpv)) {
        await kirjaaTyomaaraLoki(request, {
          opettaja,
          teksti: `OPV asetettu: ${formatLuku(opv)}`,
          kouluId: request.kouluId,
          lukuvuosiId: effective._id,
        })
      } else if (Math.abs(vanhaOpv - opv) >= 1e-9) {
        await kirjaaTyomaaraLoki(request, {
          opettaja,
          teksti: `OPV muutettu: ${formatLuku(vanhaOpv)} → ${formatLuku(opv)}`,
          kouluId: request.kouluId,
          lukuvuosiId: effective._id,
        })
      }

      response.json(saved)
    } catch (error) {
      next(error)
    }
  }
)

tyomaaraOpvRouter.delete('/:opettaja',
  middleware.requireKouluEiPoistettu,
  blockIfTehtavatMuokkausEiSallittu,
  async (request, response, next) => {
    try {
      if (!request.kouluId) {
        return response.status(400).json({ error: 'koulu puuttuu' })
      }

      const opettaja = String(request.params.opettaja || '').trim().toUpperCase()
      if (!opettaja) {
        return response.status(400).json({ error: 'opettaja puuttuu' })
      }

      const { effective } = await getEffectiveLukuvuosiForRequest(request)
      if (!effective) {
        return response.status(400).json({ error: 'Ei aktiivista lukuvuotta' })
      }

      const existing = await TyomaaraOpv.findOne({
        kouluId: request.kouluId,
        lukuvuosiId: effective._id,
        opettaja,
      })
      if (existing && !idsEqual(existing.kouluId, request.kouluId)) {
        return response.status(403).json({ error: 'ei oikeutta' })
      }

      await TyomaaraOpv.deleteOne({
        kouluId: request.kouluId,
        lukuvuosiId: effective._id,
        opettaja,
      })
      if (existing) {
        await kirjaaTyomaaraLoki(request, {
          opettaja,
          teksti: `OPV poistettu (oli ${formatLuku(existing.opv)})`,
          kouluId: request.kouluId,
          lukuvuosiId: effective._id,
        })
      }
      response.status(204).end()
    } catch (error) {
      next(error)
    }
  }
)

module.exports = tyomaaraOpvRouter
