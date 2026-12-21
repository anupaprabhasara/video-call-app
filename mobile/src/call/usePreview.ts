// Pre-call camera/mic preview for the start and join screens. Nothing is ever
// published from here: the tracks are only shown to you, then handed to the
// call after admission (or stopped). The system permission prompts appear only
// after a button press, never on their own.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MediaStream } from 'react-native-webrtc'
import type { MediaState } from '../protocol'
import { savedMediaChoice } from '../session'
import {
  alreadyAllowed,
  disposeTrack,
  type LocalTracks,
  type MediaProblem,
  openCamera,
  openDevices,
  openMicrophone,
  pendingMedia,
  stopTracks,
} from './media'

export interface Preview {
  /** What will be used when joining. */
  choice: MediaState
  /** Camera preview, when open. */
  stream: MediaStream | null
  /** A device is open (permission granted). */
  active: boolean
  problems: MediaProblem[]
  busy: boolean
  /** Ask for the chosen devices now (a button press). */
  start(): Promise<void>
  toggle(kind: 'audio' | 'video'): Promise<void>
  /** Open whatever is chosen but not open yet. False if something failed (shown in `problems`). */
  ensure(): Promise<boolean>
  /** Give the tracks to the call screen (after admission). */
  handOff(): void
  /** Stop everything (cancel, failed admission). */
  release(): void
}

const EMPTY: LocalTracks = { audio: null, video: null, facing: 'user' }

export function usePreview(): Preview {
  const [choice, setChoice] = useState<MediaState>(savedMediaChoice.get)
  const [tracks, setTracks] = useState<LocalTracks>(EMPTY)
  const [problems, setProblems] = useState<MediaProblem[]>([])
  const [busy, setBusy] = useState(false)
  const latest = useRef(tracks)
  const handedOff = useRef(false)
  const unmounted = useRef(false)

  const update = useCallback((next: LocalTracks) => {
    latest.current = next
    if (unmounted.current) {
      // Opened after the screen closed: nobody will use them.
      if (!handedOff.current) stopTracks(next)
      return
    }
    setTracks(next)
  }, [])

  const remember = useCallback((next: MediaState) => {
    setChoice(next)
    savedMediaChoice.set(next)
  }, [])

  const open = useCallback(
    async (want: MediaState): Promise<boolean> => {
      setBusy(true)
      const current = latest.current
      const missing = { audio: want.audio && !current.audio, video: want.video && !current.video }
      const { tracks: opened, problems: failed } = await openDevices(missing)
      update({
        audio: current.audio ?? opened.audio,
        video: current.video ?? opened.video,
        facing: current.facing,
      })
      if (!unmounted.current) {
        setProblems(failed)
        setBusy(false)
      }
      return failed.length === 0
    },
    [update],
  )

  // If access was granted before, show the preview straight away (no prompt).
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const want = savedMediaChoice.get()
      const [camera, microphone] = await Promise.all([alreadyAllowed('camera'), alreadyAllowed('microphone')])
      if (cancelled) return
      const allowed = { audio: want.audio && microphone, video: want.video && camera }
      if (allowed.audio || allowed.video) await open(allowed)
    })()
    return () => {
      cancelled = true
    }
  }, [open])

  // Leaving the screen without joining releases the devices.
  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
      if (!handedOff.current) stopTracks(latest.current)
    }
  }, [])

  const toggle = useCallback(
    async (kind: 'audio' | 'video') => {
      const on = !choice[kind]
      remember({ ...choice, [kind]: on })
      setProblems((list) => list.filter((p) => p.device !== (kind === 'audio' ? 'microphone' : 'camera')))
      if (!on) {
        disposeTrack(latest.current[kind])
        update({ ...latest.current, [kind]: null })
        return
      }
      // Turning a device on while the preview runs: open it now, from this tap.
      if (latest.current.audio || latest.current.video) {
        setBusy(true)
        try {
          const track = kind === 'audio' ? await openMicrophone() : await openCamera()
          update({ ...latest.current, [kind]: track })
        } catch (error) {
          if (!unmounted.current) setProblems([(error as { problem: MediaProblem }).problem])
        } finally {
          if (!unmounted.current) setBusy(false)
        }
      }
    },
    [choice, remember, update],
  )

  const ensure = useCallback(async () => {
    const ok = await open(choice)
    if (ok) return true
    // Switch off what failed, so pressing the button again joins without it.
    const opened = latest.current
    remember({ audio: choice.audio && opened.audio !== null, video: choice.video && opened.video !== null })
    return false
  }, [choice, open, remember])

  // One MediaStream per camera track (RTCView keys on its URL), freed when replaced.
  const stream = useMemo(() => (tracks.video ? new MediaStream([tracks.video]) : null), [tracks.video])
  useEffect(
    () => () => {
      try {
        stream?.release(false)
      } catch {
        // Already released.
      }
    },
    [stream],
  )

  return {
    choice,
    stream,
    active: tracks.audio !== null || tracks.video !== null,
    problems,
    busy,
    start: () => open(choice).then(() => {}),
    toggle,
    ensure,
    handOff() {
      handedOff.current = true
      pendingMedia.put(latest.current)
    },
    release() {
      stopTracks(latest.current)
      update(EMPTY)
    },
  }
}
