import * as T from 'three'
import { Components, Parts, disposeGraph, environment, plane, solid } from './geometry'
import { channels, type TraceFrame, type TraceGroup } from './traceGroups'
import { studio, type Surface } from './palette'

// Every column of the four inset tracks represents a local time bin. This
// encodes presence only, not kernel count, load, bytes, or elapsed percentage
// of the processor's resources.
function timeline(group: TraceGroup) {
  const n = 192
  const columns = channels.map(() => new Int32Array(n + 1))
  const scale = n / (group.end - group.start)
  for (const event of group.events) {
    const track = columns[channels.indexOf(event.kind)]
    track[Math.max(0, Math.floor((event.start - group.start) * scale))]++
    track[Math.min(n, Math.ceil((event.end - group.start) * scale))]--
  }
  const data = new Uint8Array(n * 4)
  columns.forEach((values, lane) => {
    let active = 0
    for (let i = 0; i < n; i++) {
      active += values[i]
      data[i * 4 + lane] = active > 0 ? 255 : 0
    }
  })
  const map = new T.DataTexture(data, n, 1)
  map.needsUpdate = true
  return map
}

const vert = /* glsl */ `
  varying vec2 st;
  void main(){
    st=uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }
`
const logic = /* glsl */ `
  varying vec2 st;
  uniform vec4 live;
  uniform float progress, motion, mode, seed, highlight;
  uniform sampler2D chart;
  vec3 palette(int lane){
    if(lane==0)return vec3(.16,.91,.79);
    if(lane==1)return vec3(.73,.54,1.);
    if(lane==2)return vec3(1.,.702,.31);
    return vec3(.50,.665,.795);
  }
  float block(vec2 p,vec2 extent){
    vec2 aa=max(vec2(.003),fwidth(p)*.53);
    vec2 uv=1.-smoothstep(extent-aa,extent+aa,abs(fract(p)-.5));
    return uv.x*uv.y;
  }
  void main(){
    bool both=live.x>0. && live.y>0.;
    int kind=both?(st.y<.5?0:1):live.x>0.?0:live.y>0.?1:live.z>0.?2:3;
    vec3 tint=palette(kind);
    if(mode>1.5){
      vec2 d=abs(st-.5)-vec2(.303,.264);
      float dist=length(max(vec2(0.),d))+min(max(d.x,d.y),0.);
      float halo=.19*exp(-abs(dist)*19.)+.13*exp(-abs(dist)*42.);
      gl_FragColor=vec4(tint,halo);
      return;
    }
    if(mode>.5){
      vec4 marks=texture2D(chart,vec2(st.x,.5));
      float cursor=1.-smoothstep(.001,.005+fwidth(st.x),abs(st.x-progress));
      int lane=int(min(3.,floor(st.y*4.)));
      float on=marks[lane];
      float lum=(st.x<=progress?.79:.42);
      vec3 c=mix(vec3(.053,.086,.11),palette(lane)*lum,on);
      c*=.76+.24*block(st*vec2(1.,4.),vec2(.5,.443));
      gl_FragColor=vec4(mix(c,vec3(.96,.99,1.),cursor*.95),1.);
      return;
    }
    float running=max(max(live.x,live.y),max(live.z,live.w));
    vec2 grid=st*vec2(24.,16.);
    vec2 cell=floor(grid);
    float tone=fract(sin(dot(cell,vec2(12.74,9.28))+seed)*7957.51);
    float ripple=.5+.5*sin(cell.x*.43+cell.y*.39+seed-motion+.78*sin(cell.y*.47+motion*.5));
    float sweep=1.-smoothstep(.006,.132,abs((cell.x+.5)/24.-highlight));
    float energy=.57+tone*.20+ripple*ripple*.43+sweep*.46;
    float edge=block(grid,vec2(.442,.406));
    float group=block(grid/vec2(6.,4.),vec2(.469,.452));
    float quad=block(grid/vec2(12.,8.),vec2(.482,.47));
    vec3 etched=vec3(.045,.104,.139)+.08*vec3(.4,.68,.79)*tone;
    float grain=block(grid*vec2(3.,4.),vec2(.46,.42));
    vec3 pulse=tint*energy*(.075+edge*(.73+.18*grain))+vec3(.22)*edge*(pow(ripple,3.)+sweep);
    vec3 color=mix(etched*(.45+edge*.68),pulse,running);
    color*=.23+.77*group*quad;
    color+=.09*running*vec3(.48,.72,.83)*smoothstep(.40,.5,abs(st.y-.5));
    gl_FragColor=vec4(color,1.);
  }
`
const softness = /* glsl */ `
  varying vec2 st;
  uniform float strength;
  void main() {
    vec2 d=max(vec2(0.),abs(st-.5)-vec2(.257,.215));
    float a=exp(-dot(d,d)*60.)*(1.-smoothstep(.16,.238,length(d)));
    gl_FragColor=vec4(.027,.062,.091,a*strength);
  }
`
function packageParts() {
  const mask = new Parts(),
    metal = new Parts(),
    parts = new Components()
  mask
    .plate(0, 0, -0.396, 4.51, 3.02, 0.18, '#172331', 0.205, 0.047)
    .plate(0, 0, -0.193, 4.56, 3.06, 0.107, '#0b181e', 0.201)
    .plate(0, 0, -0.061, 4.51, 3.02, 0.056, '#193038', 0.199)
    .plate(0, 0, 0, 4.13, 2.76, 0.078, '#091018', 0.16)
    .plate(0, 0, 0.078, 3.98, 2.62, 0.108, '#1c3036', 0.151)
    .plate(0, 0, 0.174, 3.93, 2.59, 0.14, '#111d29', 0.127)
    .plate(0, 0, 0.356, 3.58, 2.177, 0.065, '#0b191e', 0.076)
    .plate(0, -0.12, 0.424, 2.73, 1.79, 0.1, '#142832', 0.047)
    .plate(0, -0.12, 0.52, 2.6, 1.666, 0.039, '#061720', 0.033)
  metal
    .plate(0, 0, -0.235, 4.56, 3.06, 0.045, '#758490', 0.199)
    .plate(0, 0, -0.083, 4.53, 3.04, 0.029, '#9aa8b4', 0.2)
    .plate(0, 0, 0.1, 4.01, 2.65, 0.037, '#96978e', 0.15)
    .plate(0, 0, 0.273, 3.93, 2.56, 0.117, '#b2c0cd', 0.145, 0.042)
    .plate(0, 0, 0.384, 3.635, 2.265, 0.021, '#586469', 0.088)
    .plate(0, -0.12, 0.472, 2.712, 1.76, 0.051, '#97a8b4', 0.058)
  for (const sign of [-1, 1]) {
    for (const end of [-1, 1]) {
      const x = 2.111 * sign,
        z = end * 1.327
      metal.plate(x, z, -0.004, 0.163, 0.163, 0.05, '#778894', 0.049)
      mask.plate(x, z, 0.045, 0.091, 0.091, 0.01, '#10202b', 0.029)
      parts.add(x, z, 0.054, 0.065, 0.016, 0.005, '#a1afbe')
      parts.add(x, z, 0.054, 0.016, 0.065, 0.005, '#a1afbe')
    }
    for (let i = 0; i < 38; i++) {
      const x = (i - 18.5) * 0.099
      parts.add(x, sign * 1.404, 0.003, 0.043, 0.094, 0.018, i % 6 === 0 ? '#bb9759' : '#61757d')
      parts.add(x, sign * 1.195, 0.387, 0.063, 0.034, 0.013, i % 3 === 0 ? '#748390' : '#a7b5bc')
      parts.add(x, sign * 1.307, 0.146, 0.054, 0.061, 0.048, '#a88d60')
      parts.add(x, sign * 1.521, -0.187, 0.052, 0.035, 0.068, i % 5 ? '#6f7b88' : '#273647')
    }
    for (let i = 0; i < 18; i++) {
      const z = (i - 8.5) * 0.126
      parts.add(sign * 2.11, z, 0.002, 0.202, 0.061, 0.044, '#0a131a')
      parts.add(sign * 2.18, z, 0.047, 0.046, 0.055, 0.009, '#97a4a9')
      const dz = (i - 8.5) * 0.095 - 0.113
      parts.add(sign * 1.562, dz, 0.418, 0.274, 0.074, 0.083, '#374959')
      parts.add(sign * 1.562, dz, 0.493, 0.257, 0.046, 0.012, '#8696a0')
    }
  }
  return { mask: mask.geometry(), metal: metal.geometry(), parts: parts.mesh() }
}

