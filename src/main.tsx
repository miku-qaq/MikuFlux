import { createRoot } from 'react-dom/client'
import { hardware } from './twin/hardware'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ChevronRight,
  History,
  Maximize2,
  PanelLeft,
  PanelRightOpen,
  Pause,
  Play,
  Power,
  RefreshCw,
  Server,
  Timer,
  Unplug,
  Waypoints,
  X,
} from 'lucide-react'
import { native, send, type Clip, type MenuNavigation } from './desktop'
import { servers, type Scenario } from './demo'
import { fmt, lookup, nearestBefore, online, stamp, torchDevice } from './model'
import { statusMenu } from './statusMenu'
import { connectionHelp } from './connectionHelp'
import { useSources } from './useSources'
import { canConnect, connectionLabel, Guard, Icon, Select, statusText } from './ui'
import { Alerts, loadSettings, Overview, Preferences, type Settings } from './Panels'
import Inspector from './Inspector'
import Timeline from './Timeline'
import Twin from './twin/Twin'
import type { CameraAction, Host, Link, Sample, ViewProps } from './types'
import { ThemeContext, useAppearance } from './theme'
import './style.css'
const Monitor = lazy(() => import('./views/Monitor'))
const Processes = lazy(() => import('./views/Processes'))
const Trace = lazy(() => import('./views/TraceWorkspace'))
const params = new URLSearchParams(location.search)
import Sidebar, { nav, type Page } from './Sidebar'
import type { ReviewRequest } from './views/StepTimeline'
import { recentTraining } from './views/trainingReview'
import { replaySteps, type ReplayStep } from './views/stepReplay'
import { jobsAt, previewStart, priority, type Job } from './views/jobs'
const JobTwin = lazy(() => import('./views/JobTwin'))
import SceneTools from './SceneTools'
import RecordingLibrary from './views/RecordingLibrary'
const empty: Sample[] = []
function App() {
  const [cfg, setCfg] = useState<Settings>(() => ({
    ...loadSettings(),
    ...(params.get('lang') === 'en' ? { lang: 'en' as const } : {}),
  }))
  const theme = useAppearance(cfg.appearance)
  const { lang, interval } = cfg,
    z = lang === 'zh'
  // Only the browser preview lacks an SSH bridge. Desktop starts from real measurements.
  const [demo, setDemo] = useState(!native)
  const [page, setPage] = useState<Page>(native ? 'overview' : 'twin')
  const [name, setName] = useState(native ? '' : servers[0])
  const [archiveEnd, setArchiveEnd] = useState<number>()
  const [clip, setClip] = useState<Clip>()
  const [library, openLibrary] = useState(false)
  const pendingPlay = useRef(false)
  const opening = useRef(native)
  const autoSelect = useRef<string | null>(null)
  const replayLatest = useRef(false)
  // Auto-open an identified workload once. User selections are pinned to a
  // specific PID lifetime and device, even when another PID becomes busier.
  const [jobMode, setJobMode] = useState<string>('auto')
  const [review, setReview] = useState<ReviewRequest & { steps: ReplayStep[] }>()
  const [shownStep, setShownStep] = useState<number>()
  const [selected, setSelected] = useState<number | null>(0)
  const [focused, setFocused] = useState(false)
  const [link, setLink] = useState<Link>()
  const [scenario, setScenario] = useState<Scenario>('moe')
  const [count, setCount] = useState(
    () => [1, 2, 4, 8, 16].find((n) => n === Number(params.get('count'))) ?? 4,
  )
  const [width, setWidth] = useState(window.innerWidth)
  const [collapsed, collapse] = useState<boolean | undefined>()
  const [right, setRight] = useState(true)
  const [showPrefs, prefs] = useState(false)
  const [at, setAt] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [height, setHeight] = useState<number>()
  const [expanded, expand] = useState(true)
  const [range, setRange] = useState(300)
  const [orbit, setOrbit] = useState(false)
  const [ortho, setOrtho] = useState(false)
  const [camera, setCamera] = useState<{ action: CameraAction; id: number }>({ action: 'isometric', id: 0 })
  const [projection, project] = useState('isometric')
  const [fps, setFps] = useState(0)
  const trace = page === 'trace'
  const [openedTrace, setOpenedTrace] = useState(false)
  const [streamPage, setStreamPage] = useState(false)
  const [logicMode, setLogicMode] = useState(true)
  const [relations, setRelations] = useState(false)
  const [fabricHost, setFabricHost] = useState<string>()
  const [hint, help] = useState(false)
  const [warning, warn] = useState('')
  const {
    hosts,
    alarms,
    visible,
    loading,
    archive,
    connect: switchConnection,
    connections,
    clear,
  } = useSources({
    demo,
    count,
    scenario,
    interval,
    lang,
    host: name,
    range,
    archiveEnd,
    clip,
    hours: cfg.hours,
    onBatch() {
      navigate('overview')
    },
    recent(host, ts) {
      if (!opening.current || !host || !Number.isFinite(ts)) return
      opening.current = false
      replayLatest.current = !cfg.reduced && cfg.animate
      setArchiveEnd(ts)
      autoSelect.current = host
      setName(host)
      setAt(ts)
      setPage('twin')
    },
    jobHints: cfg.jobHints,
    rules: cfg.rules,
    settings: () => {
      openLibrary(false)
      help(false)
      prefs(true)
    },
    navigate: menuNavigate,
    warn,
  })
  const cluster = !name
  const host = hosts.find((h) => h.name === name)
  const rows = clip ? (archive ?? empty) : (host?.rows ?? empty)
  const sample = at === null ? host?.sample : lookup(rows, at)
  useLayoutEffect(() => {
    if (!sample?.gpus.length || sample.host !== autoSelect.current || demo) return
    autoSelect.current = null
    setSelected(torchDevice(sample)?.index ?? sample.gpus[0].index)
  }, [sample, demo])
  // Keep the camera on the same task during a short playback gap. The previous
  // geometry may be parked; it never becomes a valid sample for other views.
  const prior =
    !sample && at != null && jobMode !== 'auto' && jobMode !== 'board'
      ? rows[nearestBefore(rows, at)]
      : undefined
  const jobFrame =
    sample ?? (prior && at != null && at - prior.ts <= prior.interval * 2000 ? prior : undefined)
  const jobs = useMemo(() => jobsAt(jobFrame), [jobFrame])
  const automatic = jobs.find((j) => priority(j) > 0)
  const job = jobMode === 'auto' ? automatic : jobs.find((j) => j.key === jobMode)
  const inJob =
    !demo && !cluster && jobFrame && page === 'twin' && jobMode !== 'board' && (jobMode !== 'auto' || !!job)
  function showJob(next: Job) {
    setReview(undefined)
    autoSelect.current = null
    setSelected(next.gpu.index)
    setLink(undefined)
    setFocused(false)
    setFabricHost(undefined)
    setJobMode(next.key)
  }
  useLayoutEffect(() => {
    if (inJob && jobMode === 'auto' && automatic) showJob(automatic)
  }, [inJob, jobMode, automatic?.key])
  const routes = useMemo(
    () => (!cluster && !demo && !inJob && sample?.gpus.length ? hardware(sample) : undefined),
    [cluster, demo, inJob, sample],
  )
  const fabric = !!routes?.roots.size && !focused && fabricHost === sample?.host
  const logical = logicMode && !cluster && !inJob && !!sample?.gpus.length && !fabric
  const currentLink = link && sample?.links.find((l) => l.from === link.from && l.to === link.to)
  const active = hosts.filter(online)
  const isTwin = page === 'twin'
  const all = z ? '所有服务器' : 'All Servers'
  const live = at == null
  // Overview and alerts show current connections even while a historical
  // cursor is retained for returning to the twin.
  const fleetView = page === 'overview' || page === 'alerts'
  const headerLive = fleetView || live
  const headerSample = fleetView ? host?.sample : sample
  const dialing = host ? host.status === 'connecting' : !active.length && connections.pending > 0
  const small = width < 1150
  const narrow = width < 1020
  const mini = collapsed ?? small
  const canView = !!sample?.gpus.length || (cluster && !!hosts.length)
  const current = nav.find((n) => n[0] === page)!
  const refEnd = useRef(0)
  refEnd.current = rows.at(-1)?.ts ?? 0
  function showRecording(next: Clip, playClip: boolean) {
    opening.current = false
    openLibrary(false)
    if (small) collapse(true)
    setName(next.host)
    setArchiveEnd(next.end)
    setClip(next)
    select(null)
    setJobMode('auto')
    autoSelect.current = next.host
    angle('reset')
    seek(playClip ? next.start : next.end)
    pendingPlay.current = playClip && next.count > 1
    setPage('twin')
    expand(true)
  }
  useEffect(() => {
    if (!clip || !archive) return
    const autoplay = pendingPlay.current
    pendingPlay.current = false
    if (archive.length && autoplay) {
      setAt(archive[0].ts)
      setPlaying(archive.length > 1)
    }
    if (archive.length !== clip.count)
      warn(z ? '本地记录有缺失，已显示仍可用的采样。' : 'Some samples are no longer available.')
  }, [clip, archive])
  function connect(host: string, on: boolean) {
    opening.current = false
    replayLatest.current = false
    if (host === name) {
      if (on && !focused) {
        autoSelect.current = host
        setJobMode('auto')
      }
      setArchiveEnd(undefined)
      seek(null)
    }
    switchConnection(host, on)
  }
  function change(delta: Partial<Settings>) {
    setCfg((v) => ({ ...v, ...delta }))
    if (delta.interval && !archiveEnd) seek(null)
  }
  function seek(t: number | null) {
    setReview(undefined)
    pendingPlay.current = false
    if (t == null && clip) {
      setClip(undefined)
      setArchiveEnd(undefined)
      setJobMode('auto')
      autoSelect.current = name
    }
    replayLatest.current = false
    setPlaying(false)
    setAt(t)
  }
  function angle(action: CameraAction) {
    if (['top', 'front', 'isometric', 'reset'].includes(action))
      project(action === 'reset' ? 'isometric' : action)
    setCamera((old) => ({ action, id: old.id + 1 }))
    if (action === 'reset') {
      setFabricHost(undefined)
      setFocused(false)
      setOrbit(false)
      setRelations(false)
    }
  }
  function select(id: number | null, focus = false) {
    setReview(undefined)
    setJobMode('board')
    autoSelect.current = null
    setSelected(id)
    if (id == null) setRelations(false)
    setLink(undefined)
    setFocused(focus && id != null)
    if (id != null && !narrow) setRight(true)
    if (focus) angle('focus')
  }
  function pick(n: string, go = true, forceLive = false) {
    opening.current = false
    if (small) collapse(true)
    if (!forceLive && n === name && archiveEnd && !(fleetView && host?.sample)) {
      setPage('twin')
      return
    }
    setArchiveEnd(undefined)
    setClip(undefined)
    setName(n)
    const frame = hosts.find((h) => h.name === n)?.sample
    select(n ? (torchDevice(frame)?.index ?? frame?.gpus[0]?.index ?? 0) : null)
    setJobMode('auto')
    seek(null)
    autoSelect.current = !demo && n && !frame ? n : null
    angle('reset')
    if (go) setPage('twin')
    setRange(300)
  }
  function navigate(next: Page) {
    if (next !== 'twin') setReview((prev) => prev && { ...prev, mode: 'manual' })
    opening.current = false
    if (small) collapse(true)
    if (!name && ['gpu', 'process', 'timeline'].includes(next) && hosts.length)
      pick((active[0] ?? hosts[0]).name, false)
    if (next === 'overview' || next === 'alerts' || next === 'trace') {
      pendingPlay.current = false
      replayLatest.current = false
      setPlaying(false)
    }
    if (next === 'overview' || next === 'alerts') {
      if (!archiveEnd) seek(null)
    }
    if (next === 'trace') {
      setOpenedTrace(true)
    }
    setPage(next)
  }
  function menuNavigate({ page: next, host: target }: MenuNavigation) {
    // A row may disappear while the native popover is open. Only a live row
    // can reset a recording or switch tasks. Never initiate a connection here.
    if (target !== undefined && (next !== 'twin' || !active.some((h) => h.name === target))) return
    if (next === 'recordings' ? demo : !nav.some(([id]) => id === next)) return
    opening.current = false
    prefs(false)
    help(false)
    openLibrary(next === 'recordings')
    if (next === 'recordings') return
    if (target !== undefined) pick(target, true, true)
    else navigate(next)
  }
  function mode(v: boolean) {
    opening.current = false
    setArchiveEnd(undefined)
    setDemo(v)
    setStreamPage(false)
    pick(v ? servers[0] : '')
    setPage(v ? 'twin' : 'overview')
  }
  function fullscreen() {
    if (native) send('fullscreen')
    else if (!document.fullscreenElement) document.documentElement.requestFullscreen()
    else document.exitFullscreen()
  }
  function play() {
    setReview(undefined)
    replayLatest.current = false
    if (playing) {
      setPlaying(false)
      return
    }
    const first = rows[0]?.ts
    if (!first) return
    if (at === null || at >= refEnd.current)
      setAt(clip ? first : Math.max(first, refEnd.current - (page === 'timeline' ? range : 60) * 1000))
    setPlaying(true)
  }
  useEffect(() => {
    if (!replayLatest.current || !archiveEnd || rows.at(-1)?.ts !== archiveEnd) return
    replayLatest.current = false
    const start = previewStart(rows)
    if (start != null && start < archiveEnd) {
      setAt(start)
      setPlaying(true)
    }
  }, [archiveEnd, rows])
  const hasLive = !!host?.sample
  const controlReplay = !headerLive && (playing || !!clip || !hasLive)
  useEffect(() => {
    if (!playing) return
    let now = performance.now()
    const id = setInterval(() => {
      const elapsed = performance.now() - now
      now += elapsed
      setAt((a) =>
        a == null
          ? null
          : a + elapsed * speed >= refEnd.current
            ? hasLive && !clip
              ? null
              : refEnd.current
            : a + elapsed * speed,
      )
    }, 120)
    return () => clearInterval(id)
  }, [speed, playing, hasLive, clip])
  useEffect(() => {
    if (at == null || ((!hasLive || clip) && at >= refEnd.current)) setPlaying(false)
  }, [at, hasLive, clip])
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    const key = (e: KeyboardEvent) => {
      if (library) return
      if (e.key === 'Escape') {
        if (showPrefs) return prefs(false)
        help(false)
        if (focused) {
          setFocused(false)
          angle('reset')
        }
      }
      if (e.metaKey && e.key === ',') {
        e.preventDefault()
        prefs(true)
      }
    }
    window.addEventListener('resize', resize)
    resize()
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('resize', resize)
      window.removeEventListener('keydown', key)
    }
  }, [focused, showPrefs, library])
  useEffect(() => {
    document.documentElement.lang = z ? 'zh-CN' : 'en'
    try {
      localStorage.setItem('mf-preferences', JSON.stringify(cfg))
    } catch {}
  }, [cfg])
  useEffect(() => {
    send('config', { lang, hours: cfg.hours, mb: cfg.mb, background: cfg.background })
  }, [lang, cfg.hours, cfg.mb, cfg.background])
  const lastMenu = useRef('')
  useEffect(() => {
    if (!native) return
    const menu = statusMenu(hosts, { demo, lang, selected: name, page, alerts: alarms.length })
    const now = menu.hosts.find((h) => h.name === name)
    const detail = [
      ...(demo ? ['DEMO'] : []),
      menu.online + (z ? ' 台在线' : ' online'),
      (menu.idle ?? '—') + (z ? ' 卡空闲' : ' idle'),
      (z ? '平均利用率 ' : 'Avg. utilization ') + fmt(menu.util, '%'),
      (name || all) + (now ? ' ' + statusText(now.status, lang) : ''),
    ].join(' · ')
    const payload = { ...menu, detail }
    const key = JSON.stringify(payload)
    if (key === lastMenu.current) return
    lastMenu.current = key
    send('menu', payload)
  }, [hosts, name, lang, demo, page, alarms.length])
  useEffect(() => {
    if (!warning) return
    const id = setTimeout(() => warn(''), 6000)
    return () => clearTimeout(id)
  }, [warning])
  useEffect(() => {
    setRight(!narrow)
  }, [narrow])
  useEffect(() => {
    collapse(undefined)
  }, [small])
  useEffect(() => {
    if (selected != null && sample?.gpus.length && !sample.gpus.some((g) => g.index === selected)) {
      setSelected(sample.gpus[0].index)
      setFocused(false)
    }
  }, [selected, sample])
  const cutoff = at == null ? rows.length : nearestBefore(rows, at) + 1
  const displayHistory = useMemo(
    () => (cutoff === rows.length ? rows : rows.slice(0, cutoff)),
    [rows, cutoff],
  )
  // Keep the step list the user has already seen while jumping between its
  // samples. General hardware seeking always rebuilds the list at the cursor.
  const held = review && review.key === job?.key && review.ts === sample?.ts ? review : undefined
  const trainSteps = useMemo(() => {
    if (
      !inJob ||
      !sample ||
      !job ||
      job.observation.scope !== 'owner' ||
      (job.observation.step == null && !held)
    )
      return []
    if (held) return held.steps.filter((row) => rows[nearestBefore(rows, row.ts)]?.ts === row.ts)
    return replaySteps(displayHistory, sample, job)
  }, [inJob, sample, job, held, rows, displayHistory])
  const resume = useMemo(() => {
    if (!isTwin || demo || cluster || job || playing || !name) return
    return recentTraining(
      displayHistory,
      name,
      jobMode !== 'auto' && jobMode !== 'board' ? jobMode : undefined,
    )
  }, [isTwin, demo, cluster, job, playing, name, displayHistory, jobMode])
  function reviewStep(row: ReplayStep, mode: ReviewRequest['mode'] = 'single') {
    if (!job || !row.events) return
    const frame = rows[nearestBefore(rows, row.ts)]
    if (frame?.ts !== row.ts || !jobsAt(frame).some((j) => j.key === job.key)) return
    seek(row.ts)
    setReview({ key: job.key, ts: row.ts, step: row.step, steps: trainSteps, mode })
  }
  function endChain(mode: 'halt' | 'manual') {
    setReview((prev) => (prev?.mode === 'chain' ? { ...prev, mode } : prev))
  }
  function advanceChain() {
    if (held?.mode !== 'chain') return
    const next = trainSteps.find((row) => row.step > held.step && row.events)
    if (next) reviewStep(next, 'chain')
    else endChain('manual')
  }
  const stepSelection =
    job && trainSteps.length && trainSteps.some((row) => row.events)
      ? {
          key: job.key,
          steps: trainSteps,
          current: shownStep ?? job.observation.step,
          play: reviewStep,
          chaining: held?.mode === 'chain',
          toggleChain: () => {
            if (held?.mode === 'chain') endChain('halt')
            else {
              const first = trainSteps.find((row) => row.events)
              if (first) reviewStep(first, 'chain')
            }
          },
        }
      : undefined
  function openLastTraining() {
    if (!resume) return
    showJob(resume.job)
    seek(resume.ts)
    expand(true)
  }
  const view: ViewProps = {
    sample,
    history: displayHistory,
    lang,
    selected,
    onFocus: (i) => {
      setPage('twin')
      select(i, true)
    },
  }
  const timeProps = {
    rows,
    available: !!host?.sample,
    selected,
    select: (i: number) => {
      // Scrubbing this lane must not bind the pinned task to a recycled PID.
      if (selected === i) return
      const other = inJob && jobs.find((j) => j.gpu.index === i)
      if (other) showJob(other)
      else select(i, focused)
    },
    lang,
    at,
    playing,
    seek,
    togglePlay: play,
    speed,
    setSpeed,
    expanded,
    toggle: () => expand(!expanded),
    range,
    setRange,
    resize: (v: number) => {
      expand(true)
      setHeight(Math.max(138, Math.min(window.innerHeight * 0.55, v)))
    },
  }
  const connectButton = (h: Host) => (
    <button
      className={'pill' + (canConnect(h) ? ' connect-live' : '')}
      onClick={() => connect(h.name, canConnect(h))}
    >
      <Power size={14} />
      {archiveEnd && canConnect(h) ? (z ? '连接实时' : 'Connect live') : connectionLabel(h, lang)}
    </button>
  )
  const unavailable = !!headerSample && !headerSample.gpus.length
  const noData = (
    <div className="empty state">
      <Unplug size={25} />
      <b>
        {host
          ? unavailable
            ? z
              ? '设备不可用'
              : 'No device available'
            : live
              ? statusText(host.status, lang)
              : z
                ? '历史缺测'
                : 'History gap'
          : z
            ? '选择一个 SSH 别名'
            : 'Select an SSH alias'}
      </b>
      <p>
        {connectionHelp(host, lang) ||
          sample?.note ||
          (unavailable
            ? z
              ? '未采集到可用设备，主机指标可在检查器中查看。'
              : 'No GPU samples. Host metrics are available in the inspector.'
            : !native && !demo
              ? z
                ? '请打开 MikuFlux.app 使用系统 SSH'
                : 'Open MikuFlux.app to use system SSH'
              : live
                ? z
                  ? '只读采集，首次使用请先在终端确认主机密钥。'
                  : 'Read-only. Verify the host key in Terminal before connecting.'
                : z
                  ? '当前时刻没有有效样本。'
                  : 'No valid sample at this time.')}
      </p>
      {host && !demo && live && connectButton(host)}
      {!live && (
        <button className="pill" onClick={() => seek(hasLive ? null : refEnd.current)}>
          {hasLive ? (z ? '返回实时' : 'Go live') : z ? '返回最近采样' : 'Latest recording'}
        </button>
      )}
    </div>
  )
  const emptyHistory = !rows.length && !sample
  return (
    <ThemeContext.Provider value={theme}>
      <div
        className={
          'shell ' +
          (small && !mini ? 'drawer ' : '') +
          (mini ? 'compact ' : '') +
          (native ? 'native' : 'browser')
        }
      >
        <Sidebar
          {...{
            lang,
            demo,
            name,
            page,
            hosts,
            mini,
            small,
            collapse,
            navigate,
            pick,
            mode,
            prefs,
            connections,
          }}
          alarmCount={alarms.length}
        />
        {small && !mini && <div className="shade" onClick={() => collapse(true)} />}
        <main>
          <header
            className="toolbar"
            onDoubleClick={(e) => {
              if (e.target === e.currentTarget) fullscreen()
            }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) send('drag')
            }}
          >
            {mini && (
              <Icon
                icon={PanelLeft}
                label={z ? '展开侧栏' : 'Expand sidebar'}
                onClick={() => collapse(false)}
              />
            )}
            {trace ? (
              <div className="crumbs">
                <Waypoints size={16} />
                <b>{current[z ? 1 : 2]}</b>
              </div>
            ) : (
              <div className="crumbs">
                <Select
                  items={[['', all], ...hosts.map((h) => [h.name, h.name] as const)]}
                  label={z ? '服务器' : 'Server'}
                  value={name}
                  onChange={(n) => pick(n, cluster || !n || isTwin)}
                >
                  <Server size={15} />
                </Select>
                <ChevronRight size={14} />
                {focused && isTwin ? (
                  <button onClick={() => angle('reset')}>{current[z ? 1 : 2]}</button>
                ) : (
                  <span>{current[z ? 1 : 2]}</span>
                )}
                {isTwin && focused && (
                  <>
                    <ChevronRight size={14} />
                    <b>GPU {selected}</b>
                  </>
                )}
              </div>
            )}
            {demo && !trace && <b className="demo">DEMO</b>}
            {!demo && host && !trace && (headerSample || (!headerLive && archiveEnd)) && (
              <b className={'measured' + (!headerLive ? ' historical' : '')}>
                {headerLive ? (z ? '实测' : 'SSH') : z ? '历史实测' : 'History'}
              </b>
            )}
            <div className="spacer" />
            {!demo && !trace && hosts.length > 0 && (
              <Icon
                icon={History}
                className="records-open"
                label={z ? '本地记录' : 'Recordings'}
                onClick={() => {
                  opening.current = false
                  openLibrary(true)
                }}
              />
            )}
            {loading && <RefreshCw size={13} className="loading" />}
            {!demo && !trace && host && connectButton(host)}
            <div
              className={
                'live-indicator ' +
                (trace || !headerLive || dialing
                  ? 'paused'
                  : (host && !headerSample) || !active.length || unavailable
                    ? 'down'
                    : '')
              }
            >
              <i className="dot" />
              {trace
                ? streamPage
                  ? z
                    ? '远程追踪'
                    : 'Remote trace'
                  : z
                    ? '本地分析'
                    : 'Local analysis'
                : !headerLive
                  ? playing
                    ? z
                      ? '回放'
                      : 'Replay'
                    : z
                      ? '已暂停'
                      : 'Paused'
                  : dialing
                    ? statusText('connecting', lang)
                    : unavailable
                      ? z
                        ? '无设备'
                        : 'No GPU'
                      : host && !headerSample
                        ? statusText(host.status, lang)
                        : active.length
                          ? z
                            ? '实时'
                            : 'Live'
                          : z
                            ? '未连接'
                            : 'Offline'}
            </div>
            {!trace && (
              <>
                <time
                  title={
                    !headerLive && headerSample
                      ? new Date(headerSample.ts).toLocaleString()
                      : z
                        ? '上次采样'
                        : 'Last sample'
                  }
                >
                  {!trace && stamp(headerSample?.ts ?? (cluster ? active[0]?.sample?.ts : undefined))}
                </time>
                <div className="separator" />
                {!headerLive && headerSample && !hasLive && !active.length && !demo ? (
                  <span
                    className="recorded-interval"
                    title={z ? '此历史样本的设定采样间隔' : 'Configured interval for this historical sample'}
                  >
                    <Timer size={15} /> {headerSample.interval} s
                  </span>
                ) : (
                  <Select
                    value={interval}
                    label={z ? '采样间隔' : 'Sampling interval'}
                    items={[1, 2, 5, 10].map((n) => [n, n + ' s'])}
                    onChange={(n) => change({ interval: +n })}
                  >
                    <Timer size={15} />
                  </Select>
                )}
                <Icon
                  icon={headerLive || playing ? Pause : Play}
                  label={
                    controlReplay
                      ? playing
                        ? z
                          ? '暂停回放'
                          : 'Pause replay'
                        : z
                          ? '播放历史'
                          : 'Play recording'
                      : headerLive
                        ? z
                          ? '暂停显示'
                          : 'Pause display'
                        : z
                          ? '恢复实时'
                          : 'Resume live'
                  }
                  disabled={emptyHistory || cluster || trace || fleetView}
                  onClick={() =>
                    controlReplay ? play() : seek(live ? (sample?.ts ?? rows.at(-1)?.ts ?? null) : null)
                  }
                />
              </>
            )}
            {trace && (
              <button className="pill" onClick={() => navigate('timeline')}>
                <History size={14} />
                {z ? '采样历史' : 'Sample history'}
              </button>
            )}
            <Icon icon={Maximize2} label={z ? '全屏' : 'Full screen'} onClick={fullscreen} />
            {isTwin && !right && !inJob && (
              <Icon
                icon={PanelRightOpen}
                label={z ? '打开检查器' : 'Open inspector'}
                onClick={() => setRight(true)}
              />
            )}
          </header>
          <div className="content">
            <div className="work">
              {openedTrace && (
                <div className="training-pane" hidden={!trace}>
                  <Guard label={z ? '重试' : 'Retry'}>
                    <Suspense fallback={<div className="empty">MikuFlux</div>}>
                      <Trace
                        lang={lang}
                        active={trace && visible}
                        reduced={cfg.reduced || !cfg.animate}
                        remote={streamPage}
                        setRemote={setStreamPage}
                        connections={
                          native && !demo
                            ? {
                                hosts,
                                preferred: name,
                                selected: trace,
                                locate: (row, gpu) => {
                                  pick(row.host)
                                  setClip(undefined)
                                  setArchiveEnd(row.ts)
                                  setName(row.host)
                                  select(gpu ?? null, gpu != null)
                                  seek(row.ts)
                                },
                              }
                            : undefined
                        }
                      />
                    </Suspense>
                  </Guard>
                </div>
              )}
              {!trace && (
                <Guard key={page} label={z ? '重试' : 'Retry'}>
                  <Suspense fallback={<div className="empty">MikuFlux</div>}>
                    {isTwin ? (
                      <>
                        <div className={'stage ' + (focused ? 'focused' : '')}>
                          {inJob && jobFrame ? (
                            <JobTwin
                              sample={jobFrame}
                              live={live}
                              motion={visible && cfg.animate && !cfg.reduced}
                              request={held}
                              onNext={advanceChain}
                              endChain={() => endChain('manual')}
                              onStep={setShownStep}
                              resume={
                                !job && resume
                                  ? { step: resume.step, ts: resume.ts, open: openLastTraining }
                                  : undefined
                              }
                              gap={!sample}
                              history={view.history}
                              jobs={jobs}
                              job={job}
                              lang={lang}
                              hints={cfg.jobHints}
                              quality={cfg.quality}
                              glow={cfg.glow}
                              shadows={cfg.shadows}
                              peers={
                                live && !clip && host && online(host) && cfg.jobHints
                                  ? active.filter((h) => h.name !== name).map((h) => h.sample!)
                                  : empty
                              }
                              onJump={(target, next) => {
                                if (target.host !== name) {
                                  if (!live || clip || !active.some((h) => h.sample === target)) return
                                  pick(target.host)
                                }
                                showJob(next)
                              }}
                              animate={visible && cfg.animate && (live || playing)}
                              reduced={cfg.reduced}
                              choose={showJob}
                              board={() => {
                                setReview(undefined)
                                setJobMode('board')
                              }}
                              trace={() => navigate('trace')}
                              seek={seek}
                            />
                          ) : canView ? (
                            <Twin
                              logical={logical}
                              logicalCluster={logicMode}
                              relations={logical && relations && !focused}
                              onJob={demo ? undefined : showJob}
                              fabric={fabric}
                              theme={theme}
                              {...{
                                sample,
                                hosts,
                                lang,
                                selected,
                                cluster,
                                focused,
                                onSelect: select,
                                onHost: pick,
                                orbit,
                                ortho,
                                camera,
                                onFps: setFps,
                              }}
                              onLink={(l) => {
                                if (!logical) setSelected(null)
                                setLink(l)
                                setRight(true)
                                setFocused(false)
                              }}
                              settings={{ ...cfg, animate: visible && cfg.animate && (live || playing) }}
                            />
                          ) : (
                            noData
                          )}
                          {!inJob && (
                            <SceneTools
                              routes={routes}
                              logical={logical}
                              setLogical={(v) => {
                                help(false)
                                angle('reset')
                                setLogicMode(v)
                                setLink(undefined)
                                setJobMode('board')
                              }}
                              relations={relations}
                              setRelations={setRelations}
                              fabric={fabric}
                              toggleFabric={() => {
                                help(false)
                                setLogicMode(false)
                                setRelations(false)
                                setFabricHost(fabric ? undefined : sample?.host)
                                if (!fabric && !narrow) setRight(true)
                              }}
                              showJob={
                                jobs.length
                                  ? () =>
                                      showJob(
                                        jobs.find((j) => j.gpu.index === selected) ?? automatic ?? jobs[0],
                                      )
                                  : undefined
                              }
                              {...{
                                lang,
                                scenario,
                                demo,
                                sample,
                                projection,
                                orbit,
                                ortho,
                                setOrbit,
                                setOrtho,
                                focused,
                                selected,
                                cluster,
                                angle,
                                select,
                                canView,
                                fps,
                                hint,
                                help,
                              }}
                              inspect={() => navigate('process')}
                              showTrace={() => navigate('trace')}
                              reduced={cfg.reduced}
                              setScenario={(value) => {
                                setScenario(value)
                                seek(null)
                              }}
                            />
                          )}
                        </div>
                        {!cluster && (
                          <div
                            className={'tray ' + (expanded ? '' : 'closed')}
                            style={
                              expanded && height
                                ? { height }
                                : expanded && sample && sample.gpus.length > 5
                                  ? { height: 'clamp(198px, 25vh, 280px)' }
                                  : undefined
                            }
                          >
                            <Timeline
                              {...timeProps}
                              measured={!demo}
                              training={stepSelection}
                              resumeTraining={
                                resume && !inJob
                                  ? {
                                      label: [
                                        resume.job.observation.family,
                                        'PID ' + resume.job.process.pid,
                                        'Step ' + resume.step,
                                        stamp(resume.ts),
                                      ]
                                        .filter(Boolean)
                                        .join(' · '),
                                      open: openLastTraining,
                                    }
                                  : undefined
                              }
                            />
                          </div>
                        )}
                      </>
                    ) : page === 'overview' ? (
                      <Overview
                        {...{ hosts, lang, demo, pick, connections }}
                        connect={(n, on) => {
                          connect(n, on)
                          if (on) pick(n)
                        }}
                      />
                    ) : page === 'alerts' ? (
                      <Alerts {...{ alarms, cfg, change, demo, clear }} />
                    ) : page === 'timeline' ? (
                      <div className="timeline-page">
                        <div className="tabs">
                          <button className="active" aria-current="page">
                            <History />
                            {z ? '采样历史' : 'Sample history'}
                          </button>
                          <button onClick={() => navigate('trace')}>
                            <Waypoints size={15} />
                            {z ? '离线追踪' : 'Offline trace'}
                          </button>
                        </div>
                        <div>
                          <Timeline {...timeProps} full expanded />
                        </div>
                      </div>
                    ) : page === 'gpu' ? (
                      <Monitor {...view} onSeek={seek} range={range} onRange={setRange} />
                    ) : (
                      <Processes
                        {...view}
                        onJob={(next) => {
                          showJob(next)
                          setPage('twin')
                        }}
                      />
                    )}
                  </Suspense>
                </Guard>
              )}
            </div>
            {isTwin && right && !inJob && (
              <Inspector
                logical={logical}
                onJob={demo ? undefined : showJob}
                onSeek={seek}
                {...{
                  s: sample,
                  hosts,
                  selected,
                  link: currentLink,
                  history: view.history,
                  lang,
                  cluster,
                  focused,
                  select,
                  pick,
                }}
                focus={() => (focused ? angle('reset') : select(selected, true))}
                close={() => setRight(false)}
                processes={() => navigate('process')}
              />
            )}
          </div>
        </main>
        {showPrefs && (
          <Preferences
            {...{ cfg, change, count, demo, connections }}
            close={() => prefs(false)}
            setCount={(n) => {
              setCount(n)
              pick(servers[0])
            }}
          />
        )}
        {library && !demo && (
          <RecordingLibrary
            hosts={hosts}
            name={name}
            lang={lang}
            hours={cfg.hours}
            open={showRecording}
            dismiss={() => openLibrary(false)}
          />
        )}
        {warning && (
          <div className="warn">
            <AlertCircle size={16} />
            {warning}
            <Icon icon={X} label="OK" onClick={() => warn('')} />
          </div>
        )}
      </div>
    </ThemeContext.Provider>
  )
}
createRoot(document.getElementById('root')!).render(
  <Guard label="Retry">
    <App />
  </Guard>,
)
