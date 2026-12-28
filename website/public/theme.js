// Run before first paint on both the landing page and its standalone web demo.
;(() => {
  const root = document.documentElement
  const isDemo = !root.hasAttribute('data-theme')
  const requested = isDemo && new URLSearchParams(location.search).get('theme')
  let saved
  try {
    saved = localStorage.getItem('mikuflux-website-theme')
  } catch {
    // Storage can be disabled. The controls still work for the current page.
  }
  const mode = requested === 'dark' || requested === 'light' ? requested : saved
  root.dataset.theme = mode === 'dark' ? 'dark' : 'light'
  if (isDemo) {
    root.dataset.appearance = root.dataset.theme
  } else {
    const preload = document.createElement('link')
    preload.rel = 'preload'
    preload.as = 'image'
    preload.href = root.dataset.theme === 'dark' ? './img/processor.webp' : './img/processor-light.webp'
    document.head.append(preload)
  }
})()
