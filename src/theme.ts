import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from 'react'
import { send } from './desktop'

export type Theme = 'light' | 'dark'
export type Appearance = Theme | 'system'
declare global {
  interface Window {
    __mfAppearance?: { mode: Appearance; system: Theme }
  }
}

export const ThemeContext = createContext<Theme>('dark')
export const useTheme = () => useContext(ThemeContext)
const media = matchMedia('(prefers-color-scheme: dark)')
function subscribe(change: () => void) {
  // WKWebView's media query reflects the window override. The app reports the actual OS appearance.
  if (window.__mfAppearance) {
    window.addEventListener('mikuflux-appearance', change)
    return () => window.removeEventListener('mikuflux-appearance', change)
  }
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}
function systemTheme(): Theme {
  return window.__mfAppearance?.system ?? (media.matches ? 'dark' : 'light')
}
export function initialAppearance(): Appearance {
  const mode = document.documentElement.dataset.appearance
  return mode === 'light' || mode === 'dark' ? mode : 'system'
}
export function useAppearance(mode: Appearance): Theme {
  const system = useSyncExternalStore(subscribe, systemTheme)
  const theme = mode === 'system' ? system : mode
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.appearance = mode
    root.dataset.theme = theme
  }, [mode, theme])
  useLayoutEffect(() => send('appearance', { mode }), [mode])
  return theme
}
