// Liquid Glass surface: a real blur on iOS; on Android (where blurring live
// content is costly and cannot blur camera video) a translucent fill.
import { BlurView } from 'expo-blur'
import type { ReactNode } from 'react'
import { Platform, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native'
import type { Theme } from '../theme'

export function Glass({
  theme,
  style,
  children,
}: {
  theme: Theme
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}) {
  const edge = { borderColor: theme.glassEdge }
  if (Platform.OS === 'ios') {
    return (
      <BlurView
        tint={theme.dark ? 'systemChromeMaterialDark' : 'systemChromeMaterialLight'}
        intensity={90}
        style={[styles.glass, edge, style]}
      >
        {children}
      </BlurView>
    )
  }
  return <View style={[styles.glass, edge, { backgroundColor: theme.glassBg }, style]}>{children}</View>
}

const styles = StyleSheet.create({
  glass: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
})
