const logger = require('./logger')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')
const Kayttaja = require('../models/kayttaja')


const requestLogger = (request, response, next) => {
  logger.info('Method:', request.method)
  logger.info('Path:  ', request.path)
  logger.info('Body:  ', request.body)
  logger.info('---')
  next()
}

const unknownEndpoint = (request, response) => {
  response.status(404).send({ error: 'unknown endpoint' })
}

const errorHandler = (error, request, response, next) => {
  logger.error(error.message)

  if (error.message === 'kurssin nimi puuttuu') {
    return response.status(400).json({ error: error.message })
  }

  if (error.name === 'CastError') {
    return response.status(400).send({ error: 'virheellinen id' })
  } else if (error.name === 'ValidationError') {
    return response.status(400).json({ error: error.message })
  } else if (error.name === 'MongoServerError' && error.code === 11000) {
    if (
      String(error.message || '').includes('kouluId') &&
      String(error.message || '').includes('name')
    ) {
      return response.status(400).json({
        error: 'Saman niminen lukuvuosi on jo olemassa tälle koululle.',
      })
    }
    return response.status(400).json({ error: 'expected `opettaja` to be unique' })
  }

  next(error)
}
const flexUserExtractor = async (request, response, next) => {
  const authorization = request.get('authorization')

  if (!authorization || !authorization.startsWith('Bearer ')) {
    return response.status(401).json({ error: 'token missing' })
  }

  const token = authorization.replace('Bearer ', '')

  try {
    const decodedToken = jwt.verify(token, process.env.SECRET)
    // Uusi käyttäjä (rooli-kenttä tokenissa)
    if (decodedToken.rooli) {
      const kayttaja = await Kayttaja.findById(decodedToken.id).populate('koulu')
      if (!kayttaja) {
        return response.status(401).json({ error: 'user not found' })
      }
      request.user = kayttaja
      const kref = kayttaja.koulu
      request.kouluId = kref ? (kref._id || kref) : undefined

      // Superadmin voi valita koulun näkymän (frontend lähettää otsakkeen)
      if (kayttaja.rooli === 'superadmin') {
        const headerKoulu = request.get('x-valittu-koulu-id')
        if (headerKoulu && mongoose.Types.ObjectId.isValid(headerKoulu)) {
          request.kouluId = new mongoose.Types.ObjectId(headerKoulu)
        }
      }
      return next()
    }

    return response.status(401).json({ error: 'token invalid' })

  } catch (error) {
    return response.status(401).json({ error: 'token invalid' })
  }
}

/** Lukuvuoden luonti / tuonti: school_admin tai superadmin. */
const requireKouluHallinta = (request, response, next) => {
  const r = request.user?.rooli
  if (r === 'superadmin' || r === 'school_admin') {
    return next()
  }
  return response.status(403).json({ error: 'vain koulun hallinto' })
}

const { getKouluTila } = require('./kouluRequest')

/** Estää kirjoitukset, jos käyttäjän koulu on merkitty poistetuksi (superadmin ohitetaan). */
const requireKouluEiPoistettu = async (request, response, next) => {
  if (request.user?.rooli === 'superadmin') {
    return next()
  }
  const tila = await getKouluTila(request)
  if (tila === 'poistettu') {
    return response.status(403).json({
      error:
        'Koulu on merkitty poistetuksi. Kirjaudu ulos tai pyydä ylläpitäjää palauttamaan koulu kokeiluun.'
    })
  }
  next()
}

module.exports = {
  requestLogger,
  unknownEndpoint,
  errorHandler,
  flexUserExtractor,
  requireKouluHallinta,
  requireKouluEiPoistettu
}