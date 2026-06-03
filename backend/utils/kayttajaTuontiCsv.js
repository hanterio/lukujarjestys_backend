const { normalizeOpetunnus } = require('./opetunnus')

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseCsvRivit(teksti) {
  const rivit = []
  for (const line of String(teksti || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const row = []
    let cur = ''
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === ';') {
        row.push(cur.trim())
        cur = ''
      } else {
        cur += ch
      }
    }
    row.push(cur.trim())
    rivit.push(row)
  }
  return rivit
}

function normalisoiOtsikko(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

function deriveNimiFromEmail(email) {
  const local = String(email || '').split('@')[0] || ''
  if (!local) return email
  return local
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
    .filter(Boolean)
    .join(' ')
}

/**
 * @param {string} csvText UTF-8, erotin ;
 * @returns {{ rows: object[], parseVirheet: { rivi: number, viesti: string }[] }}
 */
function parseKayttajaTuontiCsv(csvText) {
  const parseVirheet = []
  const table = parseCsvRivit(csvText)
  if (!table.length) {
    return { rows: [], parseVirheet: [{ rivi: 1, viesti: 'Tiedosto on tyhjä' }] }
  }

  const header = table[0].map(normalisoiOtsikko)
  const col = (names) => {
    for (const n of names) {
      const i = header.indexOf(normalisoiOtsikko(n))
      if (i >= 0) return i
    }
    return -1
  }

  const emailCol = col(['email', 'sähköposti', 'sahkoposti'])
  const opetunnusCol = col(['opetunnus', 'ope', 'opelyhenne', 'tunnus'])
  const etuCol = col(['etunimi', 'etu'])
  const sukuCol = col(['sukunimi', 'suku'])

  if (emailCol < 0) {
    return {
      rows: [],
      parseVirheet: [
        {
          rivi: 1,
          viesti: 'Otsikkoriviltä puuttuu email-sarake (esim. email;opetunnus)',
        },
      ],
    }
  }

  const rows = []
  for (let r = 1; r < table.length; r++) {
    const line = table[r]
    const riviNum = r + 1
    const emailRaw = line[emailCol]
    const email = String(emailRaw || '').trim().toLowerCase()
    if (!email) {
      parseVirheet.push({ rivi: riviNum, viesti: 'Sähköposti puuttuu' })
      continue
    }
    if (!EMAIL_RE.test(email)) {
      parseVirheet.push({ rivi: riviNum, viesti: `Kelvoton sähköposti: ${emailRaw}` })
      continue
    }

    /** undefined = sarake puuttuu; null = tyhjä solu */
    let opetunnus = undefined
    if (opetunnusCol >= 0) {
      const rawOp = line[opetunnusCol]
      if (rawOp == null || String(rawOp).trim() === '') {
        opetunnus = null
      } else {
        const parsed = normalizeOpetunnus(rawOp)
        if (!parsed.ok) {
          parseVirheet.push({ rivi: riviNum, viesti: parsed.error })
          continue
        }
        opetunnus = parsed.value
      }
    }

    const etu = etuCol >= 0 ? String(line[etuCol] || '').trim() : ''
    const suku = sukuCol >= 0 ? String(line[sukuCol] || '').trim() : ''
    let nimi = [etu, suku].filter(Boolean).join(' ').trim()
    if (!nimi) nimi = deriveNimiFromEmail(email)

    rows.push({ riviNum, email, opetunnus, etunimi: etu || undefined, sukunimi: suku || undefined, nimi })
  }

  return { rows, parseVirheet }
}

module.exports = { parseKayttajaTuontiCsv, deriveNimiFromEmail, parseCsvRivit }
