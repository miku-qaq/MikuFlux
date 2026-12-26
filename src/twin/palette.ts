import type { TwinProps } from '../types'

export type Surface = TwinProps['theme']

// Appearance changes the studio, not the measurements. The die, memory and
// link shaders keep their original scales and activity colors in both modes.
export const studio = {
  dark: {
    backdrop: 'radial-gradient(ellipse 68% 73% at 50% 49%, #1a2732 0%, #101820 54%, #0b0e12 100%)',
    environment: 0.39,
    key: 1.56,
    rim: 1.23,
    bounce: 1.12,
    fill: 0.72,
    hemisphere: 0.32,
    roughness: 0.235,
    missingGain: 1,
    contact: { tint: 0x000000, opacity: 1, scale: 1 },
    label: {
      text: '#e0ecf0',
      secondary: '#a7b6c3',
      shadow: '0 3px 9px #0005',
      live: '#68e5d9',
      fault: '#f27676',
      offline: '#91a0ae',
      busy: '#69e1d3',
      warning: '#e9b25d',
      idle: '#98b7ba',
      unknown: '#8fa0b0',
      normal: { fill: '#121a22f2', edge: '#445360', leader: '#8ba2b5bb', pin: '#b3c6d2' },
      active: { fill: '#112e30f7', edge: '#46bab1', leader: '#65dfd9', pin: '#8af4e7' },
      pinShadow: '0 0 1px 1px #131d24',
      leaderShadow: 'none',
    },
  },
  light: {
    backdrop: 'radial-gradient(ellipse 65% 68% at 50% 54%, #dce5ec 0%, #edf2f6 56%, #f5f7f9 100%)',
    environment: 0.62,
    key: 1.74,
    rim: 1.29,
    bounce: 1.36,
    fill: 0.95,
    hemisphere: 0.52,
    roughness: 0.292,
    missingGain: 1.52,
    contact: { tint: 0x183747, opacity: 0.37, scale: 1.17 },
    label: {
      text: '#182e3c',
      secondary: '#455b68',
      shadow: '0 1px 2px #1734480b, 0 4px 10px #17344814',
      live: '#00685f',
      fault: '#aa2737',
      offline: '#52616f',
      busy: '#00685f',
      warning: '#945100',
      idle: '#3d6066',
      unknown: '#556374',
      normal: { fill: '#fffffff7', edge: '#bfced8', leader: '#668195', pin: '#526979' },
      active: { fill: '#e7faf7fc', edge: '#27998e', leader: '#167d75', pin: '#097f77' },
      pinShadow: '0 0 0 1px #fff,0 0 0 2px #102e4138',
      leaderShadow: '0 0 0 0.5px #ffffff5c',
    },
  },
}
