// Pre-call camera/mic preview for the start and join screens. Nothing is ever
// published from here: the tracks are only shown to you, then handed to the
// call after admission (or stopped).
//
// Three things are kept apart:
//   - choice: what you want to join with (saved for next time); never changed
//     behind your back, also not when a device fails
//   - tracks: what is actually open right now
//   - problems: devices that could not be opened (one entry per device)
// You join with what is chosen and not failing (`joinMedia`).
//
// Permission is only asked from a button press. A request that resolves after
// you closed the setup, stopped the preview or switched that device off is
// stale: its tracks are stopped at once, so a camera never runs unseen.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MediaState } from '../protocol.ts'
import { savedFacing, savedMediaChoice } from '../session.ts'
import {
  type Facing,
  type LocalTracks,
  type MediaProblem,
  openCamera,
  openDevices,
  openMicrophone,
  pendingMedia,
  stopTracks,
} from './media.ts'

export interface Preview {
  /** What you want to join with. */
  choice: MediaState
  /** What you will join with: chosen and not failing. */
  joinMedia: MediaState
  /** Camera preview, when the camera is open. */
  stream: MediaStream | null
  /** The open microphone, for a level meter (never played back). */
  audioTrack: MediaStreamTrack | null
  /** A device is open (permission granted). */
  active: boolean
  problems: MediaProblem[]
  /** A permission request or device open is in flight. */
  pending: boolean
  facing: Facing
  /** Two or more cameras, known once a camera is open. */
  canFlip: boolean
  switching: boolean
  /** Ask for the chosen devices now (a button press). False if something failed. */
  start(): Promise<boolean>
  /** Stop the preview (devices released); choices stay. */
  stop(): void
  toggle(kind: 'audio' | 'video'): Promise<void>
  /** Front ↔ back camera (the next camera on computers), only while the camera is open. */
  flip(): Promise<void>
  /**
   * Before joining: open whatever is chosen but not open yet. False only when
   * something newly failed (shown in `problems`); pressing again then joins
   * without it.
   */
  ensure(): Promise<boolean>
  /** Give the tracks to the call screen (after admission). */
  handOff(): void
  /** Stop everything (cancel, failed admission). */
  release(): void
}

const EMPTY: LocalTracks = { audio: null, video: null, facing: 'user' }
const empty = (): LocalTracks => ({ ...EMPTY, facing: savedFacing.get() })

async function alreadyAllowed(name: 'camera' | 'microphone'): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: name as PermissionName })
    return status?.state === 'granted'
  } catch {
    return false // Firefox has no 'camera' permission name; Safari may throw
  }
}

const deviceOf = (kind: 'audio' | 'video') => (kind === 'audio' ? 'microphone' : 'camera')

function facingOf(track: MediaStreamTrack, requested: Facing): Facing {
  const reported = track.getSettings().facingMode
  return reported === 'user' || reported === 'environment' ? reported : requested
}

