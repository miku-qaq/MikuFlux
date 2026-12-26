import * as T from 'three'

const vertexShader = /* glsl */ `
  varying vec2 st, localXZ;
  void main() {
    st = uv;
    localXZ = position.xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`

// These emissive layers write directly to the sRGB drawing buffer. All
// percentages are normalized by the caller. -1 represents missing data.
const common = /* glsl */ `
  varying vec2 st, localXZ;
  uniform float rate, t, gain, seed, glow, cycle, memBusy;
  float box(vec2 p, vec2 size) {
    vec2 a = max(fwidth(p)*.53, .003);
    vec2 xy = 1. - smoothstep(size - a, size + a, abs(fract(p)-.5));
    return xy.x * xy.y;
  }
  float noiseCell(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(.1031,.1030,.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x+q.y)*q.z);
  }
`

const die = /* glsl */ `
  void main() {
    // Interleaved local regions of activity. A triangular phase preserves
    // a roughly uniform threshold distribution for smooth, graded occupancy.
    vec2 tile = st * vec2(16., 16.);
    vec2 address = floor(tile);
    float id = noiseCell(address+seed);
    // A moving front changes local intensity even at a steady 100% busy.
    // Do not multiply wall time by rate: a new sample would jump the phase.
    vec2 p = (address + .5) / 16.;
    float slope = mix(-1.,1.,step(.50,fract(seed)));
    float local = sin(dot(p,vec2(8.4,5.3*slope)) + seed*3.5 - cycle
                     + .78*sin(p.y*5.7 + seed*2.1 + cycle*.5));
    float ripple = cos(dot(p,vec2(-6.1,9.7)) + seed*8. + cycle*.5);
    float crest = pow(.5+.5*local, 2.3);
    float turn = id + .105*local + .053*ripple + cycle*(.125/6.2831853) + seed;
    float threshold = abs(fract(turn)*2. - 1.);
    float activeCell = 1.-smoothstep(rate-.072,rate+.072,threshold*.856+.072);
    float shimmer = .56 + .56*crest + .103*ripple + .082*sin(id*16.+t*1.8);
    float brightness = activeCell*shimmer*(.84+.18*rate);
    float groups = box(tile*.25,vec2(.460,.447));
    float quadrant = box(tile*.125,vec2(.474));
    float control = box(tile*vec2(.25,1.),vec2(.484,.353));
    float micron = box(tile*vec2(1.5,8.),vec2(.42,.45));
    float cells = box(tile,vec2(.455,.399));
    float pixels = 1./max(.001,max(fwidth(tile.x),fwidth(tile.y)));
    float micro = mix(.7, box(tile*vec2(3.,6.),vec2(.42)),smoothstep(6.,20.,pixels));
    float circuit = box(tile*vec2(.5,2.),vec2(.45,.19));
    vec3 base = vec3(.035,.075,.088) + vec3(.02,.098,.113)*(.41+id*.2+.12*sin(t*1.25));
    vec3 light = mix(vec3(.047,.645,.556), vec3(.51,1.05,.94), .26+.57*id+.19*local);
    vec3 c = base*(.43 + .49*cells + .10*circuit)
      + brightness*light*(.046 + cells*(.54+.42*micro) + .08*circuit)
      + glow*vec3(.012,.042,.035)*max(rate,0.);
    vec3 channel = vec3(.056,.113,.129) + vec3(.106,.225,.223) * (.31+.29*rate)*control
                 + vec3(.08,.115,.12)*micron;
    c = mix(channel,c,.098 + .902*groups*quadrant);
    c += activeCell * crest * vec3(.142,.082,.084) * (.11+.89*cells);
    c += vec3(.034,.043,.045)*smoothstep(.44,.5,abs(st.y-.5));
    if (rate < 0.) c = vec3(.13,.16,.19) * (.63+.37*cells);
    gl_FragColor = vec4(c * gain, 1.);
  }
`

