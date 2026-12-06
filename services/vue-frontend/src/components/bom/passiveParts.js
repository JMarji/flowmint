const types = {
  capacitor: {
    label: 'Capacitor',
    checks: 'voltage rating, dielectric, tolerance, polarity, and package',
  },
  resistor: {
    label: 'Resistor',
    checks: 'power rating, tolerance, temperature coefficient, and package',
  },
  inductor: {
    label: 'Inductor',
    checks: 'current and saturation ratings, DCR, tolerance, and package',
  },
  ferrite: {
    label: 'Ferrite bead',
    checks: 'impedance at the specified frequency, current rating, DCR, and package',
  },
  thermistor: {
    label: 'Thermistor',
    checks: 'NTC/PTC type, resistance at the specified temperature, curve, and package',
  },
}

const typePatterns = [
  ['ferrite', /\bferrite beads?\b/],
  ['thermistor', /\bthermistors?\b|\b(?:ntc|ptc)\b/],
  ['capacitor', /\b(?:capacitors?|mlcc)\b/],
  ['resistor', /\bresistors?\b/],
  ['inductor', /\b(?:inductors?|chokes?)\b/],
]
const referenceTypes = { C: 'capacitor', R: 'resistor', L: 'inductor', FB: 'ferrite', RT: 'thermistor' }
const packageCode = /(?:^|[^\w])(01005|0201|0402|0603|0805|1008|1206|1210|1812|2010|2512)(?=[^\w]|$)/
const multipliers = { '': 1, p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, M: 1e6, G: 1e9 }
const complexPart = /\b(?:array|network|potentiometer|trimmer|variable|coupled|common[ -]mode|feed[ -]?through)\b/i

function typeFromText(text) {
  const normalized = (text || '').toLowerCase().replace(/_/g, ' ')
  return typePatterns.find(([, pattern]) => pattern.test(normalized))?.[0]
}

function typeFromReferences(references) {
  const prefixes = references.match(/\b[A-Za-z]+(?=\d)/g) ?? []
  const unique = new Set(prefixes.map(prefix => referenceTypes[prefix.toUpperCase()]))
  return unique.size === 1 ? unique.values().next().value : undefined
}

function nominalValue(text, type) {
  const normalized = (text || '').replace(/[µμ]/g, 'u').replace(/Ω/g, 'Ω')
  const unit = type === 'capacitor' ? 'F' : type === 'inductor' ? 'H' : 'Ω'
  const pattern = unit === 'F' ? /(?<![\w.])(\d*\.?\d+)\s*([pnum]?)\s*[fF]\b/ :
    unit === 'H' ? /(?<![\w.])(\d*\.?\d+)\s*([pnum]?)\s*[hH]\b/ :
      /(?<![\w.])(\d*\.?\d+)\s*([mMkKG]?)\s*(?:Ω|ohms?)(?!\w)/i
  const match = pattern.exec(normalized)
  if (match) {
    const prefix = match[2].trim().replace('K', 'k')
    if (prefix in multipliers) return { number: Number(match[1]), prefix, unit }
  }
  // Common KiCad shorthand: 4k7, 0R, 10k, 4u7. Do not read an MPN as a value.
  const short = /^(\d+(?:\.\d+)?)([RrKkMGpnum])(\d*)(?=$|\s|[;,])/.exec(normalized.trim())
  if (!short) return null
  const prefix = { R: '', r: '', K: 'k' }[short[2]] ?? short[2]
  if (!(unit === 'Ω' ? ['', 'm', 'k', 'M', 'G'] : ['p', 'n', 'u', 'm']).includes(prefix)) return null
  const number = Number(short[1] + (short[3] ? '.' + short[3] : ''))
  return Number.isFinite(number) ? { number, prefix, unit } : null
}

export function identifyPassive(part) {
  const reference = part.reference || ''
  const footprint = part.footprint || ''
  const referenceType = typeFromReferences(reference)
  const designation = typeFromText(part.description) || typeFromText(part.value)
  // Prefer named library families. For CSV rows with an active designator,
  // stray words such as "resistor" in an IC feature list are not evidence.
  const footprintType = typeFromText(footprint)
  const specialized = (designation === 'ferrite' && referenceType === 'inductor') ||
    (designation === 'thermistor' && referenceType === 'resistor')
  const type = specialized
    ? designation
    : footprintType || referenceType || (!reference ? designation : undefined)
  if (!type) return null

  const nominal = nominalValue(part.value, type) || nominalValue(part.description, type)
  const packageName = packageCode.exec(footprint.replace(/_/g, ' '))?.[1] ?? ''
  return {
    type,
    ...types[type],
    nominal: nominal ? `${nominal.number} ${nominal.prefix.replace('u', 'µ')}${nominal.unit}` : '',
    nominalKey: nominal ? (nominal.number * multipliers[nominal.prefix]).toPrecision(10) : '',
    packageName,
    canCompare: Boolean(nominal) && ['capacitor', 'resistor', 'inductor'].includes(type) &&
      !complexPart.test(`${part.description || ''} ${footprint.replace(/_/g, ' ')}`),
  }
}

export function passiveSearchLinks(passive) {
  const keyword = [passive.nominal, passive.packageName, passive.label].filter(Boolean).join(' ')
  return [
    { name: 'DigiKey', url: `https://www.digikey.com/en/products/result?${new URLSearchParams({ keywords: keyword })}` },
    { name: 'Mouser', url: `https://www.mouser.com/en/c/passive-components/?${new URLSearchParams({ q: keyword })}` },
  ]
}
