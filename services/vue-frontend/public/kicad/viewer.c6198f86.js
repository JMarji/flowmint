// KiCanvas stores viewer preferences in localStorage, which an opaque frame
// cannot access. Keep those preferences in memory for this frame instead.
const preferences = new Map()
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: key => preferences.get(String(key)) ?? null,
    setItem: (key, value) => preferences.set(String(key), String(value)),
    removeItem: key => preferences.delete(String(key)),
  },
})

// Deferred scripts have run by this point; don't wait for optional font downloads.
window.addEventListener('DOMContentLoaded', () => {
  window.parent.postMessage({ type: 'flowmint-kicad-status', status: 'initialized' }, '*')
}, { once: true })

// The sandboxed frame receives one authenticated file as text, never as markup.
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'flowmint-kicad-file') return

  const { filename, content } = event.data
  const report = (status, detail) => {
    window.parent.postMessage({ type: 'flowmint-kicad-status', status, detail }, event.origin)
  }
  if (!customElements.get('kicanvas-embed')) {
    report('error', 'The KiCad viewer did not load. Reload the page and try again.')
    return
  }
  const context = document.createElement('canvas').getContext('webgl2')
  if (!context) {
    report('error', 'The viewer requires WebGL 2. Try a browser with hardware acceleration enabled.')
    return
  }
  context.getExtension('WEBGL_lose_context')?.loseContext()

  const viewer = document.createElement('kicanvas-embed')
  viewer.setAttribute('controls', 'full')
  viewer.setAttribute('controlslist', 'nooverlay nodownload')
  const source = document.createElement('kicanvas-source')
  source.setAttribute('name', filename)
  source.textContent = content
  viewer.append(source)

  viewer.addEventListener('flowmint-kicad-first-frame', () => report('ready'), { once: true })
  viewer.addEventListener('flowmint-kicad-render-error', () => report('error'), { once: true })
  const observer = new MutationObserver(() => {
    if (viewer.hasAttribute('loading')) return
    observer.disconnect()
    if (!viewer.hasAttribute('loaded')) report('error')
  })
  observer.observe(viewer, { attributes: true, attributeFilter: ['loading', 'loaded'] })
  viewer.addEventListener('flowmint-kicad-parsed', () => report('rendering'), { once: true })
  document.body.append(viewer)
})
