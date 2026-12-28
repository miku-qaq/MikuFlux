const $ = (selector) => document.querySelector(selector)
const all = (selector) => [...document.querySelectorAll(selector)]
const nav = $('#nav')
const toggle = $('#toggle')
const demo = $('#demo')
const viewport = $('.viewport')
const preview = $('#preview')
const root = document.documentElement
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
let count = 4
function showView(index) {
  active = index
  const view = views[active]
  const locale = Number(en)
  for (const tab of all('[data-view]'))
    tab.setAttribute('aria-pressed', String(Number(tab.dataset.view) === active))
  const src = './img/' + view.file + '-' + root.dataset.theme + '.webp'
  if (preview.getAttribute('src') !== src) preview.src = src
  preview.alt = view.title[locale]
  $('#feature-title').textContent = view.title[locale]
  $('#feature-text').textContent = view.text[locale]
  $('#guide').href = 'https://github.com/miku-qaq/MikuFlux#' + view.anchor
}
for (const tab of all('[data-view]')) {
  tab.onclick = () => showView(Number(tab.dataset.view))
  tab.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    showView((active + (e.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length)
    all('[data-view]')[active].focus()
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
  const current = atEnd
    ? links.at(-1)
    : links.findLast((a) => $(a.hash).getBoundingClientRect().top < innerHeight * 0.32) || links[0]
  for (const a of links) {
    if (a === current) a.setAttribute('aria-current', 'location')
    else a.removeAttribute('aria-current')
  }
}
window.addEventListener('scroll', markLocation, { passive: true })
window.addEventListener('resize', markLocation)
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
$('.screen').onclick = () => {
  const zoom = $('#zoom')
  $('#zoom img').src = preview.src
  $('#zoom img').alt = preview.alt
  $('#zoom span').textContent = views[active].title[Number(en)]
  zoom.showModal()
  const scroller = $('.zoom-scroll')
  scroller.scrollLeft = (scroller.scrollWidth - scroller.clientWidth) / 2
}
for (const control of all('[data-install], [data-download]')) {
  control.addEventListener('click', () => $('#install').showModal())
}
let resetLabel
$('#copy').onclick = async () => {
  const hash = $('#install code')
  try {
    await navigator.clipboard.writeText(hash.textContent)
    $('#copy').textContent = en ? 'Copied' : '已复制'
  } catch {
    window.getSelection().selectAllChildren(hash)
    $('#copy').textContent = en ? 'Select and copy' : '请手动复制'
  }
  clearTimeout(resetLabel)
  resetLabel = setTimeout(() => {
    $('#copy').textContent = en ? 'Copy' : '复制'
  }, 2100)
}
// Fit the real desktop UI on narrower screens without clipping its side panels.
function fitDemo() {
  const frame = viewport.firstElementChild
  if (!frame || !demo.open) return
  const w = viewport.clientWidth
  const h = viewport.clientHeight
  const scale = Math.min(1, w / 900, h / 640)
  if (scale <= 0) return
  frame.style.width = Math.ceil(w / scale) + 'px'
  frame.style.height = Math.ceil(h / scale) + 'px'
  frame.style.transform = 'scale(' + scale + ')'
}
new ResizeObserver(fitDemo).observe(viewport)
function loadDemo() {
  const src = demoUrl(count)
  $('#demo a').href = src
  const frame = document.createElement('iframe')
  frame.title = en ? 'MikuFlux simulation' : 'MikuFlux 模拟演示'
  frame.src = src
  viewport.replaceChildren(frame)
  fitDemo()
}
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
demo.addEventListener('close', () => viewport.replaceChildren())
