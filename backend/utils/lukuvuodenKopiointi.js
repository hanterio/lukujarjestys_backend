/**
 * Lukuvuoden kurssien kopiointi + yläkoulun opettajien siirto (7→8, 8→9).
 *
 * Rakenne kopioidaan identtisesti. Siirto-tilassa opettajat kohdistetaan
 * kohorttiavaimella (aine + juoksu): esim. MA_71.1/72.1/73.1 → kaikki MA_8x.1.
 */

const ASTEET = ['yläkoulu', 'lukio', 'alakoulu']

const normalisoiAste = (aste) => {
  const a = String(aste || '')
    .trim()
    .toLowerCase()
  if (a === 'ylakoulu' || a === 'yläkoulu') return 'yläkoulu'
  if (a === 'lukio') return 'lukio'
  if (a === 'alakoulu') return 'alakoulu'
  return a
}

/** Poista lopusta "(8lk)", "(kuntosali)" yms. juoksun tunnistusta varten. */
const nimiIlmanHuomautusta = (nimi) =>
  String(nimi || '')
    .trim()
    .replace(/\s*\([^)]*\)\s*$/u, '')
    .trim()

const puraRyhmaNimi = (nimi) => {
  const s = nimiIlmanHuomautusta(nimi)
  const m = s.match(/^(.*)(\.)(\d+)$/)
  if (m && m[1]) {
    return {
      malli: m[1],
      erotin: m[2],
      juoksu: Number(m[3]),
    }
  }
  return { malli: s || '—', erotin: '.', juoksu: null }
}

/**
 * Valinnaisaineet (YvKO8.4, YvLI8.1.1, …) eivät jatka samaa kohorttia
 * pakollisten kurssien (KO_71.4) kanssa, vaikka aineId olisi sama.
 */
const onValinnainen = (nimi) => /^Yv/i.test(String(nimi || '').trim())

/** KE_71.1 → 7, MA_84.2 → 8, YvKO8.4 → 8. Palauttaa null jos ei tunnisteta. */
const puraVuosiluokkaNimesta = (nimi) => {
  const raw = String(nimi || '').trim()
  // "YvKO8_9.1 (8lk)" / "(9lk)" — huomautus voittaa nimen 8_9-ambiguiteetin
  const mHuom = raw.match(/\(\s*([89])\s*\.?\s*lk\s*\)/i)
  if (mHuom) return Number(mHuom[1])
  const s = nimiIlmanHuomautusta(raw)
  const mUnderscore = s.match(/_([789])\d(?:\.|$)/)
  if (mUnderscore) return Number(mUnderscore[1])
  // YvKO8.4 / YvLI8.1.1 — lukunumero aine­koodin jälkeen
  const mYv = s.match(/^Yv[A-Za-zÅÄÖåäö]+([789])(?:[._]|$)/i)
  if (mYv) return Number(mYv[1])
  return null
}

const puraVuosiluokkaLuokasta = (luokka) => {
  if (!Array.isArray(luokka)) return null
  for (const raw of luokka) {
    const m = String(raw || '').trim().match(/^([789])/)
    if (m) return Number(m[1])
  }
  return null
}

const puraVuosiluokka = (kurssi) => {
  const n = puraVuosiluokkaNimesta(kurssi?.nimi)
  if (n) return n
  return puraVuosiluokkaLuokasta(kurssi?.luokka)
}

const aineAvain = (kurssi) => {
  const a = kurssi?.aineId
  if (a != null && a !== '') {
    if (typeof a === 'object') {
      const id = a._id ?? a.id ?? a.$oid
      if (id) return `id:${String(id)}`
    } else {
      return `id:${String(a)}`
    }
  }
  const { malli } = puraRyhmaNimi(kurssi?.nimi)
  const prefix = String(malli).replace(/_?[789]\d.*$/, '').replace(/_+$/, '')
  return `nimi:${prefix.toUpperCase() || '?'}`
}

/**
 * Koodirunko kohorttia varten.
 * - Pakolliset: KO_71 / KO_81 → "KO" (vuosiluokka pois).
 * - Valinnaiset: YvTT8, YvTT8_9 ja YvTT9 pidetään erillään
 *   (8_9-kurssit jatkuvat (8lk)→(9lk) samalla rungolla).
 */
