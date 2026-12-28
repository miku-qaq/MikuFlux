import * as T from 'three'
import type { GPU, Observation, Quality, RenderSettings } from '../types'
import { logEntries } from '../views/jobLog.ts'
import { Parts, plane } from './geometry.ts'

export const maxSheets = 16
// One-based ordinal groups, not framework layer IDs. Every reported layer
// belongs to exactly one sheet, including totals not divisible by 16.
export function sheetRange(layers: number, index: number) {
  const n = Math.min(layers, maxSheets)
  const start = Math.floor((index * layers) / n) + 1
  const end = Math.floor(((index + 1) * layers) / n)
  return start === end ? String(start) : start + '–' + end
}
export function layerCount(value?: number) {
  return value != null && value > 0 && Number.isSafeInteger(value) ? value : undefined
}
export function processSM(gpu: GPU, sm?: number) {
  return gpu.vendor === 'NVIDIA' && sm != null && sm >= 0 && sm <= 100 && Number.isFinite(sm) ? sm : undefined
}
// A log entry is a record, not a signal to advance the layer every frame.
// Resolve the inverse of sheetRange's uneven partition from a zero-based ID.
export function recordedEvent(job: Observation, entry?: NonNullable<Observation['events']>[number]) {
  const { scope, logAt } = job
  const { step, activeLayer, phase } = entry ?? job
  if (
    scope !== 'owner' ||
    job.stepScope === 'mismatch' ||
    (phase !== 'forward' && phase !== 'backward' && phase !== 'optimizer') ||
    step == null ||
    !Number.isSafeInteger(step) ||
    step < 0 ||
    logAt == null ||
    !Number.isSafeInteger(logAt) ||
    logAt <= 0
  )
    return
  const layers = layerCount(job.layers)
  const ordinal =
    phase !== 'optimizer' &&
    activeLayer != null &&
    Number.isSafeInteger(activeLayer) &&
    activeLayer >= 0 &&
    activeLayer < Math.min(layers ?? 65536, 65536)
      ? activeLayer + 1
      : undefined
  const sheet = layers && ordinal ? Math.ceil((ordinal * Math.min(layers, maxSheets)) / layers) - 1 : -1
  return { ordinal, stage: phase, sheet }
}

export type LayerTrail = {
  step: number
  groups: { forward: number[]; backward: number[] }[]
}

// One batch, one worker, one step, and only the prefix already inspected.
// Store exact one-based ordinals so a group never implies all its layers ran.
export function layerTrail(job: Observation, cursor?: number): LayerTrail | undefined {
  const count = layerCount(job.layers)
  if (!count || count > 65536 || cursor == null || !Number.isSafeInteger(cursor) || cursor < 0) return
  const entries = logEntries(job)
  if (!entries || cursor >= entries.length) return
  const { step } = entries[cursor]
  const groups: LayerTrail['groups'] = Array.from({ length: Math.min(count, maxSheets) }, () => ({
    forward: [],
    backward: [],
  }))
  let seen = false
  for (let i = 0; i <= cursor; i++) {
    const entry = entries[i]
    if (entry.step !== step) continue
    const mark = recordedEvent(job, entry)
    if (!mark?.ordinal || mark.sheet < 0 || mark.stage === 'optimizer') continue
    const list = groups[mark.sheet][mark.stage]
    if (!list.includes(mark.ordinal)) list.push(mark.ordinal)
    seen = true
  }
  if (seen) return { step, groups }
}

// Match the board's density caps, with an extra fill-rate ceiling for the
// transparent stack (up to 16 overlapping surfaces on a Retina display).
export function jobResolution(width: number, height: number, dpr: number, quality: Quality) {
  const cap = { low: 1, balanced: 1.7, high: 2.35 }[quality]
  const budget = { low: 950_000, balanced: 1_750_000, high: 3_500_000 }[quality]
  return Math.min(dpr, cap, Math.sqrt(budget / Math.max(1, width * height)))
}
const width = 2.12,
  depth = 1.56