const memory = /* glsl */ `
  void main() {
    vec2 bank = st * vec2(4.,8.);
    float aa = max(.002, fwidth(st.y)*.45);
    float fill = (1.-smoothstep(rate-aa,rate+aa,st.y))*step(.00001,rate);
    float stripe = box(bank, vec2(.463,.425));
    vec3 cap = mix(vec3(.25,.49,.86),vec3(.63,.83,1.),.18+.29*st.y + .18*glow);
    cap = mix(cap, vec3(1.,.68,.31), smoothstep(.92,.98,rate)*.82);
    // Capacity controls the fill height. Only a separate memory utilization
    // sample may animate the filled region; missing or zero stops immediately.
    float wave = dot(localXZ,vec2(2.94,4.12)) - cycle + seed*3.;
    float band = pow(.5+.5*cos(wave), 3.);
    cap *= 1. + memBusy * (band*.56 - .18);
    cap += memBusy * band * vec3(.17,.15,.125);
    vec3 c = mix(vec3(.094,.176,.27), cap, fill);
    if (rate < 0.) c = vec3(.15,.17,.20);
    float capLine=box(bank*vec2(.5,1.),vec2(.474,.376));
    float edge=box(st,vec2(.464));
    float sheen=.87+.085*st.y+.05*st.x;
    gl_FragColor = vec4(gain*c*sheen*(.49+.28*stripe+.235*capLine)*(.5+.5*edge), 1.);
  }
`

const halo = /* glsl */ `
  uniform vec2 dieSize;
  uniform float bankPhase;

  // Short contacts pulse in place on measured memory activity. No particle
  // travels between banks and core, since neither direction nor BW is known.
  float pads(vec2 point, float start, float pitch, float limit, float offset) {
    float crossAxis = abs(fract(point.y / pitch + offset) - .5) * pitch;
    float wire = 1. - smoothstep(.017, .045 + fwidth(point.y)*.35, crossAxis);
    float joint = 1. - smoothstep(.060, .094, abs(point.x - start - .072));
    return joint * wire * (1. - smoothstep(limit-.02,limit,abs(point.y)));
  }
  void main() {
    float r = length(max(abs(st-.5)-.186,vec2(0.)));
    float opacity = exp(-r*r*44.)*.125 + exp(-r*r*220.)*.079;
    opacity *= .59+.41*smoothstep(.0,.067,r);
    vec2 local = (st-.5) * (dieSize * 2.12);
    bool hbm = dieSize.y > 1.6;
    float contacts = pads(vec2(abs(local.x),local.y),dieSize.x*.5,hbm?.661:.44,.81,hbm?.5:0.);
    if (!hbm) contacts += pads(vec2(abs(local.y),local.x),dieSize.y*.5,.44,.81,0.);
    float pulse = .58 + .42*cos(dot(local,vec2(2.94,-4.12))-bankPhase+seed*3.);
    vec3 lit = vec3(.03,.8,.675) * (max(0.,rate)*opacity)
             + vec3(.45,.77,1.) * (contacts * pulse * memBusy * .79);
    float strength = max(lit.r,max(lit.g,lit.b));
    gl_FragColor = vec4(lit/max(.0001,strength),gain*strength);
  }
`

export function activity(type: 'die' | 'memory' | 'halo', index: number) {
  const translucent = type === 'halo'
  return new T.ShaderMaterial({
    vertexShader,
    fragmentShader: common + { die, memory, halo }[type],
    uniforms: {
      seed: { value: index * 0.5698 + 0.05 },
      rate: { value: -1 },
      cycle: { value: 0 },
      memBusy: { value: 0 },
      dieSize: { value: new T.Vector2() },
      bankPhase: { value: 0 },
      t: { value: 0 },
      glow: { value: 1 },
      gain: { value: 1 },
    },
    depthWrite: !translucent,
    transparent: translucent,
    blending: translucent ? T.AdditiveBlending : T.NormalBlending,
  })
}

// Integrate the wave speed over frame time. The cycle wraps at 2000π so
// all phase terms, including the one-eighth speed oscillator, repeat continuously.
export function advancePhase(material: T.ShaderMaterial, seconds: number, busy: number) {
  if (seconds <= 0 || busy <= 0) return
  const u = material.uniforms
  u.cycle.value = (u.cycle.value + seconds * (1.25 + 2.35 * busy)) % (Math.PI * 2000)
}