export function usePreview(): Preview {
  const [choice, setChoice] = useState<MediaState>(savedMediaChoice.get)
  const [tracks, setTracksState] = useState<LocalTracks>(empty)
  const [problems, setProblemsState] = useState<MediaProblem[]>([])
  const [pending, setPending] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [canFlip, setCanFlip] = useState(false)
  const latest = useRef(tracks)
  const choiceRef = useRef(choice)
  const problemsRef = useRef(problems)
  const handedOff = useRef(false)
  /** Bumped by stop/release/unmount: an older request finds it changed and backs out. */
  const request = useRef(0)
  /** The request being answered: a second press waits for it instead of asking again. */
  const inFlight = useRef<Promise<MediaProblem[] | null> | null>(null)

  const setTracks = useCallback((next: LocalTracks) => {
    latest.current = next
    setTracksState(next)
  }, [])
  const setProblems = useCallback((next: MediaProblem[]) => {
    problemsRef.current = next
    setProblemsState(next)
  }, [])

  const remember = useCallback((next: MediaState) => {
    choiceRef.current = next
    setChoice(next)
    savedMediaChoice.set(next)
  }, [])

  const detectCameras = useCallback(async () => {
    const devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? []
    setCanFlip(devices.filter((d) => d.kind === 'videoinput').length > 1)
  }, [])

  /** Opens the chosen devices that are not open yet. Returns the devices that failed (null: abandoned). */
  const openNow = useCallback(
    async (want: MediaState): Promise<MediaProblem[] | null> => {
      const id = ++request.current
      setPending(true)
      try {
        const current = latest.current
        const missing = { audio: want.audio && !current.audio, video: want.video && !current.video }
        const { tracks: opened, problems: failed } = await openDevices(missing)
        // Stale: the preview was stopped or closed meanwhile, or the device switched off.
        const wanted = choiceRef.current
        if (id !== request.current) {
          stopTracks(opened)
          return null
        }
        if (!wanted.audio) opened.audio?.stop()
        if (!wanted.video) opened.video?.stop()
        const now = latest.current
        const video = now.video ?? (wanted.video ? opened.video : null)
        setTracks({
          audio: now.audio ?? (wanted.audio ? opened.audio : null),
          video,
          facing: video && video !== now.video ? facingOf(video, opened.facing) : now.facing,
        })
        const tried = new Set<string>([missing.audio && 'microphone', missing.video && 'camera'].filter(Boolean) as string[])
        setProblems([...problemsRef.current.filter((p) => !tried.has(p.device)), ...failed])
        if (opened.video) void detectCameras()
        return failed
      } finally {
        if (id === request.current) setPending(false)
      }
    },
    [detectCameras, setProblems, setTracks],
  )

  /** One request at a time: wait for the one in flight, then open whatever is still missing. */
  const open = useCallback(
    async (want: MediaState): Promise<MediaProblem[] | null> => {
      while (inFlight.current) await inFlight.current
      const run = openNow(want)
      inFlight.current = run
      try {
        return await run
      } finally {
        if (inFlight.current === run) inFlight.current = null
      }
    },
    [openNow],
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

  // Leaving the screen without joining releases the devices, including a request still in flight.
  useEffect(
    () => () => {
      request.current++
      if (!handedOff.current) stopTracks(latest.current)
    },
    [],
  )

  const stop = useCallback(() => {
    request.current++
    stopTracks(latest.current)
    setTracks({ ...EMPTY, facing: latest.current.facing })
    setPending(false)
    setSwitching(false)
  }, [setTracks])

  const toggle = useCallback(
    async (kind: 'audio' | 'video') => {
      const on = !choiceRef.current[kind]
      remember({ ...choiceRef.current, [kind]: on })
      // A new choice clears that device's old problem; it is tried again when needed.
      setProblems(problemsRef.current.filter((p) => p.device !== deviceOf(kind)))
      if (!on) {
        latest.current[kind]?.stop()
        setTracks({ ...latest.current, [kind]: null })
        return
      }
      // Turning a device on while the preview runs: open it now, from this tap.
      if (latest.current.audio || latest.current.video) {
        const id = request.current
        try {
          const track = kind === 'audio' ? await openMicrophone() : await openCamera({ facingMode: latest.current.facing })
          if (id !== request.current || !choiceRef.current[kind] || latest.current[kind]) {
            track.stop() // stopped, switched off again, or already opened meanwhile
            return
          }
          setTracks({ ...latest.current, [kind]: track })
          if (kind === 'video') void detectCameras()
        } catch (error) {
          if (id !== request.current) return
          setProblems([...problemsRef.current.filter((p) => p.device !== deviceOf(kind)), (error as { problem: MediaProblem }).problem])
        }
      }
    },
    [detectCameras, remember, setProblems, setTracks],
  )

  const flip = useCallback(async () => {
    const current = latest.current.video
    if (!current || switching) return
    setSwitching(true)
    const id = request.current
    const previous = latest.current.facing
    const facing: Facing = previous === 'user' ? 'environment' : 'user'
    const { deviceId } = current.getSettings()
    current.stop() // phones open one camera at a time
    let track: MediaStreamTrack | null = null
    let opened = facing
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput')
      const ids = devices.map((d) => d.deviceId)
      const nextId = ids.length > 1 ? ids[(ids.indexOf(deviceId ?? '') + 1) % ids.length] : undefined
      for (const [constraints, guess] of [
        [{ facingMode: { exact: facing } }, facing],
        [nextId && nextId !== deviceId ? { deviceId: { exact: nextId } } : null, facing],
        [deviceId ? { deviceId: { exact: deviceId } } : { facingMode: previous }, previous],
      ] as const) {
        if (!constraints || track) continue
        track = await openCamera(constraints).catch(() => null)
        opened = guess
      }
      if (id !== request.current || !choiceRef.current.video) {
        track?.stop()
        return
      }
      if (!track) {
        setTracks({ ...latest.current, video: null })
        setProblems([...problemsRef.current.filter((p) => p.device !== 'camera'), { device: 'camera', kind: 'failed' }])
        return
      }
      const side = facingOf(track, opened)
      savedFacing.set(side)
      setTracks({ ...latest.current, video: track, facing: side })
    } finally {
      setSwitching(false)
    }
  }, [setProblems, setTracks, switching])

  const ensure = useCallback(async () => {
    const want = choiceRef.current
    const before = new Set(problemsRef.current.map((p) => p.device))
    const failed = await open(want)
    if (failed === null) return false // another request is still waiting for an answer
    // Already explained before this press: join without that device now.
    return failed.every((p) => before.has(p.device))
  }, [open])

  // One MediaStream per camera track, so the preview element is not reset on every render.
  const streamRef = useRef<{ track: MediaStreamTrack | null; stream: MediaStream | null }>({ track: null, stream: null })
  if (streamRef.current.track !== tracks.video) {
    streamRef.current = { track: tracks.video, stream: tracks.video ? new MediaStream([tracks.video]) : null }
  }

  const failing = new Set(problems.map((p) => p.device))
  return {
    choice,
    joinMedia: {
      audio: choice.audio && (tracks.audio !== null || !failing.has('microphone')),
      video: choice.video && (tracks.video !== null || !failing.has('camera')),
    },
    stream: streamRef.current.stream,
    audioTrack: tracks.audio,
    active: tracks.audio !== null || tracks.video !== null,
    problems,
    pending,
    facing: tracks.facing,
    canFlip,
    switching,
    start: async () => {
      const failed = await open(choiceRef.current)
      return failed !== null && failed.length === 0
    },
    stop,
    toggle,
    flip,
    ensure,
    handOff() {
      handedOff.current = true
      // Only what you join with: a failed or switched-off device is not handed over.
      const t = latest.current
      pendingMedia.put({
        audio: choiceRef.current.audio ? t.audio : null,
        video: choiceRef.current.video ? t.video : null,
        facing: t.facing,
      })
    },
    release() {
      request.current++
      stopTracks(latest.current)
      setTracks(empty())
      setPending(false)
    },
  }
}