const vertex = /* glsl */ `
  varying vec3 point, n;
  varying vec2 st;
  void main(){
    point=position;
    st=uv;
    n=normal;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }
`
// The lid is the sole moving surface. Recorded rims and manual selections
// are independent, static markings. No traversal is inferred from SM.
const glass = /* glsl */ `
  varying vec3 point,n;
  uniform float light, lid, rate, phase, chosen, recorded, tracing, seen;
  uniform vec3 recordTint;
  uniform vec2 size;
  float box(vec2 p,vec2 r){
    vec2 aa=max(vec2(.001),fwidth(p)*.5);
    vec2 k=1.-smoothstep(r-aa,r+aa,abs(fract(p)-.5));
    return k.x*k.y;
  }
  float random(vec2 p){
    vec3 q=fract(p.xyx*vec3(.1347,.1221,.1077));
    q+=dot(q,q.yzx+34.33);
    return fract((q.x+q.y)*q.z);
  }
  void main(){
    vec2 q=abs(point.xz);
    vec2 edge=size*.5-q;
    float d=min(min(edge.x,edge.y),(edge.x+edge.y-.115)*.707);
    float aa=max(.001,fwidth(d)*.6);
    float lip=1.-smoothstep(.010-aa,.010+aa,d);
    float band=1.-smoothstep(.004-aa,.004+aa,abs(d-.066));
    float rim=1.-smoothstep(.0,.12,d);
    float glint=pow(.5+.5*cos(point.x*4.-point.z*5.),5.);
    vec3 ink=mix(vec3(.457,.635,1.),vec3(.268,.384,.789),light);
    vec3 body=mix(vec3(.186,.273,.554),vec3(.53,.665,.967),light);
    vec3 edgeColor=mix(vec3(.57,.78,1.),vec3(.209,.352,.753),light);
    if(tracing>.5 && chosen<.5 && recorded<.5){
      // A dual record is split by phase, never interpolated across groups.
      float back=seen>2.5 ? step(0.,point.x) : step(1.5,seen);
      vec3 accent=mix(vec3(.12,.95,.74),vec3(.36,.66,1.),back)*(1.-.45*light);
      vec3 muted=mix(vec3(.29,.405,.58),vec3(.42,.52,.63),light);
      edgeColor=seen>.5 ? accent : muted;
      ink=mix(ink,edgeColor,.82);
      body=mix(body,edgeColor,seen>.5 ? .63 : .28);
    }
    if(chosen>.5){
      ink=mix(vec3(1.,.698,.267),vec3(.851,.39,.047),light);
      edgeColor=mix(vec3(1.,.874,.515),vec3(.739,.34,.045),light);
      body=mix(vec3(.937,.462,.087),vec3(1.,.712,.234),light);
    }
    if(recorded>.5){
      edgeColor=recordTint;
      if(chosen<.5){
        ink=recordTint;
        body=mix(body,recordTint,.85);
      }
    }
    if(n.y<.99){
      float spec=pow(.5+.5*cos(point.x*2.9+point.z*3.4),3.);
      vec3 shine=mix(ink,edgeColor,spec);
      shine=mix(shine,vec3(.88,.972,1.),step(.1,n.y)*(.38+.36*spec));
      gl_FragColor=vec4(mix(shine,recordTint,recorded*.92),mix(.76+.15*spec,1.,recorded));
      return;
    }
    // The chamfer, registration marks and etched bus bars are static.
    vec2 uv=point.xz/size+.5;
    float corner=step(.69,q.x)*step(.48,q.y);
    float reg=1.-smoothstep(.018,.034,length(edge-vec2(.133)));
    float bars=box(uv*vec2(40.,1.),vec2(.205,.5))*step(q.x,.73)*step(.666,q.y);
    float rule=max(corner*band,max(reg,bars*(.10+.90*lid)));
    float sheen=pow(.5+.5*cos(dot(uv,vec2(5.5,-5.9))),5.);
    float etch=1.-box(uv*vec2(8.,6.),vec2(.472));
    float alpha=.106+.13*rim+.065*sheen+.034*etch;
    vec3 color=mix(body,ink,.13+rim*.48+sheen*.23);
    if(chosen>.5) {
      // Static amber drafting grid. No time or telemetry input here.
      float sketch=1.-box(uv*vec2(12.,9.),vec2(.467));
      alpha+=.27+.26*sketch;
      rule=max(rule,max(band,bars));
    }
    if(lid>.5){
      vec2 inner=point.xz/vec2(1.76,1.15)+.5;
      vec2 grid=inner*vec2(24.,16.);
      vec2 cell=floor(grid);
      float inside=step(max(abs(inner.x-.5),abs(inner.y-.5)),.5);
      float pixel=box(grid,vec2(.421,.396));
      float quad=box(grid/vec2(6.,4.),vec2(.457,.441));
      float oct=box(grid/vec2(12.,8.),vec2(.480,.473));
      float area=inside*pixel*quad*oct;
      float tone=random(cell);
      // A moving threshold illustrates aggregate activity, not the identity
      // or occupancy of any particular SM.
      float threshold=abs(fract(tone+phase/12.5663706)*2.-1.);
      float live=1.-smoothstep(rate-.066,rate+.066,.066+.868*threshold);
      float wave=pow(.5+.5*cos(cell.x*.34+cell.y*.42+phase+.7*sin(phase*.5+cell.y*.29)),2.4);
      float gain=live*(.64+.32*wave+.04*tone);
      vec3 quiet=mix(vec3(.33,.452,.69),vec3(.36,.469,.70),light);
      vec3 signal=mix(vec3(.62,.55,1.08),vec3(.24,.145,.825),light)+
                   vec3(.34,.405,.20)*wave*(1.-.42*light)+vec3(.11,.06,.1)*tone;
      float trace=box(grid*vec2(3.,5.),vec2(.422,.47));
      signal*=.92+.16*trace;
      color=mix(color,signal,.16*inside*gain);
      color=mix(color,mix(quiet,signal,gain),area);
      alpha+=.26+.12*inside+area*(.15+.36*live);
      rule=max(rule,band*.43);
    }
    float stroke=max(lip,.85*rule);
    vec3 shine=mix(edgeColor,vec3(.91,.957,1.),glint*.77+reg*.21);
    if(seen>.5) {
      stroke=max(stroke,1.-smoothstep(.019-aa,.019+aa,d));
      shine=mix(shine,edgeColor,.69);
      alpha+=.085;
    }
    if(recorded>.5) {
      float rimBand=1.-smoothstep(.032-aa,.032+aa,d);
      stroke=max(stroke,rimBand);
      shine=mix(shine,recordTint,.88);
      alpha+=.21;
    }
    gl_FragColor=vec4(mix(color,shine,stroke),mix(min(.975,alpha),1.,stroke));
  }
`

