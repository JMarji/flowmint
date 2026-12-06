<template>
  <section class="workspace" aria-label="KiCad workspace">
    <aside class="project-sidebar">
      <h2>KiCad projects</h2>
      <form class="upload" @submit.prevent="uploadProject">
        <label for="kicad-files">Upload project files</label>
        <input
          id="kicad-files"
          ref="fileInput"
          type="file"
          accept=".kicad_pcb,.kicad_sch,.kicad_pro"
          multiple
          required
          :disabled="uploading || loadingProjects"
        >
        <small>Include a .kicad_pcb board. Project and schematic files are optional.</small>
        <label for="kicad-project-name">Project name <small>(optional)</small></label>
        <input id="kicad-project-name" v-model.trim="projectName" type="text" maxlength="255" :disabled="uploading">
        <button class="upload-button" type="submit" :disabled="uploading || loadingProjects">
          {{ uploading ? 'Uploading…' : 'Upload project' }}
        </button>
      </form>
      <p v-if="projectError" role="alert" class="error">{{ projectError }}</p>
      <p v-if="loadingProjects" role="status">Loading projects…</p>
      <button v-else-if="listFailed" type="button" @click="loadProjects">Retry loading projects</button>
      <p v-else-if="!projects.length">No saved projects yet.</p>
      <nav v-if="projects.length" class="project-list" aria-label="Saved KiCad projects">
        <button
          v-for="project in projects"
          :key="project.id"
          type="button"
          :aria-current="project.id === activeProject?.id ? 'true' : undefined"
          @click="selectProject(project)"
        >
          <i class="pi pi-microchip" aria-hidden="true"></i>
          <span>{{ project.name }}</span>
        </button>
      </nav>
    </aside>

    <div class="viewer-panel">
      <div class="viewer-header">
        <div>
          <h2>KiCad viewer</h2>
          <p v-if="activeProject">{{ activeProject.name }}</p>
        </div>
        <div v-if="viewableFiles.length > 1" class="file-select">
          <label for="kicad-view-file">File</label>
          <select id="kicad-view-file" v-model="selectedFile">
            <option v-for="file in viewableFiles" :key="file">{{ file }}</option>
          </select>
        </div>
      </div>
      <div class="viewport" :class="{ empty: !selectedFile || viewerError }">
        <p v-if="!activeProject && !loadingProjects">Upload a KiCad project to view its board here.</p>
        <div v-else-if="previewStage" class="viewer-message">
          <div class="preview-progress">
            <p role="status">{{ previewStage }}</p>
            <progress
              aria-label="KiCad preview progress"
              :value="downloadTotal ? downloadedBytes : undefined"
              :max="downloadTotal || 1"
            ></progress>
            <p v-if="viewerStatus === 'downloading' && downloadedBytes" class="download-progress">
              {{ downloadTotal ? Math.floor(downloadedBytes / downloadTotal * 100) + '%' : formatBytes(downloadedBytes) + ' downloaded' }}
            </p>
            <p v-if="slowPreview">Large files can take longer to open.</p>
          </div>
        </div>
        <p v-else-if="viewerError" class="viewer-message error" role="alert">{{ viewerError }}</p>
        <PcbPreview
          v-if="selectedFile && isPcb && !viewerError"
          :key="activeProject.id + ':' + selectedFile"
          :content="fileContent"
          :class="{ opening: viewerStatus !== 'ready' }"
          @bom="boardBom = $event"
          @stage="viewerStatus = $event"
          @ready="showViewerReady"
          @error="showViewerError"
        />
        <iframe
          v-else-if="selectedFile && !viewerError"
          :key="activeProject.id + ':' + selectedFile"
          ref="viewerFrame"
          :title="'KiCad viewer for ' + selectedFile"
          :src="viewerUrl"
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          :class="{ opening: viewerStatus !== 'ready' }"
        ></iframe>
      </div>
      <BoardBom v-if="boardBom" :bom="boardBom" :filename="selectedFile" @use-csv="emit('useBom', $event)" />
    </div>
  </section>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import api from '@/utils/api'
import BoardBom from './pcb/BoardBom.vue'

