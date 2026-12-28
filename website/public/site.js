const $ = (selector) => document.querySelector(selector)
const all = (selector) => [...document.querySelectorAll(selector)]
const nav = $('#nav')
const toggle = $('#toggle')
const demo = $('#demo')
const zoom = $('#zoom')
const slides = all('[data-view]')
const labels = (zh, english) => (en ? english : zh)
const preview = $('#preview')
const root = document.documentElement
// Stop repainting the SVG when visitors scroll down to the demo or downloads.
const chip = $('.package')
if (chip && 'IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => {
    chip.classList.toggle('paused', !entry.isIntersecting)
  }).observe(chip)
}
const modes = all('[data-mode]')
const views = [
  {
    file: 'logical-peers',
    title: ['沿着连线，找到每张卡的位置', 'Trace the path between GPUs'],
    text: [
      '选中一张 GPU，查看它与 CPU、PCIe 总线和其他卡的连接关系。图中为四卡模拟数据。',
      'Select a GPU to see how it connects to the CPU, PCIe buses and other devices in a simulated four-GPU host.',
    ],
    anchor: '从整机查看训练过程',
  },
  {
    file: 'training-steps',
    title: ['回到某一步，逐层查看训练过程', 'Step through a training run'],
    text: [
      '按日志顺序回放前向、反向和参数更新。选中某一步，对照当时的 Loss 与硬件负载。图中为模拟训练日志。',
      'Replay the forward pass, backward pass and optimizer updates as recorded in the log. Compare loss and hardware load in this simulated run.',
    ],
    anchor: '看模型一步步训练',
  },
  {
    file: 'distributed-moe',
    title: ['看清 Token 被分给了哪些专家', 'Follow tokens across experts'],
    text: [
      '沿着路由图查看专家分发，点选曲线定位事件。这个样例来自 Mac 上两个 CPU 进程的训练记录。',
      'Inspect expert assignments and select a curve to find a routing event. This example was recorded using two CPU processes on a Mac.',
    ],
    anchor: '从整机查看训练过程',
  },
  {
    file: 'connections',
    title: ['一次连接多台训练服务器', 'Bring your cluster into one view'],
    text: [
      '批量连接 SSH 主机，或一键恢复上次监控的服务器。图中使用模拟主机，启动时自动重连默认关闭。',
      'Connect to SSH hosts in batches or restore your last set of monitored servers. Automatic reconnection is off by default. All hosts shown are simulated.',
    ],
    anchor: '一键连接和启动重连',
  },
]
let active = 0
let en = false
let layout = 0
const statusModes = all('.status-options button')
const statusPanel = $('.status-panel')
const reading = $('.menu-reading')
const showPanel = $('#show-panel')
const description = statusPanel.alt
function expandPanel(open) {
  reading.setAttribute('aria-expanded', String(open))
  showPanel.hidden = open
  statusPanel.setAttribute('aria-hidden', String(!open))
}
reading.onclick = () => expandPanel(!showPanel.hidden)
showPanel.onclick = () => {
  expandPanel(true)
  reading.focus({ preventScroll: true })
}
function showStatus(index) {
  layout = index
  statusModes.forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)))
  const idle = labels('16 卡空闲', '16 idle')
  const overview = labels('4 台', '4 hosts') + ' · ' + idle + ' · GPU 26%'
  $('.menu-reading span').textContent = [overview, idle, 'GPU 26%', ''][index]
}
statusModes.forEach((button, index) => {
  button.onclick = () => {
    showStatus(index)
    expandPanel(true)
  }
})
const fullTabs = slides.map((button, index) => {
  const item = document.createElement('button')
  item.textContent = button.textContent
  item.dataset.en = button.querySelector('span').dataset.en
  item.onclick = () => showView(index)
  $('.gallery-nav').append(item)
  return item
})

