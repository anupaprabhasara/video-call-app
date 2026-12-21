// iOS capsule button: tinted fill (secondary) or solid blue (primary).
import * as Haptics from 'expo-haptics'
import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import type { Theme } from '../theme'

export function Button({
  theme,
  title,
  onPress,
  primary,
  destructive,
  disabled,
  busy,
  icon,
}: {
  theme: Theme
  title: string
  onPress: () => void
  primary?: boolean
  /** Solid red: ends or replaces something. */
  destructive?: boolean
  disabled?: boolean
  busy?: boolean
  icon?: ReactNode
}) {
  const inactive = disabled || busy
  const color = primary || destructive ? '#fff' : theme.blue
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {})
        onPress()
      }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: destructive ? theme.red : primary ? theme.blue : theme.fill },
        pressed && styles.pressed,
        inactive && styles.disabled,
      ]}
    >
      <View style={styles.content}>
        {busy ? <ActivityIndicator size="small" color={color} /> : icon}
        <Text style={[styles.title, { color }]} numberOfLines={1}>
          {title}
        </Text>
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: {
    minHeight: 50,
    borderRadius: 999,
    paddingHorizontal: 22,
    justifyContent: 'center',
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  content: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 17, fontWeight: '600', letterSpacing: -0.2 },
  pressed: { opacity: 0.75, transform: [{ scale: 0.97 }] },
  disabled: { opacity: 0.45 },
})
