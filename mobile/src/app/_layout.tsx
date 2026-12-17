import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import * as SystemUI from 'expo-system-ui'
import { useEffect, useState } from 'react'
import { sessionToken } from '../session'
import { useTheme } from '../theme'

void SplashScreen.preventAutoHideAsync().catch(() => {})

export default function RootLayout() {
  const theme = useTheme()
  const [ready, setReady] = useState(false)

  // Read the saved session before any screen asks the server about it.
  useEffect(() => {
    void sessionToken.load().finally(() => {
      setReady(true)
      void SplashScreen.hideAsync().catch(() => {})
    })
  }, [])

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.bg).catch(() => {})
  }, [theme.bg])

  if (!ready) return null

  return (
    <>
      <StatusBar style="auto" />
      <Stack
        screenOptions={{
          headerShown: false,
          animation: 'fade',
          contentStyle: { backgroundColor: theme.bg },
        }}
      >
        <Stack.Screen
          name="call"
          options={{ gestureEnabled: false, contentStyle: { backgroundColor: '#000' } }}
        />
      </Stack>
    </>
  )
}
