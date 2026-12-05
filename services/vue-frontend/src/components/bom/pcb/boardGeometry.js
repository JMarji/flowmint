import { ShapeUtils, Vector2 } from 'three'

const child = (node, name) => node.find(item => Array.isArray(item) && item[0] === name)
const items = (node, name) => node.filter(item => Array.isArray(item) && item[0] === name)
const value = (node, name) => child(node, name)?.[1]
const point = node => node?.slice(1, 3).map(Number)
const xy = (node, name) => point(child(node, name))
const identity = point => point
const tau = 2 * Math.PI

export function parseBoard(source) {
  // Keep unknown KiCad properties as data. Never interpret strings as code.
  const token = /\s+|\(|\)|"(?:[^"\\]|\\[\s\S])*"|[^\s()"]+/y
  const root = []
  const stack = [root]
  while (token.lastIndex < source.length) {
    const match = token.exec(source)
    if (!match) throw new Error('The PCB file contains an incomplete token.')
    const text = match[0]
    if (text === '(') {
      const node = []
      stack.at(-1).push(node)
      stack.push(node)
    } else if (text === ')') {
      if (stack.length === 1) throw new Error('The PCB file has an unmatched parenthesis.')
      stack.pop()
    } else if (text.trim()) {
      stack.at(-1).push(text.startsWith('"') ? text.slice(1, -1).replace(/\\(["\\])/g, '$1') : text)
    }
  }
  if (stack.length !== 1 || root.length !== 1 || root[0][0] !== 'kicad_pcb') {
    throw new Error('This is not a complete KiCad PCB file.')
  }
  return root[0]
}

// KiCad coordinates are y-down and positive rotations are counterclockwise.
function placedAt(origin = [0, 0], degrees = 0) {
  const angle = Number(degrees) * Math.PI / 180
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  return ([x, y]) => [origin[0] + x * cos + y * sin, origin[1] - x * sin + y * cos]
}

function ellipse(center, rx, ry = rx, start = 0, sweep = tau) {
  const fullCircle = Math.min(72, Math.max(16, 12 * Math.sqrt(Math.max(rx, ry))))
  const steps = Math.max(4, Math.ceil(Math.abs(sweep) / tau * fullCircle))
  return Array.from({ length: steps + (sweep === tau ? 0 : 1) }, (_, i) => {
    const angle = start + i / steps * sweep
    return [center[0] + rx * Math.cos(angle), center[1] + ry * Math.sin(angle)]
  })
}

function arc(start, mid, end) {
  const [x, y] = start
  const [u, v] = [mid[0] - x, mid[1] - y]
  const [a, b] = [end[0] - x, end[1] - y]
  const determinant = 2 * (u * b - v * a)
  if (Math.abs(determinant) < 1e-9) return [start, mid, end]
  const du = u * u + v * v
  const da = a * a + b * b
  const center = [x + (du * b - da * v) / determinant, y + (u * da - a * du) / determinant]
  const angle = ([px, py]) => Math.atan2(py - center[1], px - center[0])
  const delta = (from, to) => (to - from + tau) % tau
  const beginning = angle(start)
  let sweep = delta(beginning, angle(end))
  if (delta(beginning, angle(mid)) > sweep) sweep -= tau
  return ellipse(center, Math.hypot(x - center[0], y - center[1]), undefined, beginning, sweep)
}

function polygonPoints(node) {
  return items(child(node, 'pts') ?? [], 'xy').map(point)
}

function rectangle([x, y], [a, b]) {
  return [[x, y], [a, y], [a, b], [x, b]]
}

function roundedRectangle(width, height, radius) {
  const x = width / 2
  const y = height / 2
  if (radius <= 0) return rectangle([-x, -y], [x, y])
  const corners = [[x - radius, y - radius], [-x + radius, y - radius],
    [-x + radius, -y + radius], [x - radius, -y + radius]]
  return corners.flatMap((center, i) => ellipse(center, radius, radius, i * Math.PI / 2, Math.PI / 2))
}

export function buildBoardGeometry(board) {
  const layers = new Map()
  const stack = (child(board, 'layers') ?? []).slice(1).map(entry => entry[1])
  const copper = stack.filter(layer => layer?.endsWith('.Cu'))
  const bounds = [Infinity, Infinity, -Infinity, -Infinity]
  const outlineBounds = [...bounds]

  function batch(layer, kind = 'detail') {
    if (!layer) return null
    const key = layer + ':' + kind
    if (!layers.has(key)) layers.set(key, { layer, kind, vertices: [] })
    return layers.get(key).vertices
  }

  function include(points, box) {
    for (const [x, y] of points) {
      box[0] = Math.min(box[0], x)
      box[1] = Math.min(box[1], y)
      box[2] = Math.max(box[2], x)
      box[3] = Math.max(box[3], y)
    }
  }

  function triangles(target, points) {
    for (const [x, y] of points) target.push(x, -y, 0)
  }

  function draw(layer, points, { width = 0.12, fill = false, closed = false, convex = false, kind = 'detail' } = {}) {
    if (!layer || points.length < 2 || points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return
    const target = batch(layer, kind)
    include(points, bounds)
    if (layer === 'Edge.Cuts') include(points, outlineBounds)
    if (fill) {
      if (convex) {
        for (let i = 1; i + 1 < points.length; i++) triangles(target, [points[0], points[i], points[i + 1]])
        return
      }
      const contour = points.map(([x, y]) => new Vector2(x, y))
      for (const face of ShapeUtils.triangulateShape(contour, [])) {
        triangles(target, face.map(i => points[i]))
      }
      return
    }
    const count = closed ? points.length : points.length - 1
    for (let i = 0; i < count; i++) {
      const [x, y] = points[i]
      const [a, b] = points[(i + 1) % points.length]
      const length = Math.hypot(a - x, b - y)
      if (!length) continue
      const dx = (y - b) * width / (2 * length)
      const dy = (a - x) * width / (2 * length)
      const p = [x + dx, y + dy]
      const q = [x - dx, y - dy]
      const r = [a + dx, b + dy]
      const s = [a - dx, b - dy]
      triangles(target, [p, q, r, q, s, r])
    }
  }

  function graphic(node, transform = identity, layer = value(node, 'layer'), filled = false) {
    const shape = node[0].replace(/^(gr|fp)_/, '')
    const start = xy(node, 'start')
    const end = xy(node, 'end')
    const mid = xy(node, 'mid')
    const center = xy(node, 'center')
    const width = Number(value(node, 'width') ?? value(child(node, 'stroke') ?? [], 'width')) || 0.12
    const fill = filled || ['yes', 'solid'].includes(value(node, 'fill'))
    let points = []
    let closed = false
    if ((shape === 'line' || shape === 'segment') && start && end) points = [start, end]
    if (shape === 'arc' && start && mid && end) points = arc(start, mid, end)
    if (shape === 'arc' && start && !mid && end && value(node, 'angle') !== undefined) {
      const [dx, dy] = [end[0] - start[0], end[1] - start[1]]
      const radius = Math.hypot(dx, dy)
      points = ellipse(start, radius, radius, Math.atan2(dy, dx), -Number(value(node, 'angle')) * Math.PI / 180)
    }
    if (shape === 'rect' && start && end) {
      points = rectangle(start, end)
      closed = true
    }
    if (shape === 'circle' && center && end) {
      points = ellipse(center, Math.hypot(end[0] - center[0], end[1] - center[1]))
      closed = true
    }
    if (shape === 'poly') {
      points = polygonPoints(node)
      closed = true
    }
    draw(layer, points.map(transform), { width, closed, fill: fill && closed })
  }

  function pad(node, transform) {
    const at = child(node, 'at')
    const size = xy(node, 'size')
    if (!size) return
    const [width, height] = size
    const center = transform(point(at) ?? [0, 0])
    // The pad's rotation is board-absolute; only its position is footprint-relative.
    const orient = placedAt(center, at?.[3])
    const shape = node[3]
    const fields = child(node, 'layers')?.slice(1) ?? []
    const targetLayers = new Set(fields.flatMap(layer => layer === '*.Cu' ? copper : layer))
    const ratio = Number(value(node, 'roundrect_rratio')) || 0
    const radius = shape === 'oval' ? Math.min(width, height) / 2 :
      shape === 'roundrect' ? Math.min(width, height) * Math.min(Math.max(ratio, 0), 0.5) : 0
    const border = shape === 'circle' ? ellipse([0, 0], width / 2) : roundedRectangle(width, height, radius)

    for (const layer of targetLayers) {
      if (!layer.endsWith('.Cu') || node[2] === 'np_thru_hole') continue
      draw(layer, border.map(orient), { fill: true, convex: true })
      if (shape === 'custom') {
        const primitives = child(node, 'primitives') ?? []
        for (const primitive of primitives.slice(1)) {
          if (Array.isArray(primitive)) graphic(primitive, orient, layer, value(primitive, 'width') === '0')
        }
      }
    }
    const drill = child(node, 'drill')
    if (!drill) return
    const oval = drill[1] === 'oval'
    const dx = Number(drill[oval ? 2 : 1])
    const dy = oval ? Number(drill[3]) : dx
    if (dx > 0 && dy > 0) {
      const offset = xy(drill, 'offset') ?? [0, 0]
      const hole = roundedRectangle(dx, dy, Math.min(dx, dy) / 2)
      draw('Drills', hole.map(([x, y]) => orient([x + offset[0], y + offset[1]])), { fill: true, convex: true })
    }
  }

  for (const node of board.slice(1)) {
    if (!Array.isArray(node)) continue
    const type = node[0]
    if (type === 'segment' || type === 'arc' || type.startsWith('gr_')) graphic(node)
    if (type === 'zone') {
      for (const fill of items(node, 'filled_polygon')) {
        draw(value(fill, 'layer') ?? value(node, 'layer'), polygonPoints(fill), { fill: true, kind: 'zone' })
      }
    }
    if (type === 'via') {
      const center = xy(node, 'at')
      const radius = Number(value(node, 'size')) / 2
      const drill = Number(value(node, 'drill')) / 2
      if (!center || !(radius > 0)) continue
      const [first, last] = child(node, 'layers')?.slice(1) ?? []
      const begin = copper.indexOf(first)
      const end = copper.indexOf(last)
      const span = begin >= 0 && end >= 0 ? copper.slice(Math.min(begin, end), Math.max(begin, end) + 1) : [first, last]
      for (const layer of new Set(span)) draw(layer, ellipse(center, radius), { fill: true, convex: true })
      if (drill > 0) draw('Drills', ellipse(center, drill), { fill: true, convex: true })
    }
    if (type === 'footprint' || type === 'module') {
      const at = child(node, 'at')
      const transform = placedAt(point(at), at?.[3])
      for (const entry of node) {
        if (!Array.isArray(entry)) continue
        if (entry[0] === 'pad') pad(entry, transform)
        if (entry[0].startsWith('fp_')) graphic(entry, transform)
      }
    }
  }
  return {
    bounds: Number.isFinite(outlineBounds[0]) ? outlineBounds : Number.isFinite(bounds[0]) ? bounds : [-10, -10, 10, 10],
    batches: [...layers.values()].filter(entry => entry.vertices.length).map(entry => ({
      ...entry, vertices: new Float32Array(entry.vertices),
    })),
  }
}
