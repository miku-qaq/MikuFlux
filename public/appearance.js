// Runs before the first paint, even if React or the 3D bundle is still loading.
;(() => {
  const root = document.documentElement
  const native = window.__mfAppearance
  let mode = native?.mode
  if (!native) {
    try {
      mode = JSON.parse(localStorage.getItem('mf-preferences') || '{}')?.appearance
    } catch {}
  }
  if (mode !== 'light' && mode !== 'dark') mode = 'system'
  const system = native?.system ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  root.dataset.appearance = mode
  root.dataset.theme = mode === 'system' ? system : mode
})()
