// Every screen except the call: ambient color washes behind a centered glass card.
import { LinearGradient } from 'expo-linear-gradient'
import { type ReactNode, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  type TextStyle,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { type Theme, type, useTheme } from '../theme'
import { Glass } from './Glass'
import { CameraGlyph } from './Icons'

function Backdrop({ theme }: { theme: Theme }) {
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.bg }]} pointerEvents="none">
      <LinearGradient
        colors={[theme.ambient[0], 'transparent']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.7, y: 0.55 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        colors={['transparent', theme.ambient[1]]}
        start={{ x: 0.3, y: 0.45 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        colors={['transparent', theme.ambient[2], 'transparent']}
        start={{ x: 1, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  )
}

export function Page({ children }: { children: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={styles.flex}>
      <Backdrop theme={theme} />
      <SafeAreaView style={styles.flex}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            contentContainerStyle={styles.center}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
          >
            {children}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  )
}

/** The app icon: a white camera on a blue rounded square. */
export function AppGlyph() {
  return (
    <LinearGradient colors={['#40a9ff', '#0a6cff']} style={styles.glyph}>
      <CameraGlyph />
    </LinearGradient>
  )
}

/** Centered glass card with the app icon and a title. */
export function Card({ title, children }: { title: string; children?: ReactNode }) {
  const theme = useTheme()
  return (
    <Page>
      <Glass theme={theme} style={styles.card}>
        <AppGlyph />
        <Text style={[type.largeTitle, styles.cardTitle, { color: theme.label }]} accessibilityRole="header">
          {title}
        </Text>
        <View style={styles.cardBody}>{children}</View>
      </Glass>
    </Page>
  )
}

export function Body({ children, hint, error }: { children: ReactNode; hint?: boolean; error?: boolean }) {
  const theme = useTheme()
  const style: TextStyle = error
    ? { ...type.subhead, color: theme.red }
    : hint
      ? { ...type.subhead, color: theme.label2 }
      : { ...type.body, color: theme.label }
  return (
    <Text style={[style, styles.text]} accessibilityRole={error ? 'alert' : undefined}>
      {children}
    </Text>
  )
}

/** After this long, explain the wait: a sleeping server (Render free plan) is starting. */
const SLOW_MS = 4_000

export function Loading() {
  const theme = useTheme()
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(timer)
  }, [])

  return (
    <Page>
      <View style={styles.loading} accessibilityLabel="Loading">
        <ActivityIndicator size="large" color={theme.label2} />
        {slow && <Body hint>Waking up the server. This can take up to a minute…</Body>}
      </View>
    </Page>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 34,
    paddingHorizontal: 24,
    paddingTop: 28,
    paddingBottom: 24,
    alignItems: 'center',
  },
  glyph: {
    width: 64,
    height: 64,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  cardTitle: { textAlign: 'center', marginBottom: 8 },
  cardBody: { alignSelf: 'stretch', gap: 14 },
  text: { textAlign: 'center' },
  loading: { alignItems: 'center', gap: 16, maxWidth: 300 },
})
