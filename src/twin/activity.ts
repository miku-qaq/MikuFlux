import * as T from 'three'

const vertexShader = /* glsl */ `
  varying vec2 st;
  void main() {
    st = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`

// These emissive layers write directly to the sRGB drawing buffer. All
// percentages are normalized by the caller. -1 represents missing data.
const common = /* glsl */ `
  varying vec2 st;
  uniform float rate, t, gain, seed, glow;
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
    float local = sin(dot(address,vec2(.33,.68)) + seed*3.5 - t*(.55+rate*.65));
    float turn = (.91*id + .26*local + t*(.016+.065*rate) + seed);
    float threshold = abs(fract(turn)*2. - 1.);
    float activeCell = 1.-smoothstep(rate-.05,rate+.05, threshold*.9+.05);
    float shimmer = .84 + .17*local + .09*sin(id*16.+t*1.8);
    float brightness = activeCell*shimmer*(.76+.25*rate);
    float groups = box(tile*.25,vec2(.460,.447));
    float quadrant = box(tile*.125,vec2(.474));
    float control = box(tile*vec2(.25,1.),vec2(.484,.353));
    float micron = box(tile*vec2(1.5,8.),vec2(.42,.45));
    float cells = box(tile,vec2(.455,.399));
    float pixels = 1./max(.001,max(fwidth(tile.x),fwidth(tile.y)));
    float micro = mix(.7, box(tile*vec2(3.,6.),vec2(.42)),smoothstep(6.,20.,pixels));
    float circuit = box(tile*vec2(.5,2.),vec2(.45,.19));
    vec3 base = vec3(.035,.075,.088) + vec3(.02,.098,.113)*(.41+id*.2+.12*sin(t*1.25));
    vec3 light = mix(vec3(.045,.61,.506), vec3(.54,1.04,.949), .29+.63*id+.25*local);
    vec3 c = base*(.43 + .49*cells + .10*circuit)
      + brightness*light*(.046 + cells*(.54+.42*micro) + .08*circuit)
      + glow*vec3(.012,.042,.035)*max(rate,0.);
    vec3 channel = vec3(.056,.113,.129) + vec3(.106,.225,.223) * (.31+.29*rate)*control
                 + vec3(.08,.115,.12)*micron;
    c = mix(channel,c,.098 + .902*groups*quadrant);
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
    vec3 c = mix(vec3(.094,.176,.27), cap, fill);
    if (rate < 0.) c = vec3(.15,.17,.20);
    float capLine=box(bank*vec2(.5,1.),vec2(.474,.376));
    float edge=box(st,vec2(.464));
    float sheen=.87+.085*st.y+.05*st.x;
    gl_FragColor = vec4(gain*c*sheen*(.49+.28*stripe+.235*capLine)*(.5+.5*edge), 1.);
  }
`

const halo = /* glsl */ `
  void main() {
    float r = length(max(abs(st-.5)-.186,vec2(0.)));
    float opacity = exp(-r*r*44.)*.125 + exp(-r*r*220.)*.079;
    opacity *= .59+.41*smoothstep(.0,.067,r);
    gl_FragColor = vec4(.03,.8,.675,gain*max(0.,rate)*opacity);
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
      t: { value: 0 },
      glow: { value: 1 },
      gain: { value: 1 },
    },
    depthWrite: !translucent,
    transparent: translucent,
    blending: translucent ? T.AdditiveBlending : T.NormalBlending,
  })
}
