// Host only: create a single-use invite link and send it with the share sheet.
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'
import { Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native'
import { api, errorCode } from '../api'
import { inviteUrl } from '../config'
import { darkTheme as theme, type } from '../theme'
import { Button } from './Button'
import { CopyIcon, ShareIcon } from './Icons'

interface Invite {
  url: string
  expiresAt: number
}

export function InvitePanel() {
  const [invite, setInvite] = useState<Invite | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  // Re-render every few seconds so the link shows as expired on time.
  useEffect(() => {
    if (!invite) return
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [invite])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2_000)
    return () => clearTimeout(timer)
  }, [copied])

  const expired = invite !== null && now >= invite.expiresAt

  async function createInvite() {
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const { token, expiresAt } = await api.createInvite()
      setInvite({ url: inviteUrl(token), expiresAt })
      setNow(Date.now())
    } catch (e) {
      setError(
        errorCode(e) === 'capacity_full'
          ? 'Your guest is already joining.'
          : 'Could not create an invite link. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!invite) return
    await Clipboard.setStringAsync(invite.url)
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    setCopied(true)
  }

  async function share() {
    if (!invite) return
    try {
      // iOS shares a URL as a link preview; Android shares text.
      await Share.share(
        Platform.OS === 'ios'
          ? { url: invite.url }
          : { title: 'Video call invite', message: invite.url },
        { dialogTitle: 'Send invite link' },
      )
    } catch {
      await copy()
    }
  }

  const expiresAt = invite
    ? new Date(invite.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : ''

  return (
    <View style={styles.panel}>
      <Text style={[type.title, styles.title]} accessibilityRole="header">
        Invite someone
      </Text>
      {!invite || expired ? (
        <>
          <Text style={styles.hint}>
            {expired
              ? 'That link has expired. Create a new one.'
              : 'Create a link and send it to the person you want to call. It works once.'}
          </Text>
          <Button
            theme={theme}
            primary
            busy={busy}
            title={busy ? 'Creating…' : expired ? 'Create a new link' : 'Create invite link'}
            onPress={createInvite}
          />
        </>
      ) : (
        <>
          <Pressable
            onLongPress={copy}
            accessibilityLabel={`Invite link: ${invite.url}`}
            accessibilityHint="Long press to copy."
            style={styles.link}
          >
            <Text style={styles.linkText} numberOfLines={1} ellipsizeMode="middle" selectable>
              {invite.url}
            </Text>
          </Pressable>
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button
                theme={theme}
                primary
                title="Share"
                icon={<ShareIcon color="#fff" />}
                onPress={share}
              />
            </View>
            <View style={styles.action}>
              <Button
                theme={theme}
                title={copied ? 'Copied' : 'Copy'}
                icon={<CopyIcon color={theme.blue} />}
                onPress={copy}
              />
            </View>
          </View>
          <Text style={styles.hint}>
            Single use · expires at {expiresAt} ·{' '}
            <Text
              style={styles.inlineLink}
              onPress={busy ? undefined : createInvite}
              accessibilityRole="button"
            >
              new link
            </Text>
          </Text>
        </>
      )}
      {error && (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  panel: { gap: 14, alignSelf: 'stretch' },
  title: { color: theme.label, textAlign: 'center' },
  hint: { ...type.subhead, color: theme.label2, textAlign: 'center' },
  error: { ...type.subhead, color: theme.red, textAlign: 'center' },
  link: {
    backgroundColor: theme.fill,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  linkText: { color: theme.label, fontSize: 15 },
  actions: { flexDirection: 'row', gap: 10 },
  action: { flex: 1 },
  inlineLink: { color: theme.blue, fontWeight: '600' },
})
