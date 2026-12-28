import * as T from 'three'
import type { Observation } from '../types'
import { logEntries, type LogEntry } from '../views/jobLog.ts'
import { layerCount, recordedEvent } from './jobLayers.ts'

type Mark = NonNullable<ReturnType<typeof recordedEvent>>
type Cue = { stage: Mark['stage']; first: number; sheet: number }

// Only draw a path through an unbroken run in the same log prefix. A gap,
// duplicate, phase change or jump to another step starts a new segment.
// Do not infer intermediate layers from separate polls or from SM activity.
export function flowCue(job: Observation, entry?: LogEntry, cursor?: number): Cue | undefined {
  const layers = layerCount(job.layers)
  if (!layers || layers > 65536) return
  const mark = recordedEvent(job, entry)
  if (!mark) return
  const { stage, sheet } = mark
  if (entry) {
    const entries = logEntries(job)
    if (!entries || cursor == null || entries[cursor] !== entry) return
    if (stage !== 'optimizer' && mark.ordinal && sheet >= 0) {
      let first = sheet
      const increment = stage === 'forward' ? 1 : -1
      for (let i = cursor - 1; i >= 0; i--) {
        const prev = entries[i]
        if (
          prev.step !== entry.step ||
          prev.phase !== stage ||
          prev.activeLayer == null ||
          prev.activeLayer + increment !== entries[i + 1].activeLayer
        )
          break
        first = recordedEvent(job, prev)!.sheet
      }
      return { stage, first, sheet }
    }
  }
  if (stage === 'optimizer' || sheet >= 0) return { stage, first: sheet, sheet }
}

const vertexShader = /* glsl */ `
  varying vec2 uv0;
  void main() {
    uv0 = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`

// The moving highlight is confined to a chamfered band outside the plate.
// The optimizer gets its own violet dial below the stack, never a layer ID.
const rimShader = /* glsl */ `
  varying vec2 uv0;
  uniform vec2 size;
  uniform float t, glow, direction, light;
  uniform vec3 tint;
  void main() {
    vec2 p = (uv0 - .5) * (size + .52);
    vec2 q = abs(p) - .5 * size;
    float r = max(max(q.x,q.y),(q.x+q.y+.115)*.7071);
    float angle = atan(p.y, p.x)/6.2831853;
    float turn = angle*direction;
    float stroke = .011;
    float body = .0;
    if (direction == 0.) {
      turn = angle;
      r = length(p)-.93;
      float ticks = smoothstep(.58,.95,cos(angle*6.2831853*36.));
      body = .44*ticks*(1.-smoothstep(.015,.032,abs(r+.095)));
      body += .39*(1.-smoothstep(.002,.015,abs(r-.089)));
      stroke = .021;
    } else {
      r -= .057;
    }
    float aa = max(.001,fwidth(r)*.6);
    float head = abs(fract(3.*turn - t + .5)-.5);
    float wave = 1.-smoothstep(.015,.26,head);
    float band = 1.-smoothstep(stroke-aa,stroke+aa,abs(r));
    float spill = glow*exp(-r*r*280.)*(.12+.34*wave);
    float ink = band*(.35+.65*wave);
    vec3 c = mix(tint,vec3(.92,1.,1.),.74*wave*band*(1.-light));
    gl_FragColor = vec4(c,min(1.,body+ink+spill));
  }
`

// This narrow plane faces the orbit azimuth so that the arrows read in
// either camera preset. Its endpoints are at the actual two sheet heights.
const railShader = /* glsl */ `
  varying vec2 uv0;
  uniform float t, span, direction, glow, light;
  uniform vec3 tint;
  void main() {
    vec2 p=(uv0-.5)*vec2(.31,span+.29);
    float h=.5*span;
    float y=-direction*p.y;
    float aa=max(.001,.56*fwidth(y));
    float x=abs(p.x);
    float d=length(vec2(p.x,max(0.,abs(y)-h)));
    float line=1.-smoothstep(.01-aa,.01+aa,d);
    float wave=1.-smoothstep(.0,.38,abs(fract((y+h)*2.3-t+.5)-.5));
    float arrow=max(abs(y-h+.82*x)-.018,x-.078);
    float tip=1.-smoothstep(-aa,aa,arrow);
    float dot=(1.-smoothstep(.022-aa,.022+aa,length(vec2(x,y+h))))*step(.03,h);
    float core=max(tip,max(dot,line*(.42+.58*wave)));
    float halo=glow*(.14+.24*wave)*exp(-d*d*280.);
    vec3 c=mix(tint,vec3(.95,1.,1.),(1.-light)*line*wave*.81);
    gl_FragColor=vec4(c,min(1.,core+halo));
  }
`

export function jobFlow(stack: { width: number; depth: number; plates: T.Mesh[]; count: number }) {
  const group = new T.Group()
  const size = new T.Vector2(stack.width, stack.depth)
  const uniforms = {
    size: { value: size },
    t: { value: 0 },
    span: { value: 0 },
    direction: { value: 1 },
    glow: { value: 1 },
    light: { value: 0 },
    tint: { value: new T.Vector3() },
  }
  function surface(fragmentShader: string) {
    const m = new T.Mesh(
      new T.PlaneGeometry(),
      new T.ShaderMaterial({
        uniforms,
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
      }),
    )
    m.renderOrder = 24
    group.add(m)
    return m
  }
  const rim = surface(rimShader),
    rail = surface(railShader)
  rim.rotation.x = -Math.PI / 2
  rim.scale.set(size.x + 0.52, size.y + 0.52, 1)
  group.visible = false

  function configure(cue: Cue | undefined, angle: number, light: boolean, glow: boolean) {
    group.visible = !!cue
    if (!cue) return
    const { stage, first, sheet } = cue
    const optimizer = stage === 'optimizer'
    const tint = uniforms.tint.value
    if (optimizer) tint.set(0.74, 0.55, 1)
    else if (stage === 'forward') tint.set(0.11, 1, 0.78)
    else tint.set(0.32, 0.72, 1)
    if (light) tint.multiplyScalar(0.62)
    uniforms.light.value = Number(light)
    uniforms.direction.value = optimizer ? 0 : stage === 'forward' ? 1 : -1
    uniforms.glow.value = Number(glow)
    rail.visible = !optimizer
    if (optimizer) {
      rim.position.set(0, stack.plates[stack.count - 1].position.y - 0.21, 0)
      rim.renderOrder = 3
      return
    }
    const plate = stack.plates[sheet].position
    rim.position.copy(plate)
    rim.position.y -= 0.01
    rim.renderOrder = 24
    const top = stack.plates[first].position.y
    const span = (uniforms.span.value = Math.abs(top - plate.y))
    const x = Math.cos(angle),
      z = Math.sin(angle)
    const offset = 0.5 * (size.x * Math.abs(x) + size.y * Math.abs(z)) + 0.46
    rail.rotation.y = angle
    rail.position.set(-x * offset, (top + plate.y) / 2, z * offset)
    rail.scale.set(0.31, span + 0.29, 1)
  }
  return {
    group,
    configure,
    update: (phase: number) => {
      uniforms.t.value = phase
    },
  }
}
