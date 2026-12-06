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

  it('haarauttaa RUB1_81.6 kaikkiin ysiluokan RUB-kursseihin (91.6 ja 92.6)', () => {
    const aine = 'rub'
    const lahde = [
      { nimi: 'RUB1_71.1', aste: 'yläkoulu', aineId: aine, luokka: ['7A'], opettaja: ['OLD'] },
      { nimi: 'RUB1_81.1', aste: 'yläkoulu', aineId: aine, luokka: ['8A'], opettaja: ['LOT'] },
      { nimi: 'RUB1_81.6', aste: 'yläkoulu', aineId: aine, luokka: ['8A'], opettaja: ['LOT'] },
      { nimi: 'RUB1_91.1', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['X'] },
      { nimi: 'RUB1_92.1', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['Y'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.ok(byNimi['RUB1_91.6'], 'RUB1_91.6 pitäisi luoda')
    assert.ok(byNimi['RUB1_92.6'], 'RUB1_92.6 pitäisi luoda')
    assert.deepEqual(byNimi['RUB1_91.6'].luokka, ['9A'])
    assert.deepEqual(byNimi['RUB1_92.6'].luokka, ['9A'])
    assert.deepEqual(byNimi['RUB1_91.6'].opettaja, ['LOT'])
    assert.deepEqual(byNimi['RUB1_92.6'].opettaja, ['LOT'])
    assert.deepEqual(byNimi['RUB1_91.1'].opettaja, ['LOT'])
    assert.deepEqual(byNimi['RUB1_92.1'].opettaja, ['LOT'])
  })

  it('nostaa HI_91.2 luokat kasiluokasta (8A,8B → 9A,9B)', () => {
    const aine = 'hi'
    const lahde = [
      { nimi: 'HI_71.2', aste: 'yläkoulu', aineId: aine, luokka: ['7B'], opettaja: ['A'] },
      { nimi: 'HI_81.2', aste: 'yläkoulu', aineId: aine, luokka: ['8A', '8B'], opettaja: ['B'] },
      { nimi: 'HI_91.2', aste: 'yläkoulu', aineId: aine, luokka: ['9B'], opettaja: ['C'] },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const hi92 = docs.find((d) => d.nimi === 'HI_91.2')
    assert.deepEqual(hi92.luokka, ['9A', '9B'])
    assert.deepEqual(hi92.opettaja, ['B'])
  })

  it('ei jätä uusia RUB .6 -ryhmiä kasiluokan palkille', () => {
    const aine = 'rub'
    const opetus = [{ periodi: '1', palkki: 'RUB1_81.6', tunnit_viikossa: 2 }]
    const lahde = [
      {
        nimi: 'RUB1_81.6',
        aste: 'yläkoulu',
        aineId: aine,
        luokka: ['8A'],
        opettaja: ['LOT'],
        palkki: 'RUB1_81.6',
        opetus,
      },
      { nimi: 'RUB1_91.1', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['X'], palkki: 'R91' },
      { nimi: 'RUB1_92.1', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['Y'], palkki: 'R92' },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.equal(byNimi['RUB1_91.6'].palkki, 'RUB1_91.6_1')
    assert.equal(byNimi['RUB1_92.6'].palkki, 'RUB1_91.6_2')
    assert.notEqual(byNimi['RUB1_91.6'].palkki, byNimi['RUB1_92.6'].palkki)
    assert.equal(byNimi['RUB1_81.6'].palkki, 'RUB1_81.6')
    assert.equal(byNimi['RUB1_81.6'].opetus[0].palkki, 'RUB1_81.6')
    assert.equal(byNimi['RUB1_91.6'].opetus[0].palkki, 'RUB1_91.6_1')
    assert.equal(byNimi['RUB1_91.6'].opetus[0].tunnit_viikossa, 2)
    assert.equal(byNimi['RUB1_92.6'].opetus[0].palkki, 'RUB1_91.6_2')
    assert.equal(byNimi['RUB1_91.1'].palkki, 'R91')
    assert.equal(byNimi['RUB1_92.1'].palkki, 'R92')
  })

  it('jakaa 8lk_RU1 kurssinumeroittain 9lk_RU1 ja 9lk_RU2', () => {
    const aine = 'rub'
    const opetus = (palkki) => [{ periodi: '1', palkki, tunnit_viikossa: 2 }]
    const ryhma = (nimi, palkki, luokka = ['8A']) => ({
      nimi,
      aste: 'yläkoulu',
      aineId: aine,
      luokka,
      opettaja: ['LOT'],
      palkki,
      opetus: opetus(palkki),
    })
    const lahde = [
      ryhma('RUB1_81.1', '8lk_RU1'),
      ryhma('RUB1_81.2', '8lk_RU1'),
      ryhma('RUB1_81.3', '8lk_RU3'),
      { nimi: 'RUB1_91.1', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['X'], palkki: 'VANHA91' },
      { nimi: 'RUB1_92.1', aste: 'yläkoulu', aineId: aine, luokka: ['9A'], opettaja: ['Y'], palkki: 'VANHA92' },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.equal(byNimi['RUB1_91.1'].palkki, '9lk_RU1')
    assert.equal(byNimi['RUB1_91.2'].palkki, '9lk_RU1')
    assert.equal(byNimi['RUB1_92.1'].palkki, '9lk_RU2')
    assert.equal(byNimi['RUB1_92.2'].palkki, '9lk_RU2')
    assert.notEqual(byNimi['RUB1_91.1'].palkki, byNimi['RUB1_92.1'].palkki)
    assert.notEqual(byNimi['RUB1_91.1'].palkki, '8lk_RU1')
    assert.equal(byNimi['RUB1_81.1'].palkki, '8lk_RU1')
    assert.equal(byNimi['RUB1_81.2'].palkki, '8lk_RU1')
    assert.equal(byNimi['RUB1_81.1'].opetus[0].palkki, '8lk_RU1')
    assert.equal(byNimi['RUB1_91.2'].opetus[0].palkki, '9lk_RU1')
    assert.equal(byNimi['RUB1_91.2'].opetus[0].tunnit_viikossa, 2)
    assert.equal(byNimi['RUB1_91.3'].palkki, '9lk_RU3_1')
    assert.notEqual(byNimi['RUB1_91.3'].palkki, '9lk_RU1')
    assert.equal(byNimi['RUB1_81.3'].palkki, '8lk_RU3')
  })

  it('jakaa jaetun YHD-palkin kurssinumeron mukaan', () => {
    const lahde = [
      {
        nimi: 'HI_81.2',
        aste: 'yläkoulu',
        aineId: 'hi',
        luokka: ['8A', '8B'],
        opettaja: ['B'],
        palkki: 'YHD',
      },
      {
        nimi: 'RUB1_81.1',
        aste: 'yläkoulu',
        aineId: 'rub',
        luokka: ['8A'],
        opettaja: ['LOT'],
        palkki: 'YHD',
      },
      {
        nimi: 'HI_91.2',
        aste: 'yläkoulu',
        aineId: 'hi',
        luokka: ['9B'],
        opettaja: ['C'],
        palkki: 'VANHA',
      },
      {
        nimi: 'RUB1_91.1',
        aste: 'yläkoulu',
        aineId: 'rub',
        luokka: ['9A'],
        opettaja: ['X'],
        palkki: 'MUU',
      },
      {
        nimi: 'RUB1_92.1',
        aste: 'yläkoulu',
        aineId: 'rub',
        luokka: ['9A'],
        opettaja: ['Y'],
        palkki: 'TOINEN',
      },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'opettajat_siirtyvat',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    const byNimi = Object.fromEntries(docs.map((d) => [d.nimi, d]))
    assert.equal(byNimi['HI_91.2'].palkki, 'YHD_1')
    assert.equal(byNimi['RUB1_91.1'].palkki, 'YHD_1')
    assert.equal(byNimi['RUB1_92.1'].palkki, 'YHD_2')
    assert.notEqual(byNimi['RUB1_91.1'].palkki, byNimi['RUB1_92.1'].palkki)
    assert.equal(byNimi['HI_81.2'].palkki, 'YHD')
    assert.equal(byNimi['RUB1_81.1'].palkki, 'YHD')
  })

  it('kopioi palkki-kentän', () => {
    const lahde = [
      {
        nimi: 'KE_71.1',
        aste: 'yläkoulu',
        aineId: 'ke',
        palkki: 'KE_71.1',
        opettaja: ['V'],
      },
    ]
    const { docs } = rakennaKopiointi({
      lahdeKurssit: lahde,
      asteet: ['yläkoulu'],
      tila: 'identtinen',
      kohdeKouluId: kouluId,
      kohdeLukuvuosiId: lvId,
    })
    assert.equal(docs[0].palkki, 'KE_71.1')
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
