import { Redirect, router } from 'expo-router'
import { lazy, Suspense, useState } from 'react'
import { api } from '../api'
import { webrtcAvailable } from '../call/webrtcAvailable'
import { Button } from '../components/Button'
import { Body, Card, Loading } from '../components/Page'
import { useTheme } from '../theme'
import { useLoad } from '../useLoad'

// Loaded on demand: importing react-native-webrtc where its native module is
// missing (Expo Go) throws, and Expo Router loads every screen at startup.
const CallView = lazy(() => import('../call/CallView'))

/** Checks the session first, so people who are not in a call never get a camera prompt. */
export default function CallScreen() {
  const [attempt, setAttempt] = useState(0)
  return <CallGate key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
}

function CallGate({ onRetry }: { onRetry: () => void }) {
  const theme = useTheme()
  const session = useLoad(api.session)
  if (session.status === 'loading') return <Loading />
  if (session.status === 'error') {
    // Keep the session: the server may just be waking up or the network is down.
    return (
      <Card title="Can’t reach the server">
        <Body>Check your connection. Your place in the call is kept for a short while.</Body>
        <Button theme={theme} primary title="Try Again" onPress={onRetry} />
      </Card>
    )
  }
  const membership = session.data.membership
  if (!session.data.role || !membership) return <Redirect href="/" />
  if (!webrtcAvailable) return <NoWebRTC />
  return (
    <Suspense fallback={<Loading />}>
      <CallView media={membership.media} />
    </Suspense>
  )
}

function NoWebRTC() {
  const theme = useTheme()
  const [busy, setBusy] = useState(false)
  // Gives up the seat, so the start screen does not send us back here.
  async function leave() {
    setBusy(true)
    await api.leave().catch(() => {})
    router.replace('/')
  }
  return (
    <Card title="Calls need the installed app">
      <Body>Expo Go can’t make video calls. Install the app built with EAS, or a development build.</Body>
      <Button theme={theme} title="Leave" busy={busy} onPress={leave} />
    </Card>
  )
}
