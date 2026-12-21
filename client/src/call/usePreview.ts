// Pre-call camera/mic preview for the start and join screens. Nothing is ever
// published from here: the tracks are only shown to you, then handed to the
// call after admission (or stopped).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MediaState } from '../protocol.ts'
import { savedMediaChoice } from '../session.ts'
import {
  type LocalTracks,
  type MediaProblem,
  openCamera,
  openDevices,
  openMicrophone,
  pendingMedia,
  stopTracks,
} from './media.ts'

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

async function alreadyAllowed(name: 'camera' | 'microphone'): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: name as PermissionName })
    return status?.state === 'granted'
  } catch {
    return false // Firefox has no 'camera' permission name; Safari may throw
  }
}

export function usePreview(): Preview {
  const [choice, setChoice] = useState<MediaState>(savedMediaChoice.get)
  const [tracks, setTracks] = useState<LocalTracks>({ audio: null, video: null, facing: 'user' })
  const [problems, setProblems] = useState<MediaProblem[]>([])
  const [busy, setBusy] = useState(false)
  const latest = useRef(tracks)
  const handedOff = useRef(false)
  latest.current = tracks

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
      const next = {
        audio: current.audio ?? opened.audio,
        video: current.video ?? opened.video,
        facing: current.facing,
      }
      latest.current = next
      setTracks(next)
      setProblems(failed)
      setBusy(false)
      return failed.length === 0
    },
    [],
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
  useEffect(
    () => () => {
      if (!handedOff.current) stopTracks(latest.current)
    },
    [],
  )

  const toggle = useCallback(
    async (kind: 'audio' | 'video') => {
      const on = !choice[kind]
      const next = { ...choice, [kind]: on }
      remember(next)
      setProblems((list) => list.filter((p) => p.device !== (kind === 'audio' ? 'microphone' : 'camera')))
      if (!on) {
        latest.current[kind]?.stop()
        const updated = { ...latest.current, [kind]: null }
        latest.current = updated
        setTracks(updated)
        return
      }
      // Turning a device on while the preview runs: open it now, from this tap.
      if (latest.current.audio || latest.current.video) {
        setBusy(true)
        try {
          const track = kind === 'audio' ? await openMicrophone() : await openCamera()
          const updated = { ...latest.current, [kind]: track }
          latest.current = updated
          setTracks(updated)
        } catch (error) {
          setProblems([(error as { problem: MediaProblem }).problem])
        } finally {
          setBusy(false)
        }
      }
    },
    [choice, remember],
  )

  const ensure = useCallback(async () => {
    const ok = await open(choice)
    if (ok) return true
    // Switch off what failed, so pressing the button again joins without it.
    const failed = latest.current
    remember({ audio: choice.audio && failed.audio !== null, video: choice.video && failed.video !== null })
    return false
  }, [choice, open, remember])

  // One MediaStream per camera track, so the preview element is not reset on every render.
  const streamRef = useRef<{ track: MediaStreamTrack | null; stream: MediaStream | null }>({ track: null, stream: null })
  if (streamRef.current.track !== tracks.video) {
    streamRef.current = { track: tracks.video, stream: tracks.video ? new MediaStream([tracks.video]) : null }
  }

  return {
    choice,
    stream: streamRef.current.stream,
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
      const empty = { audio: null, video: null, facing: 'user' as const }
      latest.current = empty
      setTracks(empty)
    },
  }
}
