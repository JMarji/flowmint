// KiCanvas stores viewer preferences in localStorage, which an opaque frame
// cannot access. Keep those preferences in memory for this frame instead.
const preferences = new Map()
const bundleUrl = document.querySelector('script[data-kicanvas-bundle]').src
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: key => preferences.get(String(key)) ?? null,
    setItem: (key, value) => preferences.set(String(key), String(value)),
    removeItem: key => preferences.delete(String(key)),
  },
})

// The sandboxed frame receives one authenticated file as text, never as markup.
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'flowmint-kicad-file') return

  const { filename, content } = event.data
  const report = (status, detail) => {
    window.parent.postMessage({ type: 'flowmint-kicad-status', status, detail }, event.origin)
  }
  if (!customElements.get('kicanvas-embed') || !document.createElement('canvas').getContext('webgl2')) {
    report('error', 'The viewer requires WebGL 2. Try a browser with hardware acceleration enabled.')
    return
  }

  const viewer = document.createElement('kicanvas-embed')
  viewer.setAttribute('controls', 'full')
  viewer.setAttribute('controlslist', 'nooverlay nodownload')
  const source = document.createElement('kicanvas-source')
  source.setAttribute('name', filename)
  source.textContent = content
  viewer.append(source)

  const observer = new MutationObserver(() => {
    if (viewer.hasAttribute('loading')) return
    observer.disconnect()
    report(viewer.hasAttribute('loaded') ? 'ready' : 'error')
  })
  observer.observe(viewer, { attributes: true, attributeFilter: ['loading', 'loaded'] })
  // Browser extensions can reject promises inside this frame too. Only report
  // asynchronous failures whose stack actually includes the viewer bundle.
  window.addEventListener('unhandledrejection', ({ reason }) => {
    if (typeof reason?.stack === 'string' && reason.stack.includes(bundleUrl + ':')) {
      report('error')
    }
  })
  document.body.append(viewer)
})