function showView(index) {
  active = index
  const view = views[active]
  const locale = Number(en)
  for (const group of [slides, fullTabs])
    group.forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === active)))
  const src = './img/' + view.file + '-' + root.dataset.theme + '.webp'
  if (preview.getAttribute('src') !== src) {
    preview.src = src
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      preview.animate([{ opacity: 0.42 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' })
    }
  }
  preview.alt = view.title[locale]
  $('#feature-title').textContent = view.title[locale]
  $('#feature-text').textContent = view.text[locale]
  $('#guide').href = 'https://github.com/miku-qaq/MikuFlux#' + view.anchor
  if (zoom.open) renderZoom()
}
for (const tab of slides) {
  tab.onclick = () => showView(Number(tab.dataset.view))
  tab.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    showView((active + (e.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length)
    slides[active].focus()
  }
}
function demoUrl(cards) {
  const query = new URLSearchParams({ lang: en ? 'en' : 'zh', theme: root.dataset.theme })
  if (cards) query.set('count', String(cards))
  return './demo/?' + query
}
function showTheme(mode) {
  root.dataset.theme = mode
  $('meta[name="theme-color"]').content = mode === 'dark' ? '#06090d' : '#ffffff'
  for (const button of modes) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
    button.title = button.getAttribute('aria-label')
  }
  for (const link of all('[data-try]')) link.href = demoUrl()
  statusPanel.src = './img/status-' + labels('zh', 'en') + '-' + mode + '.webp'
  statusPanel.alt = labels(description, statusPanel.dataset.description)
  showStatus(layout)
  showView(active)
}
for (const button of modes) {
  button.onclick = () => {
    showTheme(button.dataset.mode)
    try {
      localStorage.setItem('mikuflux-website-theme', button.dataset.mode)
    } catch {
      // Keep the in-memory selection when persistence is unavailable.
    }
  }
}
function setLanguage(useEnglish) {
  en = useEnglish
  document.documentElement.lang = en ? 'en' : 'zh-CN'
  document.title = en ? 'MikuFlux · GPU monitoring and training replay' : 'MikuFlux · GPU 监控与训练回放'
  for (const element of all('[data-en]')) {
    element.dataset.zh ??= element.textContent
    element.textContent = en ? element.dataset.en : element.dataset.zh
  }
  for (const element of all('[data-label-en]')) {
    element.dataset.labelZh ??= element.getAttribute('aria-label')
    element.setAttribute('aria-label', en ? element.dataset.labelEn : element.dataset.labelZh)
  }
  $('#language span').textContent = en ? '中文' : 'EN'
  $('#language').setAttribute('aria-label', en ? '切换为中文' : 'Switch to English')
  showTheme(root.dataset.theme)
}
const url = new URL(location.href)
setLanguage(url.searchParams.get('lang') === 'en')
$('#language').onclick = () => {
  setLanguage(!en)
  const next = new URL(location.href)
  if (en) next.searchParams.set('lang', 'en')
  else next.searchParams.delete('lang')
  history.replaceState(null, '', next)
  markLocation()
}
function menu(open) {
  nav.classList.toggle('open', open)
  toggle.setAttribute('aria-expanded', String(open))
  $('#toggle use').setAttribute('href', open ? '#close' : '#menu')
}
toggle.onclick = () => menu(!nav.classList.contains('open'))
document.addEventListener('click', (e) => {
  if (!toggle.contains(e.target) && nav.classList.contains('open')) menu(false)
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && nav.classList.contains('open')) {
    menu(false)
    toggle.focus()
  }
})
const links = all('nav a')
function markLocation() {
  const atEnd = Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 2
  const atDownload =
    location.hash === '#downloads' &&
    $('#downloads').getBoundingClientRect().top >= $('header').offsetHeight - 2
  const current = atEnd
    ? links.find((a) => a.hash === (atDownload ? '#downloads' : '#faq'))
    : links.findLast((a) => $(a.hash).getBoundingClientRect().top < innerHeight * 0.32) || links[0]
  for (const a of links) {
    if (a === current) a.setAttribute('aria-current', 'location')
    else a.removeAttribute('aria-current')
  }
}
window.addEventListener('scroll', markLocation, { passive: true })
window.addEventListener('hashchange', markLocation)
window.addEventListener('resize', markLocation)
window.addEventListener('pageshow', markLocation)
markLocation()
for (const dialog of all('dialog')) {
  dialog.querySelector('.dismiss').onclick = () => dialog.close()
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      dialog.close()
  })
}

