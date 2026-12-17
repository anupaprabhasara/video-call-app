// Start screen: host login when the call is free, "capacity full" otherwise,
// and a field to open an invite link for guests.
import * as Clipboard from 'expo-clipboard'
import { Redirect, router } from 'expo-router'
import { type ComponentProps, type ComponentRef, useRef, useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import { api, errorCode } from '../api'
import { Button } from '../components/Button'
import { Body, Card, Loading } from '../components/Page'
import { parseInvite } from '../config'
import { type Theme, useTheme } from '../theme'
import { useLoad } from '../useLoad'

export default function Home() {
  // Retrying re-mounts the content (new key), which fetches the session again.
  const [attempt, setAttempt] = useState(0)
  return <HomeContent key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function HomeContent({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme()
  const session = useLoad(api.session)
  // Someone else logged in between loading the screen and submitting the form.
  const [lostRace, setLostRace] = useState(false)

  if (session.status === 'loading') return <Loading />
  if (session.status === 'error') {
    return (
      <Card title="Can’t reach the server">
        <Body>Check your connection and try again.</Body>
        <Button theme={theme} primary title="Try again" onPress={onRetry} />
      </Card>
    )
  }
  if (session.data.role) return <Redirect href="/call" />
  if (!session.data.hostSlotFree || lostRace) {
    return (
      <Card title="Capacity full">
        <Body>Someone is already using this call, and only one call can run at a time.</Body>
        <JoinWithLink theme={theme} />
        <Button theme={theme} title="Check again" onPress={onRetry} />
      </Card>
    )
  }
  return (
    <Card title="Video Call">
      <LoginForm theme={theme} onCapacityFull={() => setLostRace(true)} />
      <JoinWithLink theme={theme} />
    </Card>
  )
}

function LoginForm({ theme, onCapacityFull }: { theme: Theme; onCapacityFull: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (!password || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.login(password)
      router.replace('/call')
    } catch (e) {
      const code = errorCode(e)
      setBusy(false)
      if (code === 'capacity_full') return onCapacityFull()
      setError(
        code === 'invalid_password'
          ? 'Wrong password.'
          : code === 'too_many_attempts'
            ? 'Too many attempts. Please wait a few minutes.'
            : code === 'network_error'
              ? 'Can’t reach the server. Check your connection.'
              : 'Something went wrong. Please try again.',
      )
    }
  }

  return (
    <View style={styles.section}>
      <Body>Log in to start a call, then invite one person with a link.</Body>
      <Field
        theme={theme}
        label="Password"
        value={password}
        onChangeText={(text) => {
          setPassword(text)
          setError(null)
        }}
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      {error && <Body error>{error}</Body>}
      <Button
        theme={theme}
        primary
        title={busy ? 'Logging in…' : 'Log in'}
        busy={busy}
        disabled={!password}
        onPress={submit}
      />
    </View>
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
      <Text style={[styles.sectionTitle, { color: theme.label2 }]}>Got an invite link?</Text>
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
        <Button theme={theme} title="Open invite" onPress={() => open()} />
      ) : (
        <Button theme={theme} title="Paste invite link" onPress={paste} />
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
