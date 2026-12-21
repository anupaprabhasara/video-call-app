// A guest's join form: name, camera preview, mic and camera choices, "Join Call".
// Loaded only where react-native-webrtc is available (see app/join/[token].tsx).
import { router } from 'expo-router'
import { useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { api, type ErrorCode, errorCode, newRequestId } from '../api'
import { usePreview } from '../call/usePreview'
import { Button } from '../components/Button'
import { MediaPreview } from '../components/MediaPreview'
import { NameField } from '../components/NameField'
import { Body } from '../components/Page'
import { nameProblem, normalizeDisplayName } from '../names'
import { savedName, sessionToken } from '../session'
import { type Theme } from '../theme'

export default function JoinForm({
  theme,
  token,
  onFailure,
}: {
  theme: Theme
  token: string
  /** A failure that replaces the form (call full, link invalid, ...). */
  onFailure: (code: ErrorCode) => boolean
}) {
  const preview = usePreview()
  const [name, setName] = useState(savedName.get)
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const attempt = useRef<{ id: string; cancelled: boolean } | null>(null)

  async function submit() {
    if (busy) return
    const problem = nameProblem(name)
    setNameError(problem)
    if (problem) return
    setError(null)
    setBusy(true)
    const current = { id: newRequestId(), cancelled: false }
    attempt.current = current

    if (!(await preview.ensure())) {
      setBusy(false)
      return
    }
    if (current.cancelled) return
    const displayName = normalizeDisplayName(name)!
    try {
      const auth = await api.join({ token, displayName, requestId: current.id, media: preview.choice })
      if (current.cancelled) {
        void api.release(auth.token)
        return
      }
      sessionToken.set(auth.token)
      savedName.set(displayName)
      preview.handOff()
      router.replace('/call')
    } catch (e) {
      if (current.cancelled) return
      setBusy(false)
      const code = errorCode(e)
      if (code === 'invalid_name') return setNameError('Use letters, numbers or emoji.')
      if (onFailure(code)) {
        preview.release()
        return
      }
      setError(
        code === 'too_many_attempts'
          ? 'Too many attempts. Please wait a few minutes.'
          : 'Can’t reach the server. Check your connection and try again.',
      )
    }
  }

  return (
    <View style={styles.form}>
      <NameField
        theme={theme}
        value={name}
        onChange={(v) => {
          setName(v)
          setNameError(null)
        }}
        error={nameError}
        autoFocus={!name}
      />
      <MediaPreview theme={theme} preview={preview} />
      {error && <Body error>{error}</Body>}
      <Button theme={theme} primary title={busy ? (preview.busy ? 'Waiting for permission…' : 'Joining…') : 'Join Call'} busy={busy} onPress={() => void submit()} />
      {busy && (
        <Button
          theme={theme}
          title="Cancel"
          onPress={() => {
            if (attempt.current) attempt.current.cancelled = true
            setBusy(false)
          }}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: 12, alignSelf: 'stretch' },
})