// Soft spill from the process surface only. Its strength is unrelated to
// card utilization and it disappears immediately on zero or missing SM.
const spill = /* glsl */ `
  varying vec2 st;
  uniform float rate, light;
  uniform vec2 size;
  void main(){
    vec2 corner=max((abs(st-.5)*(size+1.)-size*.5)+.19,vec2(0.));
    float d=max(0.,length(corner)-.19);
    float opacity=(.103*exp(-d*d*22.)+.154*exp(-d*d*183.))*max(0.,rate);
    gl_FragColor=vec4(.31,.22,.97,opacity*mix(1.,.67,light));
  }
`

// A static dashed projection guide, not a link or an activity indicator.
const guide = /* glsl */ `
  varying vec2 st;
  uniform float light;
  void main(){
    float dash=1.-smoothstep(.22,.38,abs(fract(st.y*14.)-.5));
    vec3 ink=mix(vec3(.572,.729,1.),vec3(.205,.31,.73),light);
    gl_FragColor=vec4(ink,.69*dash*(1.-smoothstep(.22,.51,abs(st.x-.5))));
  }
`
const shadow = /* glsl */ `
  varying vec2 st;
  uniform float light;
  void main(){
    vec2 p=abs(st-.5)*vec2(7.6,6.8)-vec2(1.57,1.25);
    float d=length(max(p,vec2(0.)));
    float density=.49*exp(-d*d*4.8)+.25*exp(-d*d*1.73)+.18*exp(-d*d*17.);
    gl_FragColor=vec4(.035,.074,.11,density*mix(.84,.34,light));
  }
`