// The large view and the page share one active screenshot.
const scroller = $('.zoom-scroll')
const largeImage = $('#zoom img')
const zoomSize = $('#zoom-size')
function setScaleLabel(button, enlarged) {
  button.setAttribute('aria-pressed', String(enlarged))
  button.querySelector('span').textContent = enlarged ? labels('适配', 'Fit') : labels('放大', 'Zoom')
  button.querySelector('use').setAttribute('href', enlarged ? '#expand' : '#magnify')
}
function sizeImage(enlarged, x = 0.5, y = 0.5) {
  setScaleLabel(zoomSize, enlarged)
  scroller.classList.toggle('enlarged', enlarged)
  if (enlarged) {
    const w = scroller.clientWidth,
      h = scroller.clientHeight
    const ratio = largeImage.naturalWidth / largeImage.naturalHeight || 1.6
    largeImage.style.width = Math.max(1040, Math.min(w, h * ratio) * 1.8) + 'px'
    scroller.scrollLeft = largeImage.offsetWidth * x - w / 2
    scroller.scrollTop = largeImage.offsetHeight * y - h / 2
  } else {
    largeImage.style.removeProperty('width')
    scroller.scrollTo(0, 0)
  }
}
function renderZoom() {
  zoom.querySelector('strong').textContent = preview.alt
  largeImage.src = preview.src
  largeImage.alt = preview.alt
  sizeImage(false)
}
function stepSlide(by) {
  showView((active + by + views.length) % views.length)
}
$('.screen').onclick = () => {
  zoom.showModal()
  renderZoom()
}
zoomSize.onclick = () => sizeImage(!scroller.classList.contains('enlarged'))
zoom.onkeydown = (event) => {
  if (scroller.classList.contains('enlarged') || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  stepSlide(event.key === 'ArrowRight' ? 1 : -1)
  if (fullTabs.includes(document.activeElement)) fullTabs[active].focus()
}
// Only capture a deliberate horizontal swipe. The rest of the page scrolls normally.
function swipe(el) {
  let start
  el.addEventListener(
    'touchstart',
    (e) => {
      start = e.touches.length === 1 ? e.touches[0] : null
    },
    { passive: true },
  )
  el.addEventListener('touchend', (e) => {
    if (!start || e.touches.length || scroller.classList.contains('enlarged')) return
    const dx = e.changedTouches[0].clientX - start.clientX
    const dy = e.changedTouches[0].clientY - start.clientY
    start = null
    if (Math.abs(dx) > 42 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
      if (e.cancelable) e.preventDefault()
      stepSlide(dx < 0 ? 1 : -1)
    }
  })
}
swipe($('.screen'))
swipe(scroller)
zoom.onclose = () => sizeImage(false)

// The same drag gesture works on a full-size screenshot or an enlarged demo.
function allowPan(el, canPan) {
  let drag
  let moved = false
  el.addEventListener('pointerdown', (e) => {
    moved = false
    if (!canPan() || !e.isPrimary || e.button !== 0) return
    el.setPointerCapture(e.pointerId)
    drag = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
  })
  el.addEventListener('pointermove', (e) => {
    if (!drag || !el.hasPointerCapture(e.pointerId)) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (Math.hypot(dx, dy) > 4) moved = true
    if (moved) el.scrollTo(drag.left - dx, drag.top - dy)
  })
  el.addEventListener('click', (event) => {
    if (moved) event.preventDefault()
  })
  el.addEventListener('lostpointercapture', () => {
    drag = null
  })
}
allowPan(scroller, () => scroller.classList.contains('enlarged'))
scroller.addEventListener('click', (event) => {
  if (event.defaultPrevented) return
  if (scroller.classList.contains('enlarged')) return sizeImage(false)
  if (event.target !== largeImage) return
  const rect = largeImage.getBoundingClientRect()
  sizeImage(true, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height)
})

const install = $('#install')
const localFile = $('#local-file')
const fileStatus = $('#file-status')
const pick = $('#pick-file')
let fileCheck = 0
function verification(state, zh, english) {
  fileStatus.textContent = labels(zh, english)
  $('.verify-file').dataset.state = state
}
function readyToVerify() {
  fileCheck++
  localFile.value = ''
  verification('idle', '在本机核对 SHA‑256，文件不会上传。', 'Compare SHA-256 locally. No file is uploaded.')
}
function downloadLabel(retry) {
  $('#get-dmg').textContent = retry
    ? labels('重新下载', 'Download again')
    : labels('下载 .dmg', 'Download .dmg')
}
for (const control of all('[data-install], [data-download]')) {
  control.addEventListener('click', () => {
    downloadLabel(control.hasAttribute('data-download'))
    readyToVerify()
    $('.manual').open = false
    install.showModal()
    install.scrollTop = 0
  })
}
$('#get-dmg').addEventListener('click', () => {
  downloadLabel(true)
  readyToVerify()
})
pick.onclick = () => localFile.click()
localFile.onchange = async () => {
  const file = localFile.files[0]
  if (!file) return
  const current = ++fileCheck
  localFile.value = ''
  if (file.size !== Number(install.dataset.bytes)) {
    verification(
      'bad',
      '文件大小与此版本不符，请核对版本或重新下载。',
      'File size differs. Check the version or download again.',
    )
    return
  }
  verification('working', '正在核对…', 'Checking…')
  try {
    const bytes = await file.arrayBuffer()
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    if (fileCheck !== current) return
    const hex = Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('')
    if (hex === $('#digest').textContent) {
      verification(
        'ok',
        'SHA-256 一致，文件与本次发布的安装包相同。',
        'SHA-256 matches the published installer.',
      )
    } else {
      verification(
        'bad',
        '校验值不一致。请勿打开该文件，请重新下载。',
        'Checksum mismatch. Do not open this file. Download it again.',
      )
    }
  } catch {
    if (fileCheck !== current) return
    verification(
      'bad',
      '浏览器无法读取或校验该文件，请用下方终端命令核对。',
      'Unable to check the file here. Use the Terminal command below.',
    )
    $('.manual').open = true
  }
}
install.onclose = readyToVerify
for (const button of all('[data-copy]')) {
  let reset
  button.onclick = async () => {
    const element = document.getElementById(button.dataset.copy)
    const text = button.querySelector('span')
    const icon = button.querySelector('use')
    try {
      await navigator.clipboard.writeText(element.textContent)
      text.textContent = labels('已复制', 'Copied')
      icon.setAttribute('href', '#check')
    } catch {
      window.getSelection().selectAllChildren(element)
      text.textContent = labels('请手动复制', 'Copy manually')
    }
    clearTimeout(reset)
    reset = setTimeout(() => {
      text.textContent = labels(text.dataset.zh, text.dataset.en)
      icon.setAttribute('href', '#duplicate')
    }, 1800)
  }
}

// Preserve the desktop app's layout. Panning and operating the 3D scene are separate gestures.
const viewport = $('.viewport')
const demoSize = $('#demo-size')
const panDemo = $('#pan-demo')
const interact = $('#interact')
const gestures = $('.gestures')
const loading = $('#demo-load')
const retry = $('#retry')
let count = Number($('.cards [aria-pressed=true]').textContent)
let enlarged = false
let loadTimer

function enablePan(enabled) {
  viewport.classList.toggle('panning', enabled)
  panDemo.setAttribute('aria-pressed', String(enabled))
  interact.setAttribute('aria-pressed', String(!enabled))
  viewport.firstElementChild.inert = enabled
}
allowPan(viewport, () => viewport.classList.contains('panning'))

function fitDemo() {
  const frame = viewport.firstElementChild
  if (!frame || !demo.open) return
  const w = viewport.clientWidth
  const h = viewport.clientHeight
  const fit = Math.min(1, w / 900, h / 640)
  if (fit <= 0) return
  demoSize.hidden = fit === 1
  if (demoSize.hidden) enlarged = false
  const wasLarge = viewport.classList.contains('expanded')
  viewport.classList.toggle('expanded', enlarged)
  gestures.hidden = !enlarged
  setScaleLabel(demoSize, enlarged)
  const scale = enlarged ? 1 : fit
  frame.style.width = Math.ceil(enlarged ? Math.max(w, 900) : w / scale) + 'px'
  frame.style.height = Math.ceil(enlarged ? Math.max(h, 640) : h / scale) + 'px'
  frame.style.transform = 'scale(' + scale + ')'
  if (enlarged) {
    if (!wasLarge) viewport.scrollTo((frame.offsetWidth - w) / 2, 0)
    enablePan(!wasLarge || viewport.classList.contains('panning'))
  } else {
    enablePan(false)
    viewport.scrollTo(0, 0)
  }
}
demoSize.onclick = () => {
  enlarged = !enlarged
  fitDemo()
}
panDemo.onclick = () => enablePan(true)
interact.onclick = () => enablePan(false)
new ResizeObserver(fitDemo).observe(viewport)
function loadDemo() {
  clearTimeout(loadTimer)
  const frame = document.createElement('iframe')
  frame.title = labels('MikuFlux 模拟演示', 'MikuFlux simulation')
  frame.src = demoUrl(count)
  $('#demo a').href = frame.src
  const message = loading.querySelector('span')
  loading.hidden = false
  retry.hidden = true
  message.textContent = labels('正在载入模拟集群…', 'Loading the simulation…')
  const start = performance.now()
  function checkDemo() {
    if (!frame.isConnected) return
    const app = frame.contentDocument
    if (app?.querySelector('#root > *')) {
      loading.hidden = true
      app.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) demo.close()
      })
    } else if (performance.now() - start > 12000) {
      message.textContent = labels(
        '演示未能载入，请重试或在独立窗口打开。',
        'Could not load the demo. Try again or open a new tab.',
      )
      retry.hidden = false
    } else {
      loadTimer = setTimeout(checkDemo, 150)
    }
  }
  viewport.replaceChildren(frame)
  fitDemo()
  checkDemo()
}
retry.onclick = loadDemo
for (const button of all('.cards button')) {
  button.onclick = () => {
    if (Number(button.textContent) === count) return
    count = Number(button.textContent)
    for (const item of all('.cards button')) item.setAttribute('aria-pressed', String(item === button))
    loadDemo()
  }
}
for (const button of all('[data-try]')) {
  button.onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    demo.showModal()
    loadDemo()
  }
}
demo.addEventListener('close', () => {
  clearTimeout(loadTimer)
  viewport.replaceChildren()
  enlarged = false
})
