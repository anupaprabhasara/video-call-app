// The host's start form: name, password, camera and mic, "Start Call".
// Loaded only where react-native-webrtc is available (see app/index.tsx).
import { router } from 'expo-router'
import { type ComponentRef, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { api, errorCode, newRequestId } from '../api'
import { usePreview } from '../call/usePreview'
import { Button } from '../components/Button'
import { ChevronIcon } from '../components/Icons'
import { MediaPreview } from '../components/MediaPreview'
import { NameField } from '../components/NameField'
import { Body } from '../components/Page'
import { nameProblem, normalizeDisplayName } from '../names'
import { savedName, sessionToken } from '../session'
import { type Theme } from '../theme'

export default function StartForm({ theme, onRoomsFull }: { theme: Theme; onRoomsFull: () => void }) {
  const preview = usePreview()
  const [name, setName] = useState(savedName.get)
  const [password, setPassword] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showDevices, setShowDevices] = useState(false)
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null)
  /** One ID per attempt: a retry of the same attempt never starts a second call. */
  const attempt = useRef<{ id: string; cancelled: boolean } | null>(null)

  async function submit() {
    if (busy) return
    if (!password) return setError('Enter the host password.')
    const problem = nameProblem(name)
    setNameError(problem)
    if (problem) return
    setError(null)
    setBusy(true)
    const current = { id: newRequestId(), cancelled: false }
    attempt.current = current

    // Devices first (only what is switched on): nothing is reserved while the system asks.
    if (!(await preview.ensure())) {
      setShowDevices(true)
      setBusy(false)
      return
    }
    if (current.cancelled) return
    const displayName = normalizeDisplayName(name)!
    try {
      const auth = await api.login({ password, displayName, requestId: current.id, media: preview.choice })
      if (current.cancelled) {
        // Cancelled while the server was answering: give the call back at once.
        void api.release(auth.token)
        return
      }
      sessionToken.set(auth.token)
      savedName.set(displayName)
      preview.handOff()
      router.replace('/call')
    } catch (e) {
      if (current.cancelled) return
      const code = errorCode(e)
      setBusy(false)
      if (code === 'rooms_full') return onRoomsFull()
      if (code === 'invalid_name') return setNameError('Use letters, numbers or emoji.')
      setError(
        code === 'invalid_password'
          ? 'Wrong password.'
          : code === 'too_many_attempts'
            ? 'Too many attempts. Please wait a few minutes.'
            : code === 'network_error'
              ? 'Can’t reach the server. Check your connection and try again.'
              : code === 'upgrade_required'
                ? 'This version of the app is out of date. Update it to continue.'
                : 'Something went wrong. Please try again.',
      )
    }
  }

  function cancel() {
    if (attempt.current) attempt.current.cancelled = true
    setBusy(false)
  }

  return (
    <View style={styles.form}>
      <Body>Start a private call, then share one link with up to five people.</Body>
      <NameField
        theme={theme}
        value={name}
        onChange={(v) => {
          setName(v)
          setNameError(null)
        }}
        error={nameError}
        onSubmit={() => passwordRef.current?.focus()}
      />
      <View style={styles.field}>
        <Text style={[styles.label, { color: theme.label2 }]}>Host password</Text>
        <TextInput
          ref={passwordRef}
          accessibilityLabel="Host password"
          value={password}
          onChangeText={(text) => {
            setPassword(text)
            setError(null)
          }}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
          selectionColor={theme.blue}
          style={[styles.input, { backgroundColor: theme.fill, color: theme.label }]}
        />
      </View>
      {error && <Body error>{error}</Body>}

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: showDevices }}
        onPress={() => setShowDevices((v) => !v)}
        style={[styles.disclosure, { backgroundColor: theme.fill }]}
      >
        <Text style={[styles.disclosureText, { color: theme.label }]}>
          Camera and mic{'  '}
          <Text style={{ color: theme.label2, fontWeight: '400' }}>
            {preview.choice.audio ? 'Mic on' : 'Muted'} · {preview.choice.video ? 'Camera on' : 'Camera off'}
          </Text>
        </Text>
        <ChevronIcon open={showDevices} color={theme.label2} />
      </Pressable>
      {showDevices && <MediaPreview theme={theme} preview={preview} />}

      <Button
        theme={theme}
        primary
        title={busy ? (preview.busy ? 'Waiting for permission…' : 'Starting call…') : 'Start Call'}
        busy={busy}
        onPress={() => void submit()}
      />
      {busy && <Button theme={theme} title="Cancel" onPress={cancel} />}
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: 12, alignSelf: 'stretch' },
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: '600', letterSpacing: 0.2, marginLeft: 4 },
  input: { minHeight: 50, borderRadius: 14, paddingHorizontal: 16, fontSize: 17 },
  disclosure: {
    minHeight: 48,
    borderRadius: 14,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  disclosureText: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
})