const koodiRunko = (nimi) => {
  const { malli } = puraRyhmaNimi(nimi)
  const m = String(malli || '').toUpperCase()
  if (onValinnainen(nimi)) {
    return `yv:${m || '?'}`
  }
  const stem = m.replace(/_([789])\d$/u, '')
  return `perus:${stem || '?'}`
}

const kohorttiAvain = (kurssi) => {
  const { juoksu } = puraRyhmaNimi(kurssi?.nimi)
  const j = juoksu == null || Number.isNaN(juoksu) ? 'x' : String(juoksu)
  return `${aineAvain(kurssi)}|${koodiRunko(kurssi?.nimi)}|${j}`
}

const normalisoiOpettajat = (lista) => {
  if (!Array.isArray(lista)) return []
  return [...new Set(lista.map((x) => String(x).trim().toUpperCase()).filter(Boolean))]
}

const opettajatSamat = (a, b) => {
  const aa = normalisoiOpettajat(a).sort()
  const bb = normalisoiOpettajat(b).sort()
  if (aa.length !== bb.length) return false
  return aa.every((v, i) => v === bb[i])
}

const kerääOpettajatRyhmasta = (kurssit) => {
  const kaikki = []
  const ryppaatEhdokkaat = []
  let eriOpettajia = false
  let edelliset = null
  for (const k of kurssit) {
    const o = normalisoiOpettajat(k.opettaja)
    if (edelliset != null && !opettajatSamat(edelliset, o) && (edelliset.length > 0 || o.length > 0)) {
      eriOpettajia = true
    }
    if (edelliset == null) edelliset = o
    for (const x of o) {
      if (!kaikki.includes(x)) kaikki.push(x)
    }
    if (Array.isArray(k.opettajaRyppaat) && k.opettajaRyppaat.length > 0) {
      ryppaatEhdokkaat.push(k.opettajaRyppaat)
    }
  }
  let opettajaRyppaat = []
  if (!eriOpettajia && ryppaatEhdokkaat.length > 0) {
    opettajaRyppaat = ryppaatEhdokkaat[0].map((b) =>
      (Array.isArray(b) ? b : []).map((x) => String(x).trim().toUpperCase()).filter(Boolean)
    )
  }
  return { opettaja: kaikki, opettajaRyppaat, eriOpettajia }
}

/**
 * Rakentaa kopioitavat kurssidokumentit (ilman _id).
 * @returns {{ docs: object[], yhteenveto: object, varoitukset: string[], siirrot: object[] }}
 */