function chip(parts: ReturnType<typeof packageParts>, index: number) {
  const root = new T.Group()
  root.rotation.y = -0.235
  const shadow = plane(
    6.55,
    4.83,
    -0.588,
    new T.ShaderMaterial({
      uniforms: { strength: { value: 0.64 } },
      vertexShader: vert,
      fragmentShader: softness,
      transparent: true,
      depthWrite: false,
    }),
  )
  const metal = solid(parts.metal, true)
  const die = new T.ShaderMaterial({
    uniforms: {
      chart: { value: null },
      live: { value: new T.Vector4(0, 0, 0, 0) },
      progress: { value: 0 },
      highlight: { value: -1 },
      mode: { value: 0 },
      motion: { value: 0 },
      seed: { value: 0.67 + index * 0.732 },
    },
    vertexShader: vert,
    fragmentShader: logic,
  })
  const track = die.clone()
  track.uniforms.mode.value = 1
  const glow = die.clone()
  glow.uniforms.mode.value = 2
  glow.uniforms.live = die.uniforms.live
  glow.transparent = true
  glow.depthWrite = false
  glow.blending = T.AdditiveBlending
  const halo = plane(4.24, 3.1, 0.563, glow)
  halo.position.z = -0.12
  const surface = plane(2.57, 1.637, 0.56, die)
  surface.position.z = -0.12
  const rail = plane(3.36, 0.215, 0.433, track)
  rail.position.z = 0.923
  const strip = plane(3.71, 0.031, 0.397, new T.MeshBasicMaterial({ color: '#465769' }))
  strip.position.z = 1.226
  const front = new T.Mesh(new T.BoxGeometry(1.27, 0.043, 0.028), strip.material)
  front.position.set(0, 0.217, 1.297)
  root.add(shadow, metal, solid(parts.mask), parts.parts.clone(), surface, halo, rail, strip, front)
  let group: TraceGroup | undefined, texture: T.DataTexture | undefined
  function apply(frame: TraceFrame, light: boolean, hover: boolean, reduced: boolean) {
    if (group !== frame.group) {
      texture?.dispose()
      group = frame.group
      texture = timeline(group)
      die.uniforms.chart.value = track.uniforms.chart.value = texture
    }
    shadow.material.uniforms.strength.value = light ? 0.36 : 0.86
    metal.material.color.setScalar(hover ? 1.37 : 1)
    const [compute, comm, phase, other] = frame.lanes
    strip.material.color.set(
      hover
        ? '#e5fbff'
        : compute
          ? '#59ebdb'
          : comm
            ? '#b697ff'
            : phase
              ? '#fab456'
              : other
                ? '#8daabc'
                : '#465769',
    )
    die.uniforms.live.value.set(+!!compute, +!!comm, +!!phase, +!!other)
    die.uniforms.motion.value = reduced ? 0 : frame.progress * 24
    // The moving highlight is the selected operation's own elapsed fraction.
    // Suppress it on very short spans and simultaneous compute/communication.
    const event = frame.current
    const timed =
      !reduced &&
      event &&
      !(compute && comm) &&
      (compute || comm) &&
      event.end - event.start >= (group.end - group.start) * 0.012
    die.uniforms.highlight.value = timed ? frame.eventProgress : -1
    halo.visible = !!event
    track.uniforms.progress.value = frame.progress
  }
  return {
    root,
    apply,
    release() {
      texture?.dispose()
      texture = undefined
      group = undefined
      die.uniforms.chart.value = track.uniforms.chart.value = null
    },
  }
}

