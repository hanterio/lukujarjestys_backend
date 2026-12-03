const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  puraVuosiluokkaNimesta,
  kohorttiAvain,
  rakennaKopiointi,
} = require('./lukuvuodenKopiointi')

describe('puraVuosiluokkaNimesta', () => {
  it('tunnistaa 7/8/9 nimestä', () => {
    assert.equal(puraVuosiluokkaNimesta('KE_71.1'), 7)
    assert.equal(puraVuosiluokkaNimesta('MA_84.2'), 8)
    assert.equal(puraVuosiluokkaNimesta('BI_91.1'), 9)
    assert.equal(puraVuosiluokkaNimesta('YvKO8.4'), 8)
    assert.equal(puraVuosiluokkaNimesta('YvKO8_9.1 (8lk)'), 8)
    assert.equal(puraVuosiluokkaNimesta('YvKO8_9.1 (9lk)'), 9)
  })
})

describe('rakennaKopiointi opettajat_siirtyvat', () => {
  const kouluId = 'koulu1'
  const lvId = 'lv2'

  it('siirtää MA 7→8 kaikille kasiluokan jaksoille samalla juoksulla', () => {
    const lahde = [
      { nimi: 'MA_71.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['7A'], opettaja: ['VIE'] },
      { nimi: 'MA_72.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['7A'], opettaja: ['VIE'] },
      { nimi: 'MA_73.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['7A'], opettaja: ['VIE'] },
      { nimi: 'MA_81.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['8A'], opettaja: ['AHO'] },
      { nimi: 'MA_82.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['8A'], opettaja: ['AHO'] },
      { nimi: 'MA_83.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['8A'], opettaja: ['AHO'] },
      { nimi: 'MA_84.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['8A'], opettaja: ['AHO'] },
      { nimi: 'MA_91.1', aste: 'yläkoulu', aineId: 'ma', luokka: ['9A'], opettaja: ['X'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.deepEqual(byNimi['MA_71.1'].opettaja, [])
    assert.deepEqual(byNimi['MA_72.1'].opettaja, [])
    assert.deepEqual(byNimi['MA_73.1'].opettaja, [])
    for (const n of ['MA_81.1', 'MA_82.1', 'MA_83.1', 'MA_84.1']) {
      assert.deepEqual(byNimi[n].opettaja, ['VIE'], n)
    }
    assert.deepEqual(byNimi['MA_91.1'].opettaja, ['AHO'])
  })

  it('säilyttää KE-juoksut .1/.2/.3 erillisinä', () => {
    const lahde = [
      { nimi: 'KE_71.1', aste: 'yläkoulu', aineId: 'ke', luokka: ['7A'], opettaja: ['VIE'] },
      { nimi: 'KE_71.2', aste: 'yläkoulu', aineId: 'ke', luokka: ['7A', '7B'], opettaja: ['AHO'] },
      { nimi: 'KE_71.3', aste: 'yläkoulu', aineId: 'ke', luokka: ['7B'], opettaja: ['KIV'] },
      { nimi: 'KE_81.1', aste: 'yläkoulu', aineId: 'ke', luokka: ['8A'], opettaja: ['X'] },
      { nimi: 'KE_81.2', aste: 'yläkoulu', aineId: 'ke', luokka: ['8A', '8B'], opettaja: ['Y'] },
      { nimi: 'KE_81.3', aste: 'yläkoulu', aineId: 'ke', luokka: ['8B'], opettaja: ['Z'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.deepEqual(byNimi['KE_71.1'].opettaja, [])
    assert.deepEqual(byNimi['KE_81.1'].opettaja, ['VIE'])
    assert.deepEqual(byNimi['KE_81.2'].opettaja, ['AHO'])
    assert.deepEqual(byNimi['KE_81.3'].opettaja, ['KIV'])
    assert.equal(kohorttiAvain(lahde[0]).endsWith('|1'), true)
    assert.equal(kohorttiAvain(lahde[1]).endsWith('|2'), true)
  })

  it('identtinen kopio säilyttää opettajat', () => {
    const lahde = [
      { nimi: 'KE_71.1', aste: 'yläkoulu', aineId: 'ke', opettaja: ['VIE'] },
      { nimi: 'BI01.1', aste: 'lukio', aineId: 'bi', opettaja: ['HOL'] },
    ]
    const { docs, yhteenveto } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu', 'lukio'],
      tila: 'identtinen',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    assert.equal(yhteenveto.yläkoulu, 1)
    assert.equal(yhteenveto.lukio, 1)
    assert.deepEqual(docs.find((d) => d.nimi === 'KE_71.1').opettaja, ['VIE'])
    assert.deepEqual(docs.find((d) => d.nimi === 'BI01.1').opettaja, ['HOL'])
  })

  it('suodattaa asteet', () => {
    const lahde = [
      { nimi: 'KE_71.1', aste: 'yläkoulu', aineId: 'ke', opettaja: ['VIE'] },
      { nimi: 'BI01.1', aste: 'lukio', aineId: 'bi', opettaja: ['HOL'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['lukio'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    assert.equal(docs.length, 1)
    assert.equal(docs[0].nimi, 'BI01.1')
    assert.deepEqual(docs[0].opettaja, ['HOL'])
  })

  it('ei siirrä pakollisen KO_71.4 opettajaa valinnaiseen YvKO8.4', () => {
    const aine = 'kotitalous'
    const lahde = [
      { nimi: 'KO_71.4', aste: 'yläkoulu', aineId: aine, luokka: ['7C'], opettaja: ['HAV'] },
      { nimi: 'KO_72.4', aste: 'yläkoulu', aineId: aine, luokka: ['7C'], opettaja: ['HAV'] },
      { nimi: 'KO_81.4', aste: 'yläkoulu', aineId: aine, luokka: ['8C'], opettaja: ['HEL'] },
      { nimi: 'YvKO8.4', aste: 'yläkoulu', aineId: aine, luokka: ['8E', '8F'], opettaja: ['KOX'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.deepEqual(byNimi['KO_81.4'].opettaja, ['HAV'])
    // Ei seiskan Yv-vastinetta → valinnaisen opettajat tyhjiksi
    assert.deepEqual(byNimi['YvKO8.4'].opettaja, [])
    assert.notEqual(kohorttiAvain(lahde[0]), kohorttiAvain(lahde[3]))
  })

  it('siirtää YvTT8_9 (8lk)→(9lk) ilman YvTT8.1-opettajan sekoittumista', () => {
    const aine = 'tt'
    const lahde = [
      { nimi: 'YvTT8.1', aste: 'yläkoulu', aineId: aine, luokka: ['8A'], opettaja: ['MLA'] },
      { nimi: 'YvTT8_9.1 (8lk)', aste: 'yläkoulu', aineId: aine, luokka: ['8B'], opettaja: ['HEN'] },
      { nimi: 'YvTT8_9.1 (9lk)', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['MLA'] },
      { nimi: 'YvTT9.1', aste: 'yläkoulu', aineId: aine, luokka: ['9B'], opettaja: ['HEN'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.deepEqual(byNimi['YvTT8.1'].opettaja, [])
    assert.deepEqual(byNimi['YvTT8_9.1 (8lk)'].opettaja, [])
    assert.deepEqual(byNimi['YvTT8_9.1 (9lk)'].opettaja, ['HEN'])
    assert.deepEqual(byNimi['YvTT9.1'].opettaja, [])
  })
})
