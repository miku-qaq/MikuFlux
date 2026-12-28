// Orthographic exploded view. Dimensions here are drawing units, not a hardware specification.
// Project only at build time so the landing page needs neither WebGL nor an animation library.
const cos = 0.81
const sin = 0.586
const pitch = 0.46
const round = (n) => Math.round(n * 100) / 100
const project = (x, y, down = 0) => [round(x * cos - y * sin), round((x * sin + y * cos) * pitch + down)]
const plane = (height, body) =>
  `<g transform="matrix(${cos} ${sin * pitch} ${-sin} ${cos * pitch} 0 ${height})">${body}</g>`
const repeat = (count, fn) => Array.from({ length: count }, (_, i) => fn(i)).join('')
const use = (id, x = 0, y = 0) => `<use href="#mf-${id}" x="${x}" y="${y}"/>`
const paint = (id) => (id.startsWith('#') || id.startsWith('var(') ? id : `url(#mf-${id})`)
const rect = (w, h, r, fill, attrs = '') =>
  `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${r}" fill="${paint(fill)}" ${attrs}/>`

// Draw the near faces as a single continuous strip. The corner chamfers are shared
// by the top face, the side faces and the fine highlight on the machined edge.
function plate(y, width, depth, cut, thickness, top, side, edge = '#ffffff55', lit = false) {
  const x = width / 2,
    z = depth / 2
  const corners = [
    [-x, z - cut],
    [-x + cut, z],
    [x - cut, z],
    [x, z - cut],
    [x, -z + cut],
    [x - cut, -z],
    [-x + cut, -z],
    [-x, -z + cut],
  ]
  const face = corners.map(([u, v]) => project(u, v))
  const front = face.slice(0, 5)
  const back = front.toReversed().map(([u, v]) => [u, round(v + thickness)])
  return `<g transform="translate(0 ${y})">
    <polygon points="${[...front, ...back].join(' ')}" fill="${paint(side)}"/>
    <polygon points="${face.join(' ')}" fill="${paint(top)}" stroke="${edge}" stroke-width=".72"/>
    ${lit ? rimLight(face) : ''}
  </g>`
}

// Keep the two moving highlights half a perimeter apart, even on chamfered corners.
function rimLight(face) {
  const outline = `M${face.join('L')}Z`
  return `<g class="rim-light" fill="none">
    ${['wake', 'beam', 'tip'].map((part) => `<path class="${part}" pathLength="200" d="${outline}"/>`).join('')}
  </g>`
}

// The first part of each trace is hidden by the base.
function traces() {
  return `<g class="traces" fill="none">
    <path id="mf-left-lines" d="M-200 300l-63-21h-42M-200 319l-51-17h-22l-20-10h-35M-164 342l-64 40h-41"/>
    <path id="mf-right-lines" d="M204 301l53-33h21l19-12h21M213 316l43-27h40M186 342l63 21h29l24 8h18"/>
    <use href="#mf-left-lines"/>
    <use href="#mf-right-lines"/>
  </g>`
}

function gradient(name, colors, attrs = '') {
  return `<linearGradient id="mf-${name}" ${attrs}>${colors
    .map((stop, i) => {
      const [color, offset = i / (colors.length - 1)] = stop.split(' ')
      return `<stop offset="${round(Number(offset))}" stop-color="${color}"/>`
    })
    .join('')}</linearGradient>`
}