const rakennaKopiointi = ({ lahdeKurssit, asteet, tila, kohdeKouluId, kohdeLukuvuosiId }) => {
  const valitut = new Set(
    (Array.isArray(asteet) ? asteet : [])
      .map(normalisoiAste)
      .filter((a) => ASTEET.includes(a))
  )
  if (valitut.size === 0) {
    throw new Error('Valitse vähintään yksi aste (yläkoulu, lukio tai alakoulu).')
  }

  const suodatetut = (lahdeKurssit || []).filter((k) =>
    valitut.has(normalisoiAste(k.aste))
  )

  const docs = suodatetut.map((doc) => ({
    nimi: doc.nimi,
    aste: normalisoiAste(doc.aste) || doc.aste,
    luokka: Array.isArray(doc.luokka) ? [...doc.luokka] : [],
    vvt: doc.vvt != null ? String(doc.vvt) : '',
    opiskelijat: doc.opiskelijat != null ? String(doc.opiskelijat) : '',
    opettaja: normalisoiOpettajat(doc.opettaja),
    opettajaRyppaat: Array.isArray(doc.opettajaRyppaat)
      ? doc.opettajaRyppaat.map((r) =>
        (Array.isArray(r) ? r : []).map((x) => String(x).trim().toUpperCase()).filter(Boolean)
      )
      : [],
    opetus: Array.isArray(doc.opetus)
      ? doc.opetus.map((o) => ({
        periodi: o.periodi,
        palkki: o.palkki,
        tunnit_viikossa: o.tunnit_viikossa,
      }))
      : [],
    lukuvuosiId: kohdeLukuvuosiId,
    aineId: doc.aineId?._id ?? doc.aineId ?? undefined,
    kouluId: kohdeKouluId,
    vvtRyhmaId: doc.vvtRyhmaId && String(doc.vvtRyhmaId).trim()
      ? String(doc.vvtRyhmaId).trim()
      : null,
  }))

  const varoitukset = []
  const siirrot = []

  if (tila === 'opettajat_siirtyvat' && valitut.has('yläkoulu')) {
    const ylaLahde = suodatetut.filter((k) => normalisoiAste(k.aste) === 'yläkoulu')
    const byKohorttiVl = new Map()
    for (const k of ylaLahde) {
      const vl = puraVuosiluokka(k)
      if (!vl) continue
      const key = `${kohorttiAvain(k)}|${vl}`
      if (!byKohorttiVl.has(key)) byKohorttiVl.set(key, [])
      byKohorttiVl.get(key).push(k)
    }

    const opettajatKohortista = (kohortti, vl) => {
      const rows = byKohorttiVl.get(`${kohortti}|${vl}`) || []
      return kerääOpettajatRyhmasta(rows)
    }

    for (const doc of docs) {
      if (normalisoiAste(doc.aste) !== 'yläkoulu') continue
      const vl = puraVuosiluokka(doc)
      const kohortti = kohorttiAvain(doc)

      if (vl === 7) {
        doc.opettaja = []
        doc.opettajaRyppaat = []
        continue
      }

      if (vl === 8) {
        const src = opettajatKohortista(kohortti, 7)
        doc.opettaja = src.opettaja
        doc.opettajaRyppaat = src.opettajaRyppaat
        if (src.eriOpettajia) {
          varoitukset.push(
            `Kohortti ${kohortti} (7→8): lähteellä eri opettajia jaksoissa — yhdistetty: ${src.opettaja.join(', ') || '(tyhjä)'}`
          )
        }
        continue
      }

      if (vl === 9) {
        const src = opettajatKohortista(kohortti, 8)
        doc.opettaja = src.opettaja
        doc.opettajaRyppaat = src.opettajaRyppaat
        if (src.eriOpettajia) {
          varoitukset.push(
            `Kohortti ${kohortti} (8→9): lähteellä eri opettajia jaksoissa — yhdistetty: ${src.opettaja.join(', ') || '(tyhjä)'}`
          )
        }
      }
    }

    // Yhteenveto siirroista esikatseluun (per kohortti + suunta)
    const nahdyt = new Set()
    for (const doc of docs) {
      if (normalisoiAste(doc.aste) !== 'yläkoulu') continue
      const vl = puraVuosiluokka(doc)
      if (vl !== 8 && vl !== 9) continue
      const kohortti = kohorttiAvain(doc)
      const lahdeVl = vl - 1
      const sign = `${kohortti}|${lahdeVl}→${vl}`
      if (nahdyt.has(sign)) continue
      nahdyt.add(sign)
      const lahdeRiv = byKohorttiVl.get(`${kohortti}|${lahdeVl}`) || []
      const kohdeNimet = docs
        .filter(
          (d) =>
            normalisoiAste(d.aste) === 'yläkoulu' &&
            kohorttiAvain(d) === kohortti &&
            puraVuosiluokka(d) === vl
        )
        .map((d) => d.nimi)
      siirrot.push({
        kohortti,
        lahdeVuosiluokka: lahdeVl,
        kohdeVuosiluokka: vl,
        lahdeKurssit: lahdeRiv.map((k) => k.nimi),
        kohdeKurssit: kohdeNimet,
        opettajat: doc.opettaja,
      })
    }
  } else if (tila && tila !== 'identtinen' && tila !== 'opettajat_siirtyvat') {
    throw new Error(`Tuntematon tila: ${tila}`)
  }

  const yhteenveto = { yläkoulu: 0, lukio: 0, alakoulu: 0 }
  for (const d of docs) {
    const a = normalisoiAste(d.aste)
    if (yhteenveto[a] != null) yhteenveto[a] += 1
  }

  return {
    docs,
    yhteenveto,
    varoitukset: [...new Set(varoitukset)],
    siirrot,
  }
}

module.exports = {
  ASTEET,
  normalisoiAste,
  puraRyhmaNimi,
  puraVuosiluokkaNimesta,
  puraVuosiluokka,
  onValinnainen,
  aineAvain,
  koodiRunko,
  kohorttiAvain,
  rakennaKopiointi,
}
