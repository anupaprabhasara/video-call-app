// Glass capsule at the top of the call screen: "Connecting…", "Guest is joining…".
import { ActivityIndicator, StyleSheet, Text } from 'react-native'
import { darkTheme as theme } from '../theme'
import { Glass } from './Glass'

export function Banner({ text, busy }: { text: string; busy?: boolean }) {
  return (
    <Glass theme={theme} style={styles.banner}>
      {busy && <ActivityIndicator size="small" color={theme.label2} />}
      <Text style={styles.text} accessibilityRole="text" accessibilityLiveRegion="polite">
        {text}
      </Text>
    </Glass>
  )
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
    maxWidth: '92%',
  },
  text: { color: theme.label, fontSize: 15, fontWeight: '500', flexShrink: 1 },
})
