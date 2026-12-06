<template>
  <section class="pcb-preview" aria-label="PCB preview">
    <div v-if="layers.length" class="pcb-toolbar">
      <div class="pcb-actions" aria-label="Board view">
        <button type="button" :aria-pressed="side === 'front'" @click="setSide('front')">Front</button>
        <button type="button" :aria-pressed="side === 'back'" @click="setSide('back')">Back</button>
        <button type="button" aria-label="Zoom out" @click="zoom(0.8)">−</button>
        <button type="button" aria-label="Zoom in" @click="zoom(1.25)">+</button>
        <button type="button" @click="fit(true)">Fit board</button>
      </div>
      <details>
        <summary>Layers</summary>
        <div class="pcb-layers">
          <label v-for="layer in layers" :key="layer">
            <input v-model="visibleLayers" type="checkbox" :value="layer">
            <span class="layer-swatch" :style="{ background: layerColor(layer) }" aria-hidden="true"></span>
            {{ layer }}
          </label>
        </div>
      </details>
    </div>
    <div ref="viewport" class="pcb-viewport"></div>
    <p v-if="empty" class="pcb-empty">This board has no previewable geometry.</p>
  </section>
</template>

<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue'
import {
  BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial,
  OrthographicCamera, Scene, WebGLRenderer,
} from 'three'
import { MapControls } from 'three/addons/controls/MapControls.js'

const props = defineProps({ content: { type: String, default: '' } })
const emit = defineEmits(['bom', 'stage', 'ready', 'error'])
const viewport = ref(null)
const side = ref('front')
const layers = ref([])
const visibleLayers = ref([])
const empty = ref(false)
const background = '#10171e'
const colors = {
  'Edge.Cuts': '#f8db81', 'F.Cu': '#ed765f', 'B.Cu': '#69a4f5', 'F.SilkS': '#f5f5ec',
  'B.SilkS': '#b9dae8', 'Drills': '#10171e',
}
const innerColors = ['#6adebb', '#ebb670', '#aeb2fd', '#dd91c4']
let worker
let resizeObserver
let renderer
let controls
let camera
let scene
let layout
let canvas
let context
let batches = []
let boardBounds
let frame
let pixelRatio
let height
let width
let firstFrame = true

function layerColor(layer) {
  const inner = /^In(\d+)\.Cu$/.exec(layer)
  return colors[layer] ?? (inner ? innerColors[(Number(inner[1]) - 1) % innerColors.length] : '#aab9c4')
}

function batchOrder({ layer, kind }) {
  if (layer === 'Drills') return 3
  if (layer === 'Edge.Cuts' || layer.endsWith('.SilkS')) return 2
  return kind === 'zone' ? 0 : 1
}

function queueDraw() {
  if (frame !== undefined) return
  frame = requestAnimationFrame(() => {
    frame = undefined
    try {
      if (renderer) renderer.render(scene, camera)
      else drawCanvas()
      if (firstFrame) {
        firstFrame = false
        emit('ready')
      }
    } catch {
      emit('error', 'The browser could not draw this PCB preview.')
    }
  })
}

function drawCanvas() {
  const scale = pixelRatio * width * camera.zoom / (camera.right - camera.left)
  context.resetTransform()
  context.fillStyle = background
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.setTransform(
    side.value === 'front' ? scale : -scale, 0, 0, -scale,
    canvas.width / 2 - camera.position.x * scale, canvas.height / 2 + camera.position.y * scale,
  )
  for (const batch of batches) {
    if (!visibleLayers.value.includes(batch.layer)) continue
    context.globalAlpha = batch.kind === 'zone' ? 0.3 : 1
    context.fillStyle = layerColor(batch.layer)
    for (const path of batch.paths ??= makeCanvasPaths(batch.vertices)) context.fill(path)
  }
  context.globalAlpha = 1
}

function makeCanvasPaths(vertices) {
  // Bounding path size avoids quadratic rasterization on large copper layers.
  const paths = []
  const chunkSize = 9 * 512
  for (let start = 0; start < vertices.length; start += chunkSize) {
    const path = new Path2D()
    const end = Math.min(vertices.length, start + chunkSize)
    for (let i = start; i < end; i += 9) {
      path.moveTo(vertices[i], vertices[i + 1])
      path.lineTo(vertices[i + 3], vertices[i + 4])
      path.lineTo(vertices[i + 6], vertices[i + 7])
      path.closePath()
    }
    paths.push(path)
  }
  return paths
}

function fit(reset = false) {
  if (!camera) return
  width = Math.max(1, viewport.value.clientWidth)
  height = Math.max(1, viewport.value.clientHeight)
  const [minX, minY, maxX, maxY] = boardBounds
  const aspect = width / height
  const halfHeight = Math.max(maxY - minY, (maxX - minX) / aspect, 1) * 0.6
  camera.left = -halfHeight * aspect
  camera.right = halfHeight * aspect
  camera.top = halfHeight
  camera.bottom = -halfHeight
  if (reset) {
    const x = (minX + maxX) / 2 * (side.value === 'front' ? 1 : -1)
    const y = -(minY + maxY) / 2
    camera.position.set(x, y, 10)
    controls.target.set(x, y, 0)
    camera.zoom = 1
    controls.update()
  }
  camera.updateProjectionMatrix()
  if (renderer) renderer.setSize(width, height, false)
  else {
    canvas.width = Math.round(width * pixelRatio)
    canvas.height = Math.round(height * pixelRatio)
  }
  queueDraw()
}

