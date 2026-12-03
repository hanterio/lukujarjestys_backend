const Kurssi = require('../models/kurssi')
const Tehtava = require('../models/tehtava')
const Aine = require('../models/aine')

const parseVvt = (v) => parseFloat(String(v ?? '').replace(',', '.')) || 0

const normalisoiOpettajaRyppaat = (kurssi) => {
  const flat = (kurssi?.alkuperaisetOpettajat ?? kurssi?.opettaja ?? [])
    .map((o) => String(o).trim().toUpperCase())
    .filter(Boolean)
  const raw = kurssi?.opettajaRyppaat
  if (!Array.isArray(raw) || raw.length === 0) {
    return flat.map((o) => [o])
  }
  const bundles = raw
    .map((b) =>
      (Array.isArray(b) ? b : [b])
        .map((x) => String(x).trim().toUpperCase())
        .filter(Boolean)
    )
    .filter((b) => b.length > 0)
  const flatSorted = [...flat].sort()
  const bundleSorted = bundles.flat().sort()
  if (
    flatSorted.length !== bundleSorted.length ||
    flatSorted.some((x, i) => x !== bundleSorted[i])
  ) {
    return flat.map((o) => [o])
  }
  return bundles
}

const opettajanOsuusKurssinVvtsta = (kurssi, opettajaKey) => {
  const ope = String(opettajaKey || '').trim().toUpperCase()
  if (!ope) return 0
  const ryhmaVvt = parseVvt(kurssi.vvt)
  const bundles = normalisoiOpettajaRyppaat(kurssi)
  const nBundles = bundles.length || 1
  const bundle = bundles.find((b) => b.includes(ope))
  if (!bundle) return 0
  return ryhmaVvt / nBundles / bundle.length
}

const collapseVvtRyhmatKurssilistalle = (kurssit) => {
  if (!kurssit?.length) return kurssit || []
  const byGroup = new Map()
  const ungrouped = []
  for (const k of kurssit) {
    const gid = k.vvtRyhmaId && String(k.vvtRyhmaId).trim()
    if (!gid) {
      ungrouped.push(k)
      continue
    }
    if (!byGroup.has(gid)) byGroup.set(gid, [])
    byGroup.get(gid).push(k)
  }
  const out = [...ungrouped]
  for (const members of byGroup.values()) {
    const sorted = [...members].sort((a, b) =>
      String(a.id ?? a._id).localeCompare(String(b.id ?? b._id))
    )
    const rep = { ...sorted[0] }
    const maxV = Math.max(...members.map((m) => parseVvt(m.vvt)))
    rep.vvt = String(maxV)
    const opSet = new Set()
    for (const m of members) {
      const ope = m.alkuperaisetOpettajat ?? m.opettaja ?? []
      for (const o of ope) opSet.add(String(o).toUpperCase())
    }
    const opArr = [...opSet]
    rep.opettaja = opArr.length ? opArr : rep.opettaja
    rep.alkuperaisetOpettajat = rep.opettaja
    rep.opettajaRyppaat = undefined
    rep.eiTyomaaraan = members.some((m) => Boolean(m.eiTyomaaraan))
    out.push(rep)
  }
  return out
}

const uniikitKurssitTyomaaraan = (kurssit, aineet) => {
  const kurssitLaskentaan = collapseVvtRyhmatKurssilistalle(kurssit || [])
  const aineMap = Object.fromEntries(
    (aineet || []).map((a) => [String(a._id), a])
  )
  const kieletYksiModuuli = ['venäjä', 'saksa', 'ranska', 'latina']
  const kasitellyt = new Set()
  const uniikitKurssit = []

  kurssitLaskentaan.forEach((kurssi) => {
    const aine = aineMap[String(kurssi.aineId ?? '')]
    const aineNimi = aine?.nimi?.toLowerCase() || ''
    const palkki = kurssi.opetus?.[0]?.palkki
    const onRajoitettuKieli =
      kurssi.aste === 'lukio' &&
      palkki !== 'vk' &&
      kieletYksiModuuli.includes(aineNimi)

    if (onRajoitettuKieli) {
      const periodi = kurssi.opetus?.[0]?.periodi ?? ''
      const palkkiKoodi = kurssi.opetus?.[0]?.palkki ?? ''
      ;(kurssi.alkuperaisetOpettajat || kurssi.opettaja || []).forEach((opettaja) => {
        const key = `${opettaja}_${periodi}_${palkkiKoodi}_${aineNimi}`
        if (!kasitellyt.has(key)) {
          kasitellyt.add(key)
          uniikitKurssit.push(kurssi)
        }
      })
    } else {
      uniikitKurssit.push(kurssi)
    }
  })

  return uniikitKurssit
}

const laskeOpettajaKurssiVvt = (kurssit, aineet) => {
  const data = {}
  const uniikitKurssit = uniikitKurssitTyomaaraan(kurssit, aineet)

  uniikitKurssit.forEach((kurssi) => {
    if (kurssi.eiTyomaaraan) return
    const opettajat = kurssi.alkuperaisetOpettajat || kurssi.opettaja || []
    opettajat.forEach((opettaja) => {
      const isollaOpe = String(opettaja).toUpperCase()
      const kurssiVvt = opettajanOsuusKurssinVvtsta(kurssi, isollaOpe)
      data[isollaOpe] = (data[isollaOpe] || 0) + kurssiVvt
    })
  })

  return data
}

const normalisoiKurssiRivi = (k) => ({
  ...k,
  id: String(k.id ?? k._id ?? ''),
  opettaja: Array.isArray(k.opettaja) ? [...k.opettaja] : [],
})

/**
 * Laskee opettajien VVT-yhteensä (kurssit + ei-rahana-tehtävät).
 * @param {object} opts.overrideById - { [kurssiId]: { eiTyomaaraan?, vvt?, opettaja? } }
 */
async function laskeOpettajienVvtYhteensa (kouluId, lukuvuosiId, { overrideById = {} } = {}) {
  if (!kouluId || !lukuvuosiId) return {}

  const [kurssitRaw, tehtavat, aineet] = await Promise.all([
    Kurssi.find({ kouluId, lukuvuosiId }).lean(),
    Tehtava.find({ kouluId, lukuvuosiId }).lean(),
    Aine.find({}).lean(),
  ])

  const kurssit = kurssitRaw.map((k) => {
    const rivi = normalisoiKurssiRivi(k)
    const override = overrideById[rivi.id]
    return override ? { ...rivi, ...override } : rivi
  })

  const kurssiSummat = laskeOpettajaKurssiVvt(kurssit, aineet)
  const yhteensa = { ...kurssiSummat }

  for (const tehtava of tehtavat) {
    if (tehtava.rahana) continue
    const ope = String(tehtava.opettaja || '').trim().toUpperCase()
    if (!ope) continue
    yhteensa[ope] = (yhteensa[ope] || 0) + parseVvt(tehtava.vvt)
  }

  return yhteensa
}

module.exports = {
  laskeOpettajienVvtYhteensa,
  parseVvt,
}
