// A modal sheet over the call: slides up from the bottom (People) or sits in
// the middle (Invite). Tapping outside, the Android back button or swiping
// it away (iOS) closes it. Screen readers stay inside while it is open.
import type { ReactNode } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { darkTheme as theme, type } from '../theme'
import { Glass } from './Glass'

export function Sheet({
  open,
  onClose,
  title,
  anchor = 'bottom',
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  anchor?: 'bottom' | 'center'
  children: ReactNode
}) {
  const insets = useSafeAreaInsets()
  return (
    <Modal
      visible={open}
      transparent
      animationType={anchor === 'bottom' ? 'slide' : 'fade'}
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape']}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={[styles.root, anchor === 'center' ? styles.center : styles.bottom]}>
        <Pressable
          style={[StyleSheet.absoluteFill, styles.backdrop]}
          onPress={onClose}
          accessibilityLabel="Close"
          accessibilityRole="button"
        />
        <Glass
          theme={theme}
          style={[
            styles.sheet,
            anchor === 'bottom'
              ? { paddingBottom: Math.max(insets.bottom, 16) + 8, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
              : { marginHorizontal: 16 },
            { maxHeight: '86%' },
          ]}
        >
          <View accessibilityViewIsModal style={styles.content}>
            {anchor === 'bottom' && <View style={styles.grabber} />}
            <Text style={[type.title, styles.title]} accessibilityRole="header">
              {title}
            </Text>
            <ScrollView contentContainerStyle={styles.body} bounces={false}>
              {children}
            </ScrollView>
          </View>
        </Glass>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bottom: { justifyContent: 'flex-end' },
  center: { justifyContent: 'center', alignItems: 'center' },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { alignSelf: 'stretch', maxWidth: 560, width: '100%', marginHorizontal: 'auto', borderRadius: 28 },
  content: { paddingHorizontal: 20, paddingTop: 10, gap: 12 },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.3)',
    marginBottom: 4,
  },
  title: { color: theme.label, textAlign: 'center', paddingTop: 6 },
  body: { gap: 12, paddingBottom: 8 },
})