function materials() {
  return [
    gradient('frame', ['#95a7af', '#f4f8f8', '#a2b1bb', '#e0eaed', '#8b9da9'], 'x2=".83" y2=".76"'),
    gradient('alloy', [
      '#536270',
      '#bdcad1 .06',
      '#ecf0f1 .11',
      '#aabac4 .32',
      '#738994 .59',
      '#d5e0e5 .63',
      '#f2f8fa .64',
      '#738491 .66',
      '#465661 .81',
      '#8fa1ad .97',
      '#e0e7e8',
    ]),
    gradient('graphite', [
      '#101a25',
      '#394b55 .12',
      '#202d35 .62',
      '#41525b .64',
      '#141e28 .66',
      '#0a121d .9',
      '#394954',
    ]),
    gradient('board', ['#365661', '#1c393e', '#102932'], 'x2=".76" y2=".63"'),
    gradient('socket', ['#1c4b4c', '#49a49c', '#1a595c', '#174a4f'], 'x2="1" y2=".42"'),
    gradient(
      'ceramic',
      ['var(--lid-a)', 'var(--lid-b)', 'var(--lid-c)'],
      'x1=".08" y1=".2" x2=".84" y2=".83"',
    ),
    gradient('cap-edge', [
      '#707e86',
      '#d7e0e4 .05',
      '#b2c0c7 .09',
      '#8c9fa9 .54',
      '#ecf4f5 .56',
      '#eff6f6 .58',
      '#788c9a .6',
      '#516471 .8',
      '#9daeb9',
    ]),
    gradient('gold', ['#b48955', '#ffdfa1', '#dba064', '#fee8b0'], 'x2=".96" y2=".26"'),
    gradient('mark', ['var(--inlay-a)', 'var(--inlay-b)'], 'x1=".1" y1=".1" x2=".8" y2=".85"'),
    gradient('cell', ['#457c9d', '#79bcdc', '#427599'], 'x2=".45" y2="1"'),
    gradient('die', ['#09746e', '#69d6bc', '#199f92', '#136566'], 'x1=".06" y1=".35" x2=".87" y2=".59"'),
  ].join('')
}

function components() {
  // Six memory stacks with four columns and eight rows, as in src/twin/activity.ts.
  return `
    <g id="mf-bank">
      ${plate(1, 46, 63, 3, 6, '#0a1822', '#0b171f', '#0b1b21')}
      ${plate(-4, 44, 61, 2, 5, '#40505d', 'graphite', '#98b6bd')}
      ${plane(
        -4,
        `
        ${rect(41, 58, 1, '#182f42')}
        ${rect(38, 55, 0, 'cell')}
        <path d="M-9.5-28v56M0-28v56M9.5-28v56${repeat(7, (i) => 'M-19 ' + (i - 3) * 6.9 + 'h38')}" stroke="#142b3b" stroke-width="1.65"/>
        <path d="M-19 0h38" stroke="#1e3146" stroke-width="2.5"/>
      `,
      )}
    </g>
    <g id="mf-bolt">
      <circle r="8" fill="#13232c" stroke="#8b9fa9" stroke-width="1.2"/>
      <circle r="6" fill="url(#mf-frame)"/>
      <path d="M-3 0h6M0-3v6" stroke="#273440" stroke-width="2.1" stroke-linecap="round"/>
    </g>
    <g id="mf-trim">
      ${rect(14, 201, 3, '#0c181e', 'stroke="#718994" stroke-width="1.2"')}
      <rect x="-5" y="-97" width="10" height="194" fill="url(#mf-frame)" />
      <path d="M0 -97V97" stroke="#607283" stroke-width="10" stroke-dasharray="2 3"/>
      <path d="M0 -97V97" stroke="#0e1b22" stroke-width="10" stroke-dasharray="4 7.5"/>
    </g>
    <g id="mf-contact">
      ${rect(6, 12, 1, '#0c151c')}
      ${rect(5, 10, 1, 'gold')}
      ${rect(5, 5, 0, '#39474b')}
    </g>
    <g id="mf-socket-edge">
      <path d="M-92 102h184" stroke="#e6c68d" stroke-width="5" stroke-dasharray="2.5 4"/>
      <circle cx="100" cy="100" r="3.2" fill="#e9d490"/>
      <circle cx="100" cy="100" r="1.7" fill="#134144"/>
    </g>
    <g id="mf-traces">
      ${repeat(
        7,
        (i) => `<path d="M${i * 10 + 6} 94v-14l-9-10v-13" stroke-width="1.6"/>
        <circle cx="${i * 10 + 6}" cy="94" r="2.3" fill="#c9bb88" stroke="none"/>`,
      )}
    </g>
    <g id="mf-rim">
      ${use('traces')}
      <use href="#mf-traces" transform="scale(-1 1)"/>
    </g>
    <path id="mf-monogram" d="M3 27V12l6-4 11 11L31 8l6 4v15M10 31V19l10 10 10-10v12"/>
    <radialGradient id="mf-pulse">
      <stop stop-color="#6bffeb"/>
      <stop offset="1" stop-color="#1deccd" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="mf-shade" x1=".35" y1="0" x2=".62" y2=".89">
      <stop stop-color="#011924" stop-opacity=".83"/>
      <stop offset=".75" stop-color="#06323b" stop-opacity="0"/>
    </linearGradient>
    <filter id="mf-contact-shadow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="6"/></filter>
    <filter id="mf-shadow" x="-50%" y="-70%" width="200%" height="240%"><feGaussianBlur stdDeviation="15"/></filter>
  `
}

