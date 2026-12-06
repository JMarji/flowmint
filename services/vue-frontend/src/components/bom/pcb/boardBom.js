const partNumberFields = ['mpn', 'manufacturerpartnumber', 'manufacturerpn', 'mfrpartnumber', 'mfgpartnumber', 'partnumber']
const naturalOrder = new Intl.Collator(undefined, { numeric: true })
const normalizeField = name => name.toLowerCase().replace(/[^a-z0-9]/g, '')

function readFootprint(node) {
  const fields = new Map()
  const attributes = new Set()
  for (const item of node) {
    if (!Array.isArray(item)) continue
    const [type, name, content] = item
    if (type === 'attr') item.slice(1).forEach(attr => attributes.add(attr))
    // Older boards stored Reference and Value as footprint text.
    if (type === 'fp_text' && (name === 'reference' || name === 'value') && !fields.has(name)) {
      fields.set(name, content?.trim() ?? '')
    }
    if (type === 'property' && typeof name === 'string' && typeof content === 'string') {
      fields.set(normalizeField(name), content.trim())
    }
  }
  if (attributes.has('exclude_from_bom')) return { excluded: 'excludedFromBom' }
  if (attributes.has('dnp')) return { excluded: 'doNotPopulate' }
  return {
    reference: fields.get('reference') ?? '',
    description: fields.get('description') ?? '',
    value: fields.get('value') ?? '',
    footprint: node[1] ?? '',
    manufacturer: fields.get('manufacturer') || fields.get('mfr') || '',
    part_number: partNumberFields.map(field => fields.get(field))
      .find(part => part && part !== '~' && !part.includes('${')) ?? '',
  }
}

export function extractBoardBom(board) {
  const groups = new Map()
  const skipped = { excludedFromBom: 0, doNotPopulate: 0 }
  for (const node of board) {
    if (!Array.isArray(node) || !['footprint', 'module'].includes(node[0])) continue
    const { reference, excluded, ...part } = readFootprint(node)
    if (excluded) {
      skipped[excluded]++
      continue
    }
    // Group sourced parts by identity, not by nominal value. Group unsourced
    // parts only for review; they are not treated as distributor matches.
    const key = JSON.stringify(part.part_number
      ? [part.manufacturer.toLowerCase(), part.part_number.toLowerCase()]
      : ['', part.manufacturer, part.value, part.footprint, part.description])
    if (!groups.has(key)) groups.set(key, { ...part, quantity: 0, references: [], footprints: new Set() })
    const row = groups.get(key)
    row.quantity++
    row.footprints.add(part.footprint)
    if (reference) row.references.push(reference)
  }
  const rows = [...groups.values()].map(({ references, footprints, ...part }) => ({
    ...part,
    footprint: [...footprints].filter(Boolean).join(', '),
    reference: references.sort(naturalOrder.compare).join(', '),
  })).sort((a, b) => naturalOrder.compare(a.reference, b.reference))
  return { rows, skipped }
}

export function boardBomCsv(rows, { spreadsheet = false } = {}) {
  const columns = ['part_number', 'quantity', 'reference', 'description', 'manufacturer', 'value', 'footprint']
  function quote(value) {
    let cell = String(value).replace(/[\r\n]+/g, ' ')
    if (spreadsheet && typeof value === 'string' && /^[\s]*[=+\-@]/.test(cell)) cell = "'" + cell
    return '"' + cell.replace(/"/g, '""') + '"'
  }
  return [columns.join(','), ...rows.map(row => columns.map(column => quote(
    column === 'description' ? row.description || row.value : row[column],
  )).join(','))].join('\n')
}