export function traceStage(host: HTMLElement) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' })
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;width:100%;height:100%'
  host.append(canvas)
  const scene = new T.Scene()
  const sky = environment()
  scene.environment = sky
  const key = new T.DirectionalLight(0xf4f9ff, 1.91)
  key.position.set(-4, 7, 1)
  const rim = new T.DirectionalLight(0x99cfff, 1.81)
  rim.position.set(2, 4, -7)
  const bounce = new T.DirectionalLight(0xafc7d8, 1.18)
  bounce.position.set(-2, 1.6, 8)
  const fill = new T.HemisphereLight(0xbcd8ed, 0x2d4154, 0.39)
  scene.add(key, rim, bounce, fill)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 100)
  camera.position.set(0, 12.1, 16)
  camera.lookAt(0, 0, 0)
  const all = new T.Group()
  scene.add(all)
  const parts = packageParts()
  const chips = Array.from({ length: 4 }, (_, i) => chip(parts, i))
  for (const c of chips) all.add(c.root)
  let current: TraceFrame[] = []
  let w = 0,
    h = 0,
    dpr = 0,
    disposed = false
  function paint() {
    if (disposed || (document.hidden && w > 0) || !current.length) return
    const width = host.clientWidth,
      height = host.clientHeight,
      ratio = Math.min(2, window.devicePixelRatio || 1)
    if (!width || !height) return
    if (w !== width || h !== height || dpr !== ratio) {
      w = width
      h = height
      dpr = ratio
      renderer.setPixelRatio(dpr)
      renderer.setSize(w, h, false)
    }
    const spacing = w / current.length
    const scale = Math.min(spacing / 5.86, h / 3.46)
    camera.left = -w / scale / 2
    camera.right = -camera.left
    camera.top = h / scale / 2
    camera.bottom = -camera.top
    camera.updateProjectionMatrix()
    chips.forEach((chip, i) => {
      chip.root.position.x = ((i - (current.length - 1) / 2) * spacing) / scale
    })
    renderer.render(scene, camera)
  }
  const resize = new ResizeObserver(paint)
  resize.observe(host)
  document.addEventListener('visibilitychange', paint)
  return {
    sync(frames: TraceFrame[], theme: Surface, hover: number, reduced: boolean) {
      current = frames
      scene.environmentIntensity = studio[theme].environment
      fill.intensity = studio[theme].hemisphere
      chips.forEach((c, i) => {
        const visible = i < frames.length
        if (visible) c.apply(frames[i], theme === 'light', hover === i, reduced)
        else if (c.root.visible) c.release()
        c.root.visible = visible
      })
      paint()
    },
    dispose() {
      disposed = true
      resize.disconnect()
      document.removeEventListener('visibilitychange', paint)
      chips.forEach((c) => c.release())
      disposeGraph(all)
      sky.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
