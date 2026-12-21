// iOS 27 system colors and Liquid Glass surfaces, matching the web app's index.css.
import { useColorScheme } from 'react-native'

export interface Theme {
  dark: boolean
  blue: string
  red: string
  green: string
  label: string
  label2: string
  label3: string
  fill: string
  fill2: string
  bg: string
  /** Glass where blur is not available (Android), and its edge highlight. */
  glassBg: string
  glassEdge: string
  /** Ambient color washes behind the cards. */
  ambient: [string, string, string]
}

export const darkTheme: Theme = {
  dark: true,
  blue: '#0a84ff',
  red: '#ff453a',
  green: '#30d158',
  label: '#ffffff',
  label2: 'rgba(235,235,245,0.62)',
  label3: 'rgba(235,235,245,0.32)',
  fill: 'rgba(118,118,128,0.26)',
  fill2: 'rgba(118,118,128,0.38)',
  bg: '#000000',
  glassBg: 'rgba(36,36,40,0.86)',
  glassEdge: 'rgba(255,255,255,0.14)',
  ambient: ['rgba(10,132,255,0.34)', 'rgba(94,92,230,0.30)', 'rgba(100,210,255,0.16)'],
}

export const lightTheme: Theme = {
  dark: false,
  blue: '#007aff',
  red: '#ff3b30',
  green: '#34c759',
  label: '#000000',
  label2: 'rgba(60,60,67,0.62)',
  label3: 'rgba(60,60,67,0.32)',
  fill: 'rgba(120,120,128,0.12)',
  fill2: 'rgba(120,120,128,0.20)',
  bg: '#f2f2f7',
  glassBg: 'rgba(255,255,255,0.88)',
  glassEdge: 'rgba(255,255,255,0.75)',
  ambient: ['rgba(0,122,255,0.22)', 'rgba(88,86,214,0.18)', 'rgba(90,200,250,0.20)'],
}

/** Follows the system's light/dark setting. The call screen always uses darkTheme. */
export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? darkTheme : lightTheme
}

export const type = {
  largeTitle: { fontSize: 28, fontWeight: '700', letterSpacing: -0.5 },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: -0.4 },
  body: { fontSize: 17, lineHeight: 23, letterSpacing: -0.2 },
  subhead: { fontSize: 15, lineHeight: 20, letterSpacing: -0.1 },
  footnote: { fontSize: 13, lineHeight: 18 },
} as const
