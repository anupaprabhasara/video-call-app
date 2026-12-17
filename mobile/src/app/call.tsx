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

/** Checks the session first, so people who are not in the call never get a camera prompt. */
export default function CallScreen() {
  const session = useLoad(api.session)
  if (session.status === 'loading') return <Loading />
  if (session.status === 'error' || !session.data.role) return <Redirect href="/" />
  if (!webrtcAvailable) return <NoWebRTC />
  return (
    <Suspense fallback={<Loading />}>
      <CallView />
    </Suspense>
  )
}

function NoWebRTC() {
  const theme = useTheme()
  const [busy, setBusy] = useState(false)
  // Gives up the slot (the host's, or the invite's), so the start screen does not send us back here.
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