const emit = defineEmits(['useBom'])
const projectEndpoint = '/api/bom/projects'
const viewerUrl = import.meta.env.BASE_URL + 'kicad/viewer.html'
const projects = ref([])
const activeProject = ref(null)
const selectedFile = ref('')
const isPcb = computed(() => selectedFile.value.endsWith('.kicad_pcb'))
const fileInput = ref(null)
const projectName = ref('')
const viewerFrame = ref(null)
const frameReady = ref(false)
const fileContent = ref('')
const boardBom = ref(null)
const downloadedBytes = ref(0)
const downloadTotal = ref(0)
const loadingProjects = ref(true)
const listFailed = ref(false)
const uploading = ref(false)
const projectError = ref('')
const viewerStatus = ref('')
const viewerError = ref('')
const slowPreview = ref(false)
let slowPreviewTimer
const PcbPreview = defineAsyncComponent({
  loader: () => import('./pcb/PcbPreview.vue'),
  onError(_error, _retry, fail) {
    if (isPcb.value) showViewerError('The PCB viewer could not start. Reload the page and try again.')
    fail()
  },
})
// Files are immutable and this cache lives only as long as this workspace view.
const previewCache = new Map()
const maxCachedCharacters = 8 * 1024 * 1024
let cachedCharacters = 0

const previewStage = computed(() => ({
  downloading: `Downloading ${selectedFile.value}…`,
  starting: 'Starting the KiCad viewer…',
  parsing: 'Reading the KiCad file…',
  geometry: 'Preparing board layers…',
  rendering: 'Rendering the preview…',
})[viewerStatus.value])

