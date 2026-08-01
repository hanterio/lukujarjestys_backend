require('./testEnvGuard')

const { test, after, describe, beforeEach } = require('node:test')
const assert = require('node:assert')
const mongoose = require('mongoose')
const bcrypt = require('bcrypt')
const jwt = require('jsonwebtoken')
const Kayttaja = require('../models/kayttaja')
const supertest = require('supertest')
const app = require('../app')
const api = supertest(app)
const helper = require('./test_helper')
const Kurssi = require('../models/kurssi')
const Koulu = require('../models/koulu')
const Lukuvuosi = require('../models/lukuvuosi')
const Aine = require('../models/aine')
const config = require('../utils/config')

const TEST_KOULU_ID = new mongoose.Types.ObjectId('69cc1858f37f1373e6e237ba')

let authHeaders = {}
let testAineId

beforeEach(async () => {
  await Kurssi.deleteMany({})
  await Kayttaja.deleteMany({})

  if (!(await Koulu.findById(TEST_KOULU_ID).select('_id').lean())) {
    await new Koulu({
      _id: TEST_KOULU_ID,
      nimi: 'API-testikoulu',
      tila: 'kokeilu',
    }).save()
  }

  let lv = await Lukuvuosi.findOne({ kouluId: TEST_KOULU_ID }).sort({ createdAt: -1 })
  if (!lv) {
    lv = await Lukuvuosi.create({
      name: 'TEST-LV',
      status: 'ACTIVE',
      kouluId: TEST_KOULU_ID,
    })
  }

  let aine = await Aine.findOne().select('_id').lean()
  if (!aine) {
    aine = await Aine.create({ nimi: 'API-testiaine' })
  }
  testAineId = aine._id.toString()

  const passwordHash = await bcrypt.hash('sekret', 10)
  const kayttaja = await Kayttaja.create({
    email: 'root@test.fi',
    nimi: 'root',
    passwordHash,
    koulu: TEST_KOULU_ID,
    rooli: 'school_admin',
  })
  authHeaders = {
    Authorization: `Bearer ${jwt.sign(
      {
        email: kayttaja.email,
        id: kayttaja._id.toString(),
        rooli: kayttaja.rooli,
        koulu: kayttaja.koulu,
      },
      config.SECRET,
    )}`,
  }

  let kurssiObject = new Kurssi({
    ...helper.initialKurssit[0],
    kouluId: TEST_KOULU_ID,
    lukuvuosiId: lv._id,
  })
  await kurssiObject.save()

  kurssiObject = new Kurssi({
    ...helper.initialKurssit[1],
    kouluId: TEST_KOULU_ID,
    lukuvuosiId: lv._id,
  })
  await kurssiObject.save()
})

describe('GET-pyynnön testejä', () => {
  test('kurssit palautetaan jsonina', async () => {
    await api
      .get('/api/kurssit')
      .set(authHeaders)
      .expect(200)
      .expect('Content-Type', /application\/json/)
  })

  test('kaikki kurssit palautetaan', async () => {
    const response = await api
      .get('/api/kurssit')
      .set(authHeaders)

    assert.strictEqual(response.body.length, helper.initialKurssit.length)
  })

  test('tietyn kurssin nimi löytyy', async () => {
    const response = await api
      .get('/api/kurssit')
      .set(authHeaders)

    const contents = response.body.map(r => r.nimi)
    assert(contents.includes('TEST1.1'))
  })
})

describe('Uuden kurssin lisääminen', () => {
  test('uusi kurssi voidaan lisätä', async () => {
    const newKurssi = {
      nimi: 'TEST3.1',
      aste: 'yläkoulu',
      aineId: testAineId,
      opiskelijat: '',
      opettaja: [],
      opetus: [{
        periodi: 1,
        tunnit_viikossa: 3,
        palkki: 'vk',
      }],
    }

    await api
      .post('/api/kurssit')
      .set(authHeaders)
      .send(newKurssi)
      .expect(201)
      .expect('Content-Type', /application\/json/)

    const kurssitLopussa = await helper.kurssitInDb()
    assert.strictEqual(kurssitLopussa.length, helper.initialKurssit.length + 1)

    const contents = kurssitLopussa.map(r => r.nimi)
    assert(contents.includes('TEST3.1'))
  })
})

describe('Kurssin poistaminen', () => {
  test('kurssi voidaan poistaa', async () => {
    const kurssitAlussa = await helper.kurssitInDb()
    const kurssiToDelete = kurssitAlussa[0]

    await api
      .delete(`/api/kurssit/${kurssiToDelete.id}`)
      .set(authHeaders)
      .expect(204)

    const kurssitLopussa = await helper.kurssitInDb()

    const contents = kurssitLopussa.map(r => r.nimi)
    assert(!contents.includes(kurssiToDelete.nimi))

    assert.strictEqual(kurssitLopussa.length, helper.initialKurssit.length - 1)
  })
})

after(async () => {
  await mongoose.connection.close()
})