export function jobLayers() {
  const group = new T.Group()
  const uniforms = {
    phase: { value: 0 },
    rate: { value: -1 },
    light: { value: 0 },
    tracing: { value: 0 },
    recordTint: { value: new T.Vector3() },
    size: { value: new T.Vector2(width, depth) },
  }
  const shader = (fragmentShader: string, lid = false, chosen = false, recorded = false, seen = 0) =>
    new T.ShaderMaterial({
      uniforms: {
        ...uniforms,
        lid: { value: Number(lid) },
        chosen: { value: Number(chosen) },
        recorded: { value: Number(recorded) },
        seen: { value: seen },
      },
      transparent: true,
      depthWrite: false,
      vertexShader: vertex,
      fragmentShader,
    })
  const floor = plane(7.6, 6.8, -0.17, shader(shadow))
  floor.renderOrder = -5
  group.add(floor)
  const halo = plane(width + 1, depth + 1, 0, shader(spill))
  halo.renderOrder = 21
  group.add(halo)
  const geometry = new Parts().plate(0, 0, -0.028, width, depth, 0.028, '#ffffff', 0.115, 0.008).geometry()
  const variants = [false, true].map((recorded) => ({
    body: shader(glass, false, false, recorded),
    top: shader(glass, true, false, recorded),
    accent: shader(glass, false, true, recorded),
  }))
  const history = [1, 2, 3].map((mask) => ({
    body: shader(glass, false, false, false, mask),
    top: shader(glass, true, false, false, mask),
  }))
  const plates = Array.from({ length: maxSheets }, (_, i) => {
    const plate = new T.Mesh(geometry, i === 0 ? variants[0].top : variants[0].body)
    plate.renderOrder = 22 - i
    group.add(plate)
    return plate
  })
  const guideInk = shader(guide)
  guideInk.side = T.DoubleSide
  guideInk.forceSinglePass = true
  const posts: T.Mesh[] = []
  for (const x of [-1, 1])
    for (const z of [-1, 1]) {
      const post = new T.Mesh(new T.PlaneGeometry(0.015, 1), guideInk)
      post.position.set(x * (width * 0.5 - 0.133), 0, z * (depth * 0.5 - 0.133))
      post.renderOrder = 1
      posts.push(post)
      group.add(post)
    }
  let low = 0,
    high = 0,
    count = 0
  function configure(
    layers?: number,
    rise = 0,
    spread = 0,
    selected = -1,
    angle = 0,
    card = false,
    event?: ReturnType<typeof recordedEvent>,
    trail?: LayerTrail,
  ) {
    const n = Math.min(maxSheets, layerCount(layers) ?? 1)
    count = n
    low = 1.91 + rise - 0.25 * Math.min(1, (n - 1) / 6)
    const spacing = Math.min(0.235 + spread * 0.21, (1.21 + spread * 0.97) / Math.max(1, n - 1))
    high = low + (n - 1) * spacing
    uniforms.tracing.value = Number(!!trail)
    plates.forEach((p, i) => {
      p.visible = !card && i < n
      const reported = event?.sheet === i
      const entry = trail?.groups[i]
      const mask = Number(!!entry?.forward.length) + 2 * Number(!!entry?.backward.length)
      const normal = variants[Number(reported)]
      const face = !reported && mask ? history[mask - 1] : normal
      p.material = i === selected ? normal.accent : i === 0 && selected < 0 ? face.top : face.body
      // A small fixed tab makes even a deeply buried recorded rim legible.
      // Only the user's selection can be fully extracted.
      const tab = reported ? 0.28 : mask && selected < 0 ? 0.085 : 0
      const pull = i === selected ? 1.38 * spread : n > 1 ? tab : 0
      p.position.x = -pull * Math.cos(angle)
      p.position.z = pull * Math.sin(angle)
      p.position.y = high - i * spacing
    })
    halo.position.copy(plates[0].position)
    halo.position.y -= 0.034
    for (const post of posts) {
      post.visible = !card
      post.position.y = (low + 0.555) / 2
      post.scale.y = low - 0.555
    }
  }
  function turn(angle: number) {
    for (const post of posts) post.rotation.y = angle
  }
  function update(
    sm: number | undefined,
    isLight: boolean,
    elapsed: number,
    overview = true,
    settings?: Pick<RenderSettings, 'glow' | 'shadows'>,
    stage?: Observation['phase'],
  ) {
    uniforms.light.value = Number(isLight)
    const tint = uniforms.recordTint.value
    if (stage === 'backward') tint.set(0.32, 0.78, 1)
    else tint.set(0.13, 1, 0.77)
    if (isLight) tint.multiplyScalar(0.61)
    const rate = sm == null ? -1 : sm / 100
    halo.visible = settings?.glow !== false && overview && rate > 0
    floor.visible = settings?.shadows !== false
    uniforms.rate.value = rate
    if (overview && rate > 0)
      uniforms.phase.value = (uniforms.phase.value + elapsed * (1.4 + rate * 2.9)) % (Math.PI * 4)
  }
  return {
    group,
    plates,
    // A detached variant is invisible to disposeGraph.
    release() {
      for (const variant of [...variants, ...history])
        for (const material of Object.values(variant))
          if (!plates.some((p) => p.material === material)) material.dispose()
    },
    turn,
    configure,
    update,
    width,
    depth,
    get high() {
      return high
    },
    get count() {
      return count
    },
  }
}
