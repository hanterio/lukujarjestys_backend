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

/** 8A, 8B → 9A, 9B kun fromVl=8, toVl=9 */
const bumpLuokka = (luokka, fromVl, toVl) => {
  if (!Array.isArray(luokka) || fromVl == null || toVl == null || fromVl === toVl) {
    return Array.isArray(luokka) ? [...luokka] : []
  }
  const from = String(fromVl)
  const to = String(toVl)
  return luokka.map((raw) => {
    const s = String(raw || '').trim()
    if (!s) return s
    if (s.startsWith(from)) return to + s.slice(from.length)
    return s
  })
}

/**
 * Nostaa kurssinimen vuosiluokkaa (esim. HI_81.2 → HI_91.2, RUB1_81.6 → RUB1_91.6).
 * Huomautus (8lk) → (9lk). Valinnaiset Yv… käsitellään erikseen.
 */
const vaihdaVuosiluokkaNimessa = (nimi, kohdeVl) => {
  const raw = String(nimi || '').trim()
  if (!raw || kohdeVl == null) return raw
  const lahdeVl = puraVuosiluokkaNimesta(raw)
  if (lahdeVl == null || lahdeVl === kohdeVl) return raw

  const huomMatch = raw.match(/(\s*\([^)]*\)\s*)$/u)
  const huom = huomMatch ? huomMatch[1] : ''
  const { malli, erotin, juoksu } = puraRyhmaNimi(raw)

  let uusiMalli = malli
  if (onValinnainen(raw)) {
    uusiMalli = String(malli).replace(
      new RegExp(`^(Yv[A-Za-zÅÄÖåäö]+)(${lahdeVl})(?=[._]|$)`, 'iu'),
      `$1${kohdeVl}`
    )
  } else {
    uusiMalli = String(malli).replace(
      new RegExp(`_(${lahdeVl})(\\d)$`, 'u'),
      `_${kohdeVl}$2`
    )
  }

  let out = uusiMalli
  if (juoksu != null && !Number.isNaN(juoksu)) {
    out += `${erotin}${juoksu}`
  }
  if (huom) {
    out += huom.replace(/\(\s*\d+\s*\.?\s*lk\s*\)/i, `(${kohdeVl}lk)`)
  }
  return out
}

const mapLahdeKurssiDoc = (doc, kohdeKouluId, kohdeLukuvuosiId) => ({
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
  palkki:
    doc.palkki != null && String(doc.palkki).trim()
      ? String(doc.palkki).trim()
      : null,
  lukuvuosiId: kohdeLukuvuosiId,
  aineId: doc.aineId?._id ?? doc.aineId ?? undefined,
  kouluId: kohdeKouluId,
  vvtRyhmaId: doc.vvtRyhmaId && String(doc.vvtRyhmaId).trim()
    ? String(doc.vvtRyhmaId).trim()
    : null,
})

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

/** Ysiluokan eri kurssikoodit samalle aineelle (esim. RUB1_91 ja RUB1_92). */
const kerääYsiluokanKurssimallitAineelle = (docs, aineKey) => {
  const seen = new Set()
  const out = []
  for (const d of docs) {
    if (normalisoiAste(d.aste) !== 'yläkoulu') continue
    if (puraVuosiluokka(d) !== 9) continue
    if (aineAvain(d) !== aineKey) continue
    const { malli, erotin } = puraRyhmaNimi(d.nimi)
    if (seen.has(malli)) continue
    seen.add(malli)
    out.push({ malli, erotin })
  }
  return out
}

const rakennaRyhmaNimiMallista = (malli, juoksu, erotin) => {
  if (juoksu != null && !Number.isNaN(juoksu)) {
    return `${malli}${erotin || '.'}${juoksu}`
  }
  return malli
}

const yleisinOpetusPalkki = (doc) => {
  const counts = new Map()
  for (const o of doc?.opetus || []) {
    const p = String(o?.palkki ?? '').trim()
    if (!p) continue
    const k = p.toLowerCase()
    const cur = counts.get(k) || { n: 0, name: p }
    cur.n += 1
    if (p.localeCompare(cur.name, 'fi') < 0) cur.name = p
    counts.set(k, cur)
  }
  if (counts.size === 0) return ''
  const ranked = [...counts.values()].sort(
    (a, b) => b.n - a.n || a.name.localeCompare(b.name, 'fi')
  )
  return ranked[0].name
}

