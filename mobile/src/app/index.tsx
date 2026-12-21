// Start screen: a host starts a new private call (name, password, camera and
// mic); when every call is in use it says so. Guests can open an invite link.
import * as Clipboard from 'expo-clipboard'
import { Redirect, router } from 'expo-router'
import { type ComponentProps, type ComponentRef, lazy, Suspense, useRef, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native'
import { api } from '../api'
import { webrtcAvailable } from '../call/webrtcAvailable'
import { Button } from '../components/Button'
import { Body, Card, Loading } from '../components/Page'
import { parseInvite } from '../config'
import { type Theme, useTheme } from '../theme'
import { useLoad } from '../useLoad'

// Loaded on demand: the form's camera preview needs react-native-webrtc, which
// is missing in Expo Go (importing it there throws).
const StartForm = lazy(() => import('../screens/StartForm'))

export default function Home() {
  // Retrying re-mounts the content (new key), which fetches the session again.
  const [attempt, setAttempt] = useState(0)
  return <HomeContent key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

const numberWord = (n: number) => ['zero', 'one', 'two', 'three', 'four', 'five'][n] ?? String(n)

function HomeContent({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme()
  const session = useLoad(api.session)
  // Every call filled up between loading the screen and submitting the form.
  const [roomsFull, setRoomsFull] = useState(false)

  if (session.status === 'loading') return <Loading />
  if (session.status === 'error') {
    return (
      <Card title="Can’t reach the server">
        <Body>Check your connection and try again.</Body>
        <Button theme={theme} primary title="Try Again" onPress={onRetry} />
      </Card>
    )
  }
  if (session.data.role) return <Redirect href="/call" />
  const max = session.data.limits?.maxRooms ?? 3
  // An old server (before group calls) has no limits: treat it like a full one.
  const full = roomsFull || !session.data.newCallAvailable

  return (
    <Card title="Video Call">
      {full ? (
        <View style={styles.section}>
          <Body>All {numberWord(max)} calls are in use. Try again shortly.</Body>
          <Button theme={theme} primary title="Check Again" onPress={onRetry} />
        </View>
      ) : webrtcAvailable ? (
        <Suspense fallback={<ActivityIndicator color={theme.label2} />}>
          <StartForm theme={theme} onRoomsFull={() => setRoomsFull(true)} />
        </Suspense>
      ) : (
        <Body hint>Calls need the installed app. Expo Go can’t make video calls.</Body>
      )}
      <JoinWithLink theme={theme} />
    </Card>
  )
}

/** Guests: paste the invite link they received (or open it, which lands on /join/<token>). */
function JoinWithLink({ theme }: { theme: Theme }) {
  const [text, setText] = useState('')
  const [error, setError] = useState(false)
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null)

  function open(value = text) {
    const token = parseInvite(value)
    if (!token) return setError(true)
    setText('')
    router.push({ pathname: '/join/[token]', params: { token } })
  }

  async function paste() {
    const value = await Clipboard.getStringAsync().catch(() => '')
    setText(value)
    setError(false)
    if (parseInvite(value)) open(value)
    else inputRef.current?.focus()
  }

  return (
    <View style={[styles.section, styles.divider, { borderTopColor: theme.fill2 }]}>
      <Text style={[styles.sectionTitle, { color: theme.label2 }]}>Have an invite link?</Text>
      <Field
        theme={theme}
        ref={inputRef}
        label="Invite link"
        placeholder="https://…/join/…"
        value={text}
        onChangeText={(value) => {
          setText(value)
          setError(false)
        }}
        keyboardType="url"
        returnKeyType="go"
        onSubmitEditing={() => open()}
      />
      {error && <Body error>That doesn’t look like an invite link.</Body>}
      {text ? (
        <Button theme={theme} title="Open Invite" onPress={() => open()} />
      ) : (
        <Button theme={theme} title="Paste Invite Link" onPress={paste} />
      )}
    </View>
  )
}

function Field({
  theme,
  label,
  ...props
}: { theme: Theme; label: string } & ComponentProps<typeof TextInput>) {
  return (
    <TextInput
      accessibilityLabel={label}
      placeholder={props.placeholder ?? label}
      placeholderTextColor={theme.label3}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      selectionColor={theme.blue}
      style={[styles.input, { backgroundColor: theme.fill, color: theme.label }]}
      {...props}
    />
  )
}

const styles = StyleSheet.create({
  section: { gap: 12, alignSelf: 'stretch' },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 18, marginTop: 6 },
  sectionTitle: { fontSize: 13, fontWeight: '600', textAlign: 'center', letterSpacing: 0.2 },
  input: {
    minHeight: 50,
    borderRadius: 14,
    paddingHorizontal: 16,
    fontSize: 17,
  },
})