function zoom(multiplier) {
  if (!camera) return
  camera.zoom = Math.min(controls.maxZoom, Math.max(controls.minZoom, camera.zoom * multiplier))
  camera.updateProjectionMatrix()
  queueDraw()
}

function setSide(next) {
  side.value = next
  const prefix = next === 'front' ? 'F.' : 'B.'
  visibleLayers.value = layers.value.filter(layer =>
    layer === 'Edge.Cuts' || layer === 'Drills' || layer === prefix + 'Cu' || layer === prefix + 'SilkS',
  )
  if (!visibleLayers.value.length) visibleLayers.value = layers.value.slice(0, 1)
  if (layout) layout.scale.x = next === 'front' ? 1 : -1
  fit(true)
}

function initRenderer(model) {
  emit('stage', 'rendering')
  boardBounds = model.bounds
  batches = model.batches.sort((first, second) => batchOrder(first) - batchOrder(second))
  empty.value = !batches.length
  layers.value = [...new Set(batches.map(batch => batch.layer))].sort()
  pixelRatio = Math.min(window.devicePixelRatio || 1, 2)

  // Running without WebGL must not prevent the user from inspecting a board.
  canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { antialias: true })
  if (gl) {
    try {
      renderer = new WebGLRenderer({ canvas, context: gl })
    } catch {
      canvas = document.createElement('canvas')
    }
  }
  if (renderer) {
    renderer.setPixelRatio(pixelRatio)
    renderer.setClearColor(background)
    scene = new Scene()
    layout = new Group()
    scene.add(layout)
    for (const [index, batch] of batches.entries()) {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new BufferAttribute(batch.vertices, 3))
      const material = new MeshBasicMaterial({
        color: layerColor(batch.layer), side: DoubleSide, depthTest: false,
        depthWrite: false, transparent: true, opacity: batch.kind === 'zone' ? 0.3 : 1,
      })
      batch.mesh = new Mesh(geometry, material)
      batch.mesh.renderOrder = index
      layout.add(batch.mesh)
    }
    canvas.addEventListener('webglcontextlost', showContextError)
  } else {
    context = canvas.getContext('2d')
    if (!context) throw new Error('No canvas renderer is available.')
  }
  canvas.setAttribute('aria-label', 'Board drawing. Drag to pan and scroll to zoom.')
  canvas.setAttribute('role', 'img')
  viewport.value.append(canvas)
  camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
  controls = new MapControls(camera, canvas)
  controls.enableRotate = false
  controls.screenSpacePanning = true
  controls.zoomToCursor = true
  controls.minZoom = 0.2
  controls.maxZoom = 100
  controls.addEventListener('change', queueDraw)
  setSide('front')
  resizeObserver = new ResizeObserver(() => fit())
  resizeObserver.observe(viewport.value)
}

function showContextError() {
  emit('error', 'The graphics context was lost. Switch projects and reopen this board to retry.')
}

watch(visibleLayers, selected => {
  for (const batch of batches) {
    if (batch.mesh) batch.mesh.visible = selected.includes(batch.layer)
  }
  if (camera) queueDraw()
})

onMounted(() => {
  watch(() => props.content, content => {
    if (!content) return
    emit('stage', 'parsing')
    try {
      worker = new Worker(new URL('./board.worker.js', import.meta.url), { type: 'module' })
    } catch {
      emit('error', 'The PCB reader could not start.')
      return
    }
    worker.onmessage = ({ data }) => {
      if (data.stage) {
        emit('bom', data.bom)
        emit('stage', data.stage)
        return
      }
      worker.terminate()
      worker = undefined
      if (data.error) {
        emit('error', data.error)
        return
      }
      try {
        initRenderer(data.model)
      } catch {
        emit('error', 'The browser could not initialize the PCB preview.')
      }
    }
    worker.onerror = () => emit('error', 'The PCB reader could not start.')
    worker.postMessage(content)
  }, { immediate: true })
})

onUnmounted(() => {
  worker?.terminate()
  resizeObserver?.disconnect()
  controls?.dispose()
  cancelAnimationFrame(frame)
  canvas?.removeEventListener('webglcontextlost', showContextError)
  for (const { mesh } of batches) {
    mesh?.geometry.dispose()
    mesh?.material.dispose()
  }
  renderer?.dispose()
  renderer?.forceContextLoss()
})
</script>

<style scoped>
.pcb-preview { position: relative; display: flex; flex-direction: column; height: clamp(25rem, 65vh, 52rem); }
.pcb-toolbar, .pcb-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .35rem; }
.pcb-toolbar { justify-content: space-between; padding: .6rem; background: var(--surface); }
button, summary { padding: .35rem .55rem; border: 1px solid var(--border); border-radius: .4rem; background: var(--surface-2); color: var(--text); font-size: .8rem; cursor: pointer; }
button[aria-pressed="true"] { color: var(--mint); background: var(--mint-dim); }
details { position: relative; }
.pcb-layers { position: absolute; z-index: 1; right: 0; top: 100%; width: max-content; max-height: 15rem; overflow: auto; padding: .5rem; border: 1px solid var(--border); border-radius: .4rem; background: var(--surface); }
.pcb-layers label { display: flex; gap: .4rem; align-items: center; padding: .2rem; font-size: .8rem; }
.layer-swatch { width: .65rem; height: .65rem; border: 1px solid var(--border); border-radius: .15rem; }
.pcb-viewport { min-height: 0; flex: 1; }
.pcb-viewport :deep(canvas) { display: block; width: 100%; height: 100%; touch-action: none; }
.pcb-empty { position: absolute; inset: 50% 0 auto; text-align: center; color: var(--text-muted); }
</style>