/** doc.palkki, muuten yleisin opetuspalkki. Tyhjä = ryhmä on oma singleton. */
const palkkiAvainRyhmasta = (doc) => {
  const docP = String(doc?.palkki ?? '').trim()
  if (docP) return docP
  return yleisinOpetusPalkki(doc)
}

const kerääPalkkiMerkkijonot = (doc, into) => {
  const p = String(doc?.palkki ?? '').trim()
  if (p) into.add(p.toLowerCase())
  for (const o of doc?.opetus || []) {
    const op = String(o?.palkki ?? '').trim()
    if (op) into.add(op.toLowerCase())
  }
}

const asetaRyhmanPalkki = (doc, nimi) => {
  doc.palkki = nimi
  if (Array.isArray(doc.opetus)) {
    for (const o of doc.opetus) o.palkki = nimi
  }
}

/** RUB1_91.1 → kurssinumero 1. Jos koodi ei jäsenny, slot on koko malli. */
const kurssipaikkaNimesta = (nimi) => {
  const { malli } = puraRyhmaNimi(nimi)
  const m = String(malli).match(/_([789])(\d)$/u)
  if (!m) return { digit: null, slot: `malli:${malli}` }
  return { digit: Number(m[2]), slot: `nro:${m[2]}` }
}

/** 8lk → 9lk ja _81 → _91. */
const nostaPalkkiKahdeksasta = (palkki) => {
  let s = String(palkki || '')
  s = s.replace(/8(lk)/gi, (_, lk) => `9${lk}`)
  s = s.replace(/_8(\d)/g, '_9$1')
  return s
}

/**
 * Sama lähdepalkki, useita ysiluokan kurssinumeroita.
 * 8lk_RU1 + kohde 1/2 → 9lk_RU1 / 9lk_RU2, jos loppuluku on kasin kurssinumero.
 * YHD → YHD_1 / YHD_2. 8lk_RU3 (eri nauha, kurssi yhä _81) → 9lk_RU3_1 / 9lk_RU3_2.
 */
const jaaPalkkiKohdekurssille = (nostettu, { d, targetDigit, montaKohdetta, slotLabel }) => {
  if (!montaKohdetta) return nostettu
  const m = String(nostettu).match(/^(.*?)(\d+)$/u)
  if (m && d != null && targetDigit != null && Number(m[2]) === d) {
    return `${m[1]}${targetDigit}`
  }
  const suffix = targetDigit != null ? String(targetDigit) : slotLabel
  return `${nostettu}_${suffix}`
}

const varaaUniikkiPalkki = (base, varatutLower) => {
  const vapaa = (nimi) => {
    const k = String(nimi ?? '').trim().toLowerCase()
    return Boolean(k) && !varatutLower.has(k)
  }
  const pohja = String(base || '').trim() || 'Y'
  if (vapaa(pohja)) return pohja
  for (let i = 2; i < 500; i += 1) {
    const c = `${pohja}_${i}`
    if (vapaa(c)) return c
  }
  return `${pohja}_${Date.now()}`
}

/**
 * Kasiluokan yhteinen palkki pysyy ysiluokalla yhdessä kurssinumeron sisällä
 * (RUB1_91.1 ja RUB1_91.2), mutta eri kurssinumero (92) saa oman palkin.
 * Seiskan ja kasin palkkeja ei muuteta eikä niiden nimeä käytetä uudelleen.
 * Ysiluokan ryhmä ilman kasin lähdettä säilyttää palkkinsa.
 */
