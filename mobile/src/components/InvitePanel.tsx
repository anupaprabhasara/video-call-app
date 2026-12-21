// Host only: the call's reusable invite link. Opening, copying or sharing it
// never changes it; only "Replace Link" does (after a confirmation), and that
// never removes anyone already in the call.
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useCallback, useEffect, useState } from 'react'
import { Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native'
import { api } from '../api'
import { inviteUrl } from '../config'
import { darkTheme as theme, type } from '../theme'
import { Button } from './Button'
import { CopyIcon, ShareIcon } from './Icons'

interface Invite {
  url: string
  expiresAt: number
}

export function InvitePanel({ occupied, max }: { occupied: number; max: number }) {
  const [invite, setInvite] = useState<Invite | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Busy from the start: the current link is being fetched. */
  const [busy, setBusy] = useState(true)
  const [copied, setCopied] = useState(false)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [replaced, setReplaced] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const full = occupied >= max

  const load = useCallback(async (replace: boolean) => {
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const { token, expiresAt } = await api.invite(replace)
      setInvite({ url: inviteUrl(token), expiresAt })
      setNow(Date.now())
      setReplaced(replace)
      if (replace) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    } catch {
      setError('Could not get the invite link. Check your connection and try again.')
    } finally {
      setBusy(false)
      setConfirmReplace(false)
    }
  }, [])

  // The current link (created on first open, the same one afterwards).
  useEffect(() => {
    let cancelled = false
    api.invite(false).then(
      ({ token, expiresAt }) => {
        if (cancelled) return
        setInvite({ url: inviteUrl(token), expiresAt })
        setNow(Date.now())
        setBusy(false)
      },
      () => {
        if (cancelled) return
        setError('Could not get the invite link. Check your connection and try again.')
        setBusy(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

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
        Platform.OS === 'ios' ? { url: invite.url } : { title: 'Join my video call', message: invite.url },
        { dialogTitle: 'Send invite link' },
      )
    } catch {
      await copy()
    }
  }

  const expiresAt = invite
    ? new Date(invite.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : ''
  const left = max - occupied

  return (
    <View style={styles.panel}>
      <Text style={styles.occupancy} accessibilityLabel={`${occupied} of ${max} people. ${full ? 'Call full' : `${left} left`}`}>
        <Text style={[styles.count, full && { color: theme.red }]}>
          {occupied} of {max}
        </Text>
        {full ? ' · Call full' : ` · ${left} ${left === 1 ? 'place' : 'places'} left`}
      </Text>

      {!invite && !error && <Text style={styles.hint}>Getting the link…</Text>}

      {invite && expired && (
        <>
          <Text style={styles.hint}>This link has expired. Create a new one to invite more people.</Text>
          <Button theme={theme} primary busy={busy} title={busy ? 'Creating…' : 'Create New Link'} onPress={() => void load(false)} />
        </>
      )}

      {invite && !expired && (
        <>
          <Pressable
            onLongPress={copy}
            accessibilityLabel="Invite link"
            accessibilityHint="Long press to copy."
            style={styles.link}
          >
            <Text style={styles.linkText} numberOfLines={1} ellipsizeMode="middle" selectable>
              {invite.url}
            </Text>
          </Pressable>
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button theme={theme} primary title="Share" icon={<ShareIcon color="#fff" />} onPress={share} />
            </View>
            <View style={styles.action}>
              <Button
                theme={theme}
                title={copied ? 'Copied' : 'Copy Link'}
                icon={<CopyIcon color={theme.blue} />}
                onPress={copy}
              />
            </View>
          </View>
          <Text style={styles.hint} accessibilityLiveRegion="polite">
            {copied
              ? 'Link copied.'
              : replaced
                ? 'New link ready. The previous link no longer works.'
                : full
                  ? 'The call is full. The link works again when someone leaves.'
                  : `Anyone with this link can join while there is space. Works until ${expiresAt}.`}
          </Text>
        </>
      )}

      {invite &&
        (confirmReplace ? (
          <View style={styles.confirm} accessibilityRole="alert">
            <Text style={styles.hint}>
              Replace the link? The current link stops working. People already in the call stay.
            </Text>
            <View style={styles.actions}>
              <View style={styles.action}>
                <Button theme={theme} title="Cancel" onPress={() => setConfirmReplace(false)} />
              </View>
              <View style={styles.action}>
                <Button
                  theme={theme}
                  destructive
                  busy={busy}
                  title={busy ? 'Replacing…' : 'Replace Link'}
                  onPress={() => void load(true)}
                />
              </View>
            </View>
          </View>
        ) : (
          <Text
            style={styles.inlineLink}
            onPress={busy ? undefined : () => setConfirmReplace(true)}
            accessibilityRole="button"
          >
            Replace Link…
          </Text>
        ))}

      {error && (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
          {!invite && (
            <Text style={styles.inlineLink} onPress={() => void load(false)} accessibilityRole="button">
              {' '}
              Try again
            </Text>
          )}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  panel: { gap: 14, alignSelf: 'stretch' },
  occupancy: { ...type.subhead, color: theme.label2, textAlign: 'center' },
  count: { color: theme.label, fontWeight: '700' },
  hint: { ...type.subhead, color: theme.label2, textAlign: 'center' },
  error: { ...type.subhead, color: theme.red, textAlign: 'center' },
  link: { backgroundColor: theme.fill, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
  linkText: { color: theme.label, fontSize: 15 },
  actions: { flexDirection: 'row', gap: 10 },
  action: { flex: 1 },
  confirm: { gap: 12 },
  inlineLink: { ...type.subhead, color: theme.blue, fontWeight: '600', textAlign: 'center' },
})