function base() {
  const sockets = [-1, 1]
    .map(
      (sign) => `
    ${use('trim', sign * 168)}
    ${use('bolt', sign * 168, 127)}
    ${use('bolt', sign * 168, -127)}
    ${repeat(5, (i) => use('contact', sign * (148 - i * 10), 126))}
  `,
    )
    .join('')
  const stacks = [-1, 1]
    .map((sign) =>
      repeat(3, (i) => {
        const p = project(sign * 134, (i - 1) * 69, 300)
        return `<g transform="translate(${p})">${use('bank')}</g>`
      }),
    )
    .join('')
  return `
    <g>
      ${plane(341, rect(377, 300, 20, 'var(--contact)', 'filter="url(#mf-shadow)" opacity=".29"'))}
      ${plane(337, rect(357, 286, 13, 'var(--contact)', 'filter="url(#mf-contact-shadow)" opacity=".46"'))}
    </g>
    ${plate(324, 374, 304, 17, 11, '#26333b', 'graphite', '#485967')}
    ${plate(319, 379, 306, 18, 5, 'frame', 'alloy')}
    ${plate(309, 378, 304, 17, 10, '#11252b', 'graphite', '#5d7c83')}
    <g transform="matrix(${cos} ${sin * pitch} 0 1 ${project(0, 152, 314)})">
      ${rect(312, 8, 2, '#0c1921')}
      <path d="M-151 0H151" stroke="#d7ba83" stroke-width="6" stroke-dasharray="5 4"/>
      ${rect(79, 8, 2, '#0c1921')}
      ${rect(65, 3, 1.5, '#61dac2')}
    </g>
    <g transform="matrix(${-sin} ${cos * pitch} 0 1 ${project(189, 0, 314)})">
      <path d="M-112 0H112" stroke="#5b7282" stroke-width="8" stroke-dasharray="2 4"/>
    </g>
    ${plate(307, 380, 306, 17, 2, '#89989c', 'gold')}
    ${plate(296, 380, 306, 17, 11, 'frame', 'alloy', '#c1cdd1', true)}
    ${plate(295, 365, 290, 14, 2, '#13252d', '#18272b', '#768990')}
    ${plate(294, 359, 284, 13, 2, 'board', '#1a2935', '#648185')}
    ${plane(
      294,
      `
      ${sockets}
      ${repeat(30, (i) => use('contact', i * 10 - 145, -125))}
      ${rect(198, 28, 5, '#102027', 'transform="translate(0 126)" stroke="#5d767a" stroke-width="1.8"')}
      <text y="132.5" fill="#d3e4ea" font-size="19" font-weight="600" letter-spacing="2.5" text-anchor="middle">MikuFlux</text>
      <circle cx="82" cy="126" r="3.3" fill="#68f0c8"/>
      <path d="M-88 126h13m3 0h5" stroke="#8ea6ab" stroke-width="2"/>
    `,
    )}
    ${stacks}
    ${plate(282, 210, 210, 6, 12, 'frame', 'graphite')}
    ${plate(276, 202, 202, 5, 6, '#15393f', 'alloy')}
    ${plane(276, rect(191, 191, 4, 'socket'))}
    ${plane(
      276,
      `<g stroke="#8ad7c9" fill="none" opacity=".77">
      ${repeat(4, (i) => `<use href="#mf-rim" transform="rotate(${90 * i})"/>`)}
      ${rect(110, 110, 5, '#245359')}
    </g>`,
    )}
    ${plane(276, rect(180, 180, 10, '#0a1d23', 'filter="url(#mf-shadow)" opacity=".56"'))}
  `
}