function formatBytes(bytes) {
  return bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KiB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function rememberPreview(key, content) {
  if (content.length > maxCachedCharacters) return
  while (cachedCharacters + content.length > maxCachedCharacters || previewCache.size >= 4) {
    const oldest = previewCache.keys().next().value
    cachedCharacters -= previewCache.get(oldest).length
    previewCache.delete(oldest)
  }
  previewCache.set(key, content)
  cachedCharacters += content.length
}

const viewableFiles = computed(() => activeProject.value?.files.filter(
  file => file.endsWith('.kicad_pcb') || file.endsWith('.kicad_sch'),
) ?? [])

function selectProject(project) {
  if (activeProject.value?.id === project.id) return
  activeProject.value = project
  selectedFile.value = project.files.find(file => file.endsWith('.kicad_pcb')) ?? ''
}

function errorMessage(error, fallback) {
  const detail = error.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

async function loadProjects() {
  loadingProjects.value = true
  listFailed.value = false
  projectError.value = ''
  try {
    const { data } = await api.get(projectEndpoint)
    projects.value = data
    if (data.length && !activeProject.value) selectProject(data[0])
  } catch (error) {
    listFailed.value = true
    projectError.value = errorMessage(error, 'Could not load saved KiCad projects.')
  } finally {
    loadingProjects.value = false
  }
}

async function uploadProject() {
  projectError.value = ''
  const files = Array.from(fileInput.value.files)
  if (!files.some(file => file.name.endsWith('.kicad_pcb'))) {
    projectError.value = 'Select at least one .kicad_pcb board.'
    return
  }
  if (files.length > 50 || files.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024) {
    projectError.value = 'Select up to 50 KiCad files, totaling no more than 25 MiB.'
    return
  }
  const body = new FormData()
  for (const file of files) body.append('files', file)
  if (projectName.value) body.append('name', projectName.value)
  uploading.value = true
  try {
    const { data } = await api.post(projectEndpoint, body)
    projects.value = [data, ...projects.value]
    selectProject(data)
    fileInput.value.value = ''
    projectName.value = ''
  } catch (error) {
    projectError.value = errorMessage(error, 'Could not upload the KiCad project.')
  } finally {
    uploading.value = false
  }
}

watch([() => activeProject.value?.id, selectedFile], async ([projectId, filename], _, onCleanup) => {
  clearTimeout(slowPreviewTimer)
  slowPreview.value = false
  frameReady.value = false
  fileContent.value = ''
  boardBom.value = null
  viewerError.value = ''
  downloadedBytes.value = 0
  downloadTotal.value = 0
  if (!projectId || !filename) return

  const cacheKey = `${projectId}:${filename}`
  slowPreviewTimer = setTimeout(() => { slowPreview.value = true }, 8000)
  const cached = previewCache.get(cacheKey)
  if (cached !== undefined) {
    previewCache.delete(cacheKey)
    previewCache.set(cacheKey, cached)
    viewerStatus.value = 'starting'
    fileContent.value = cached
    return
  }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  viewerStatus.value = 'downloading'
  try {
    const { data } = await api.get(`${projectEndpoint}/${projectId}/file`, {
      params: { filename },
      responseType: 'text',
      signal: controller.signal,
      onDownloadProgress({ loaded, total, lengthComputable }) {
        if (controller.signal.aborted || viewerStatus.value !== 'downloading') return
        downloadedBytes.value = loaded
        downloadTotal.value = lengthComputable && total >= loaded ? total : 0
      },
    })
    if (!controller.signal.aborted) {
      downloadTotal.value = 0
      viewerStatus.value = 'starting'
      rememberPreview(cacheKey, data)
      fileContent.value = data
    }
  } catch (error) {
    if (!controller.signal.aborted) showViewerError(errorMessage(error, 'Could not open this KiCad file.'))
  }
})

function showViewerError(detail = 'The viewer could not render this file. Try opening it in KiCad.') {
  clearTimeout(slowPreviewTimer)
  viewerStatus.value = 'error'
  viewerError.value = detail
}

function showViewerReady() {
  clearTimeout(slowPreviewTimer)
  viewerStatus.value = 'ready'
}

watch([fileContent, frameReady], ([content, initialized]) => {
  if (isPcb.value || !content || !initialized) return
  viewerStatus.value = 'parsing'
  viewerFrame.value.contentWindow.postMessage({
    type: 'flowmint-kicad-file',
    filename: selectedFile.value,
    content,
  }, '*') // The sandbox gives the viewer an opaque origin.
})

function handleViewerStatus(event) {
  if (event.source !== viewerFrame.value?.contentWindow || event.origin !== 'null') return
  if (event.data?.type !== 'flowmint-kicad-status') return
  if (event.data.status === 'initialized') {
    frameReady.value = true
  } else if (event.data.status === 'rendering') {
    viewerStatus.value = 'rendering'
  } else if (event.data.status === 'ready') {
    showViewerReady()
  } else if (event.data.status === 'error') {
    showViewerError(event.data.detail)
  }
}

onMounted(() => {
  window.addEventListener('message', handleViewerStatus)
  loadProjects()
})
onUnmounted(() => {
  window.removeEventListener('message', handleViewerStatus)
  clearTimeout(slowPreviewTimer)
})
</script>

<style scoped>
.workspace {
  display: grid;
  grid-template-columns: minmax(12rem, 15rem) minmax(0, 1fr);
  gap: 1rem;
  margin-top: 1.5rem;
  color: var(--text);
}
.project-sidebar, .viewer-panel {
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 1rem;
  overflow: hidden;
}
.project-sidebar, .viewer-header { padding: 1rem; }
h2 { margin: 0; font-size: 1rem; }
p, small, .file-select { color: var(--text-muted); font-size: .8rem; }
p { margin: .35rem 0 0; overflow-wrap: anywhere; }
.upload { display: grid; gap: .5rem; margin: 1rem 0; font-size: .8rem; }
.upload input { min-width: 0; width: 100%; color: var(--text-muted); }
button, select, .upload input[type="text"], .upload input::file-selector-button {
  padding: .45rem .6rem;
  border: 1px solid var(--border);
  border-radius: .45rem;
  color: var(--text);
  background: var(--surface-2);
}
button, select, .upload input::file-selector-button {
  cursor: pointer;
}
.upload-button { color: #080c0b; background: var(--mint); font-weight: 700; }
button:disabled { opacity: .5; cursor: not-allowed; }
.project-list { display: grid; gap: .35rem; }
.project-list button { display: flex; gap: .5rem; align-items: baseline; text-align: left; }
.project-list span { overflow-wrap: anywhere; }
.project-list button[aria-current] { background: var(--mint-dim); color: var(--mint); }
.viewer-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }
.file-select { display: grid; gap: .2rem; max-width: 100%; }
.file-select select { width: 100%; }
.viewport { position: relative; min-height: 12rem; background: #171a20; }
.empty, .viewer-message { display: grid; place-items: center; padding: 1rem; }
.viewer-message { position: absolute; inset: 0; text-align: center; z-index: 1; }
.preview-progress { display: grid; gap: .65rem; width: min(100%, 19rem); }
.preview-progress progress { width: 100%; height: .65rem; accent-color: var(--mint); }
.preview-progress [role="status"] { color: var(--text); }
.download-progress { font-variant-numeric: tabular-nums; }
.error { color: #fca5a5; }
iframe { display: block; width: 100%; height: clamp(25rem, 65vh, 52rem); border: 0; }
.opening { visibility: hidden; }
@media (max-width: 680px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .project-list { max-height: 11rem; overflow-y: auto; }
}
</style>