const sovitaYsiluokanPalkit = (docs) => {
  const blocked78 = new Set()
  const kasiRyhmat = []
  for (const d of docs) {
    if (normalisoiAste(d.aste) !== 'yläkoulu') continue
    const vl = puraVuosiluokka(d)
    if (vl === 7 || vl === 8) kerääPalkkiMerkkijonot(d, blocked78)
    if (vl === 8) kasiRyhmat.push(d)
  }

  const clusters = new Map()
  kasiRyhmat.forEach((d, idx) => {
    const avain = palkkiAvainRyhmasta(d)
    const key = avain ? `p:${avain.toLowerCase()}` : `solo:${idx}:${d.nimi}`
    if (!clusters.has(key)) clusters.set(key, { lahdeNimi: avain, ryhmat: [] })
    clusters.get(key).ryhmat.push(d)
  })

  const varatut = new Set(blocked78)
  const jarjestys = [...clusters.entries()].sort((a, b) => a[0].localeCompare(b[0], 'fi'))

  for (const [, { lahdeNimi, ryhmat }] of jarjestys) {
    if (!lahdeNimi) continue
    const kohortit = new Set(ryhmat.map((r) => kohorttiAvain(r)))
    const descendants = docs.filter(
      (d) =>
        normalisoiAste(d.aste) === 'yläkoulu' &&
        puraVuosiluokka(d) === 9 &&
        kohortit.has(kohorttiAvain(d))
    )
    if (descendants.length === 0) continue

    const digits = ryhmat.map((r) => kurssipaikkaNimesta(r.nimi).digit)
    const dKurssi = digits.length > 0
      && digits.every((n) => n != null && n === digits[0])
      ? digits[0]
      : null

    const bySlot = new Map()
    for (const d of descendants) {
      const paikka = kurssipaikkaNimesta(d.nimi)
      if (!bySlot.has(paikka.slot)) bySlot.set(paikka.slot, { ...paikka, docs: [] })
      bySlot.get(paikka.slot).docs.push(d)
    }

    const montaKohdetta = bySlot.size > 1
    const nostettu = nostaPalkkiKahdeksasta(lahdeNimi)
    const slotit = [...bySlot.values()].sort((a, b) => {
      if (a.digit != null && b.digit != null && a.digit !== b.digit) return a.digit - b.digit
      return String(a.slot).localeCompare(String(b.slot), 'fi')
    })

    for (const slot of slotit) {
      const { malli } = puraRyhmaNimi(slot.docs[0]?.nimi)
      const base = jaaPalkkiKohdekurssille(nostettu, {
        d: dKurssi,
        targetDigit: slot.digit,
        montaKohdetta,
        slotLabel: String(malli || slot.slot).replace(/\s+/g, ''),
      })
      const valittu = varaaUniikkiPalkki(base, varatut)
      varatut.add(valittu.toLowerCase())
      for (const d of slot.docs) asetaRyhmanPalkki(d, valittu)
    }
  }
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

  const docs = suodatetut.map((doc) => mapLahdeKurssiDoc(doc, kohdeKouluId, kohdeLukuvuosiId))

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

    const docNimet = new Set(docs.map((d) => d.nimi))

    const loydaKasiKurssiJuoksulle = (kohortti, juoksu) =>
      docs.find(
        (d) =>
          normalisoiAste(d.aste) === 'yläkoulu' &&
          puraVuosiluokka(d) === 8 &&
          kohorttiAvain(d) === kohortti &&
          puraRyhmaNimi(d.nimi).juoksu === juoksu
      )

    // Kasiluokan ryhmä haarautuu jokaiseen ysiluokan kurssiin (RUB1_81.6 → 91.6 ja 92.6)
    for (const doc of [...docs]) {
      if (normalisoiAste(doc.aste) !== 'yläkoulu') continue
      if (puraVuosiluokka(doc) !== 8) continue
      const { juoksu } = puraRyhmaNimi(doc.nimi)
      const aineKey = aineAvain(doc)
      const ysiMallit = kerääYsiluokanKurssimallitAineelle(docs, aineKey)
      if (ysiMallit.length === 0) continue

      for (const { malli, erotin } of ysiMallit) {
        const kohdeNimi = rakennaRyhmaNimiMallista(malli, juoksu, erotin)
        if (!kohdeNimi || docNimet.has(kohdeNimi)) continue
        const uusi = mapLahdeKurssiDoc(
          {
            ...doc,
            nimi: kohdeNimi,
            luokka: bumpLuokka(doc.luokka, 8, 9),
            opettaja: [],
            opettajaRyppaat: [],
          },
          kohdeKouluId,
          kohdeLukuvuosiId
        )
        docs.push(uusi)
        docNimet.add(kohdeNimi)
      }
    }

    // Ysiluokan luokat kasiluokasta (olemassa olevat väärät luokat korvataan)
    for (const doc of docs) {
      if (normalisoiAste(doc.aste) !== 'yläkoulu') continue
      if (puraVuosiluokka(doc) !== 9) continue
      const juoksu = puraRyhmaNimi(doc.nimi).juoksu
      const kohortti = kohorttiAvain(doc)
      const kasi = loydaKasiKurssiJuoksulle(kohortti, juoksu)
      if (kasi) {
        doc.luokka = bumpLuokka(kasi.luokka, 8, 9)
      }
    }

    sovitaYsiluokanPalkit(docs)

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
  bumpLuokka,
  vaihdaVuosiluokkaNimessa,
  rakennaKopiointi,
}