function die() {
  // Model the same four quadrants and 4x4 tile groups as the desktop twin.
  const coord = (n) => round(-89 + n * 10.5 + Math.floor(n / 4) * 3 + Math.floor(n / 8) * 2.5)
  // Combine all cells with the same ink into one path.
  const inks = Array(17).fill('')
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 16; col++) {
      const ink = (row * 5 + col * 13 + row * col * 3) % inks.length
      inks[ink] += `M${coord(col)} ${coord(row)}h8.8v8.8h-8.8Z`
    }
  }
  const grid = inks
    .map((d, ink) => {
      const tone = ink < 5 ? '#083f48' : ink < 11 ? '#0d6969' : '#d7ffee'
      return `<path d="${d}" fill="${tone}" opacity="${round(0.12 + (ink % 5) * 0.1)}"/>`
    })
    .join('')
  return `
    ${plate(207, 218, 218, 8, 5, '#101f29', 'graphite', '#65858b')}
    ${plate(202, 217, 217, 7, 5, '#186464', 'socket', '#a1ddd3')}
    ${plane(
      202,
      repeat(4, (i) => `<g transform="rotate(${90 * i})">${use('socket-edge')}</g>`),
    )}
    ${plate(195, 194, 194, 4, 7, '#203a43', 'alloy', '#d4eeee', true)}
    ${plane(
      195,
      `
      ${rect(188, 188, 2, '#102e34')}
      ${rect(178, 178, 1, 'die')}
      <g stroke="#164546" stroke-width="1.4">${grid}</g>
      ${rect(179, 179, 0, 'shade')}
      <path d="M-90 -45h180M-90 45h180M-45 -90v180M45 -90v180" stroke="#134f54" stroke-width="3"/>
      <path d="M-90 0h180M0 -90v180" stroke="#14393e" stroke-width="5"/>
      <circle class="core-pulse" r="88" fill="url(#mf-pulse)"/>
    `,
    )}
  `
}

function cap() {
  return `
    ${plate(116, 208, 208, 10, 4, '#324957', 'graphite', '#91acb2')}
    ${plate(104, 214, 214, 11, 12, 'frame', 'cap-edge', '#e4eeee', true)}
    ${plate(101, 208, 208, 10, 3, 'ceramic', 'cap-edge', 'var(--lip)')}
    ${plane(
      101,
      `
      <path d="M-86 -95h172l9 9v172l-9 9h-172l-9-9v-172Z" fill="none" stroke="var(--etch)" stroke-width="1.5"/>
      <path d="M-86 84h12l-12-12Z" fill="var(--etch)"/>
      <path d="M45 83h40" stroke="var(--etch)" stroke-width="6" stroke-dasharray="2 3"/>
      <path d="M-83 -82h13m-13 5h8" stroke="var(--etch)" stroke-width="2.3" stroke-linecap="round"/>
      <g transform="translate(-57 -54) scale(2.85)" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="4.2">
        <use href="#mf-monogram" transform="translate(.46 .55)" stroke="var(--lip)"/>
        <use href="#mf-monogram" transform="translate(-.32 -.4)" stroke="var(--recess)"/>
        <use href="#mf-monogram" stroke="url(#mf-mark)"/>
      </g>
    `,
    )}
  `
}

// Assembly guides align to the contact holes on the two visible corners.
function guides() {
  return [-1, 1]
    .map((sign) => {
      const [x, y] = project(100 * sign, -100 * sign)
      return `<path d="M${x} ${y + 109}v163" stroke="var(--guide)" stroke-width="1" stroke-dasharray="3 4"/>`
    })
    .join('')
}

export function processor() {
  return `<svg class="package" viewBox="0 0 720 480" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>${materials()}${components()}</defs>
    <g transform="translate(360)">
      ${traces()}
      ${base()}
      <g class="guides">${guides()}</g>
      <g class="die">${die()}</g>
      <g class="lid">${cap()}</g>
    </g>
  </svg>`
}
