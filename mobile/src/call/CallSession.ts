// One group call from this phone's point of view: camera/mic, the signaling
// WebSocket, and one RTCPeerConnection per other person (a mesh). A port of the
// web app's client/src/call/CallSession.ts onto react-native-webrtc; the
// protocol, negotiation roles and generations are the same, so phones and
// browsers can share a call.
//
// Flow:
//   1. Local tracks come from the start/join screen (pendingMedia) or are
//      opened now (the app was reopened), honoring the saved mic/camera choice.
//   2. Open /ws and authenticate; `welcome` brings the whole call: roster,
//      generations, limits, ICE servers. Nothing is sent before admission.
//   3. For every other connected person there is exactly one peer connection,
//      tied to both sides' generations. In each pair the person with the
//      smaller ID makes the offer; the other answers ("polite" on collisions).
//   4. Offers, answers and ICE candidates go through the server to exactly one
//      person; media then flows directly between the two devices.
//   5. A new arrival or one failing peer never restarts the other pairs.
//
// Tracks are attached through transceivers that always send and receive, so a
// person with no camera or microphone still receives everyone, and turning the
// camera on or off, or joining without a camera, never renegotiates:
// replaceTrack swaps what every sender sends. Switching between the front and
// back camera changes the source of the same track (applyConstraints).
//
// Each pair is watched on its own: a link that does not connect in time is
// retried (ICE restart) a bounded number of times, then shown as "Can't
// connect" with a per-person retry. Other pairs are never touched. Remote audio plays by itself (no element per person),
// once per remote track, through the call audio session (InCallManager).
//
// React reads the state through subscribe/getState (useSyncExternalStore).
import InCallManager from 'react-native-incall-manager'
import {
  mediaDevices,
  MediaStream,
  type MediaStreamTrack,
  RTCPeerConnection,
  type RTCRtpTransceiver,
} from 'react-native-webrtc'
import { api, signalingUrl } from '../api'
import {
  type ClientMessage,
  CloseCode,
  type IceServer,
  type Limits,
  type MediaState,
  type Participant,
  type ParticipantState,
  PROTOCOL_VERSION,
  type Role,
  type RoomEndReason,
  type ServerMessage,
  type SignalData,
} from '../protocol'
import { savedFacing, sessionToken } from '../session'
import {
  disposeTrack,
  type Facing,
  type LocalTracks,
  MediaError,
  type MediaProblem,
  openCamera,
  openDevices,
  openMicrophone,
  pendingMedia,
} from './media'

export type { Facing, MediaProblem }

/** Our own signaling connection. Media keeps flowing peer-to-peer while it reconnects. */
export type Phase = 'starting' | 'connecting' | 'live' | 'reconnecting'

export type EndReason =
  | 'left'
  | 'host-ended'
  | 'host-timeout'
  | 'replaced'
  /** The seat was released: gone too long, or the server restarted. */
  | 'removed'
  | 'unsupported'

/**
 * Media link to one other person, from our side: `connecting` until the first
 * connection, `reconnecting` after it dropped, `failed` once automatic retries
 * are used up (the person is offered "Retry connection").
 */
export type LinkState = 'connecting' | 'connected' | 'reconnecting' | 'failed'

export interface Person {
  id: string
  name: string
  label: string
  role: Role
  /** Seat state on the server: joining (not here yet), connected, reconnecting. */
  state: ParticipantState
  media: MediaState
  order: number
  self: boolean
  /** Others only. */
  link: LinkState | null
  /** Video to show (others only; ours is `localStream`). */
  videoStream: MediaStream | null
  /** The camera is on but no frames arrive (weak network, or their video was paused). */
  videoStalled: boolean
}

export interface Announcement {
  id: number
  text: string
}

export interface CallState {
  phase: Phase
  role: Role | null
  selfId: string | null
  hostId: string | null
  limits: Limits | null
  /** Everyone holding a seat, sorted by join order, us included. */
  people: Person[]
  /** Our camera preview (video only). */
  localStream: MediaStream | null
  /** What we send. */
  local: MediaState
  facing: Facing
  /** More than one camera: offer Switch camera. */
  canFlip: boolean
  /** A camera switch is in progress. */
  switchingCamera: boolean
  /** Devices that could not be opened (at most one per device); the call goes on without them. */
  mediaProblems: MediaProblem[]
  /** Our uplink is struggling: video is reduced (1) or paused for some people (2). */
  degraded: 0 | 1 | 2
  /** IDs of people speaking right now (smoothed). */
  speaking: ReadonlySet<string>
  /** Joins and departures, for a brief non-blocking notice. */
  announcement: Announcement | null
  ended: EndReason | null
}

const initialCallState: CallState = {
  phase: 'starting',
  role: null,
  selfId: null,
  hostId: null,
  limits: null,
  people: [],
  localStream: null,
  local: { audio: true, video: true },
  facing: 'user',
  canFlip: false,
  switchingCamera: false,
  mediaProblems: [],
  degraded: 0,
  speaking: new Set(),
  announcement: null,
  ended: null,
}

const MAX_RECONNECT_DELAY_MS = 5_000
/** Audio levels come from stats on phones (no Web Audio): a little slower than the web. */
const LEVEL_INTERVAL_MS = 400
const STATS_INTERVAL_MS = 2_000
/** An unhealthy link is restarted after this long (ICE restart from the offering side). */
const RESTART_AFTER_MS = 4_000
/** A new link that has not connected after this long is retried. */
const CONNECT_TIMEOUT_MS = 10_000
/** Automatic retries per link before it is shown as "Can't connect". */
const MAX_AUTO_RESTARTS = 2
/** Camera resolution asked for when switching sides (as in openCamera). */
const SWITCH_CONSTRAINTS = { width: { ideal: 1280 }, height: { ideal: 720 } }

/** Video quality per call size, before adapting to the network. */
function baseQuality(people: number) {
  if (people <= 2) return { maxBitrate: 1_500_000, height: 720, fps: 30 }
  if (people <= 4) return { maxBitrate: 700_000, height: 540, fps: 24 }
  return { maxBitrate: 400_000, height: 360, fps: 15 }
}

/** Adaptation steps: bitrate, resolution and frame rate factors. The last step pauses video. */
const TIERS = [
  { bitrate: 1, scale: 1, fps: 1 },
  { bitrate: 0.6, scale: 1, fps: 1 },
  { bitrate: 0.35, scale: 0.75, fps: 0.8 },
  { bitrate: 0.2, scale: 0.5, fps: 0.66 },
  null,
] as const
const PAUSED = TIERS.length - 1
/** Bandwidth estimates ramp up after connecting: judge nothing before this. */
const WARM_UP_MS = 10_000
/** Video pauses only below this estimate (bits/s) or above this loss. */
const PAUSE_BELOW_BPS = 80_000
const PAUSE_ABOVE_LOSS = 0.25
/** Paused video is retried at the lowest step after this, doubling each time. */
const PAUSE_PROBE_MS = 15_000

type CandidateInit = Record<string, unknown>
type StatsReport = Map<string, Record<string, unknown> & { type?: string; kind?: string }>

interface Peer {
  id: string
  generation: number
  pc: RTCPeerConnection
  /** We make the offers in this pair (smaller ID); the other side is polite. */
  offerer: boolean
  makingOffer: boolean
  ignoreOffer: boolean
  pendingCandidates: CandidateInit[]
  audio: RTCRtpTransceiver | null
  video: RTCRtpTransceiver | null
  videoTrack: MediaStreamTrack | null
  videoStream: MediaStream | null
  link: LinkState
  /** Connected at least once: a drop is "reconnecting", not "connecting". */
  everConnected: boolean
  /** When the current attempt to connect started (opened, or last retried). */
  attemptAt: number
  unhealthySince: number | null
  restarts: number
  tier: number
  connectedAt: number
  pausedAt: number
  pauses: number
  badSamples: number
  goodSamples: number
  framesDecoded: number
  stalledSamples: number
  videoStalled: boolean
}

/** Random per app launch: reconnecting with it keeps our generation (see protocol.ts). */
function newInstanceId(): string {
  let id = ''
  for (let i = 0; i < 32; i++) id += Math.floor(Math.random() * 16).toString(16)
  return id
}

export class CallSession {
  #state: CallState = initialCallState
  readonly #listeners = new Set<() => void>()

  #ws: WebSocket | null = null
  readonly #instance = newInstanceId()
  #iceServers: IceServer[] = []
  #roster = new Map<string, Participant>()
  readonly #peers = new Map<string, Peer>()
  #tracks: LocalTracks = { audio: null, video: null, facing: 'user' }
  /** Incoming messages are handled one at a time, in order. */
  #queue: Promise<void> = Promise.resolve()
  #reconnectAttempts = 0
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null
  #levelTimer: ReturnType<typeof setInterval> | null = null
  #statsTimer: ReturnType<typeof setInterval> | null = null
  #sampling = false
  #destroyed = false
  #leaving = false
  #welcomed = false
  #roomEnd: RoomEndReason | null = null
  /** Bumped by start() and destroy(), so a slow camera prompt from an old start is discarded. */
  #generation = 0
  /** One open request per device at a time. */
  readonly #busy = { audio: false, video: false }
  /** Bumped by every camera action: a slower, older one finds it changed and backs out. */
  #cameraOp = 0
  #announcementId = 0
  #audioSession = false
  #levels = new Map<string, { level: number; on: boolean; quietSince: number }>()

  // -------------------------------------------------------------------------
  // React bindings
  // -------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  getState = () => this.#state

  #set(patch: Partial<CallState>) {
    this.#state = { ...this.#state, ...patch }
    for (const listener of this.#listeners) listener()
  }

  // -------------------------------------------------------------------------
  // Public actions
  // -------------------------------------------------------------------------

  /**
   * Join the call this device's session belongs to. `media` is what the user
   * chose (or the server remembered, after reopening the app): a muted mic or
   * a camera turned off is never switched on here.
   */
  async start(media: MediaState): Promise<void> {
    const generation = ++this.#generation
    this.#destroyed = false
    this.#leaving = false
    this.#set({ ...initialCallState, local: media })

    let tracks = pendingMedia.take()
    let problems: MediaProblem[] = []
    if (!tracks) {
      const opened = await openDevices(media)
      tracks = opened.tracks
      problems = opened.problems
    }
    if (generation !== this.#generation || this.#destroyed) {
      // Unmounted meanwhile: hand them back briefly.
      pendingMedia.put(tracks, 2_000)
      return
    }
    // Never send something the user switched off, even if a track exists.
    if (!media.audio) disposeTrack(tracks.audio)
    if (!media.video) disposeTrack(tracks.video)
    this.#tracks = {
      audio: media.audio ? tracks.audio : null,
      video: media.video ? tracks.video : null,
      facing: tracks.facing,
    }
    if (this.#tracks.audio) this.#tracks.audio.enabled = true
    // Call audio: loudspeaker for video calls, Bluetooth or a headset when connected.
    InCallManager.start({ media: 'video' })
    this.#audioSession = true
    this.#set({
      local: { audio: this.#tracks.audio !== null, video: this.#tracks.video !== null },
      facing: this.#tracks.facing,
      localStream: this.#previewStream(),
      mediaProblems: problems,
      phase: 'connecting',
    })
    this.#watchTrackEnd()
    this.#connect()
    void this.#detectCameras()
    this.#levelTimer = setInterval(() => void this.#sampleLevels(), LEVEL_INTERVAL_MS)
    this.#statsTimer = setInterval(() => void this.#sampleStats(), STATS_INTERVAL_MS)
  }

  async toggleAudio(): Promise<void> {
    const track = this.#tracks.audio
    if (track) {
      // Muting keeps the microphone open, so unmuting is instant.
      track.enabled = !this.#state.local.audio
      this.#setLocal({ audio: track.enabled })
      return
    }
    await this.#useDevice('audio', async () => {
      const mic = await openMicrophone()
      if (this.#state.ended || this.#destroyed) return disposeTrack(mic)
      this.#tracks.audio = mic
      for (const peer of this.#peers.values()) await peer.audio?.sender.replaceTrack(mic).catch(() => {})
      this.#watchTrackEnd()
      this.#setLocal({ audio: true })
    })
  }

  async toggleVideo(): Promise<void> {
    if (this.#state.local.video) {
      // Camera off releases the camera (its indicator goes out) and sends nothing.
      // It wins over a switch in progress: that switch backs out when it returns.
      this.#cameraOp++
      const track = this.#tracks.video
      this.#tracks.video = null
      for (const peer of this.#peers.values()) await peer.video?.sender.replaceTrack(null).catch(() => {})
      disposeTrack(track)
      this.#setLocal({ video: false })
      this.#setPreview()
      this.#set({ switchingCamera: false })
      return
    }
    const op = ++this.#cameraOp
    await this.#useDevice('video', async () => {
      const camera = await openCamera(this.#tracks.facing)
      if (op !== this.#cameraOp) return disposeTrack(camera)
      await this.#useCamera(camera)
      if (this.#tracks.video === camera) this.#setLocal({ video: true })
    })
  }

  /**
   * Front or back camera. The same track switches its source, so every
   * person (also one joining meanwhile) keeps receiving without
   * renegotiation, and the microphone is untouched. One switch at a time;
   * turning the camera off or leaving meanwhile wins. If the other camera
   * does not open we stay on (or go back to) the one we had and say so, or,
   * when no camera runs any more, show the camera as off with Try again.
   */
  async flipCamera(): Promise<void> {
    const track = this.#tracks.video
    if (!track || this.#state.switchingCamera || this.#busy.video || this.#state.ended) return
    const op = ++this.#cameraOp
    const stale = () => op !== this.#cameraOp || this.#state.ended || this.#destroyed
    this.#busy.video = true
    this.#set({ switchingCamera: true })
    const previous = this.#tracks.facing
    const facing: Facing = previous === 'user' ? 'environment' : 'user'
    try {
      const switched = await track
        .applyConstraints({ ...SWITCH_CONSTRAINTS, facingMode: facing })
        .then(() => true)
        .catch(() => false)
      if (stale()) return
      if (switched) {
        this.#tracks.facing = facing
        savedFacing.set(facing)
        this.#set({ facing })
        return
      }
      if (track.readyState === 'live' && this.#tracks.video === track) {
        this.#announce('Couldn’t switch camera') // still on the camera we had
        return
      }
      // The camera stopped while switching: reopen the side we had.
      const reopened = await openCamera(previous).catch(() => null)
      if (stale()) return disposeTrack(reopened)
      if (reopened) {
        disposeTrack(track)
        await this.#useCamera(reopened)
        this.#announce('Couldn’t switch camera')
        return
      }
      // No camera could be reopened: an honest camera-off state with Try again.
      this.#tracks.video = null
      for (const peer of this.#peers.values()) await peer.video?.sender.replaceTrack(null).catch(() => {})
      disposeTrack(track)
      this.#setLocal({ video: false })
      this.#setPreview()
      this.#addProblem({ device: 'camera', kind: 'failed' })
    } finally {
      this.#busy.video = false
      if (op === this.#cameraOp && !this.#state.ended) this.#set({ switchingCamera: false })
    }
  }

  /** Retry a device that failed (permission granted meanwhile, another app closed, ...). Both when no device is named. */
  async retryMedia(device?: MediaProblem['device']): Promise<void> {
    const retry = this.#state.mediaProblems.filter((p) => !device || p.device === device)
    for (const problem of retry) {
      this.#dropProblem(problem.device)
      if (problem.device === 'microphone' && !this.#tracks.audio) await this.toggleAudio()
      if (problem.device === 'camera' && !this.#tracks.video && !this.#state.local.video) await this.toggleVideo()
    }
  }

  dismissMediaProblem(device?: MediaProblem['device']) {
    this.#set({ mediaProblems: device ? this.#state.mediaProblems.filter((p) => p.device !== device) : [] })
  }

  /**
   * "Retry connection" for one person whose link failed: a fresh round of
   * attempts (ICE restart) for that pair only. Everyone else is untouched.
   */
  retryConnection(id: string) {
    const peer = this.#peers.get(id)
    if (!peer) {
      const p = this.#roster.get(id)
      if (p && p.state === 'connected') this.#enqueue(() => this.#openPeer(p))
      return
    }
    this.#freshAttempt(peer)
    this.#publish()
    this.#enqueue(() => this.#restart(peer))
  }

  /**
   * Leave for good: a guest frees their seat; the host ends the call for
   * everyone. The server is told first, so others see "left" at once.
   */
  async leave(): Promise<void> {
    if (this.#leaving || this.#state.ended) return
    this.#leaving = true
    await api.leave().catch(() => {}) // offline or already gone: leave locally anyway
    this.#end('left')
  }

  /** The app came back to the foreground: reconnect now instead of waiting out the backoff. */
  resume() {
    if (this.#destroyed || this.#state.ended || this.#ws || !this.#reconnectTimer) return
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    this.#reconnectAttempts = 0
    this.#connect()
  }

  /** Tear down without leaving (screen closed). Opening the call again rejoins. */
  destroy() {
    this.#generation++
    this.#destroyed = true
    this.#cleanup()
  }

  // -------------------------------------------------------------------------
  // Local media
  // -------------------------------------------------------------------------

  async #useDevice(kind: 'audio' | 'video', action: () => Promise<void>) {
    if (this.#busy[kind] || this.#state.ended) return
    this.#busy[kind] = true
    const generation = this.#generation
    try {
      await action()
      this.#dropProblem(kind === 'audio' ? 'microphone' : 'camera')
    } catch (error) {
      if (generation === this.#generation && error instanceof MediaError) this.#addProblem(error.problem)
    } finally {
      this.#busy[kind] = false
    }
  }

  #addProblem(problem: MediaProblem) {
    const others = this.#state.mediaProblems.filter((p) => p.device !== problem.device)
    this.#set({ mediaProblems: [...others, problem] })
  }

  #dropProblem(device: MediaProblem['device']) {
    if (this.#state.mediaProblems.some((p) => p.device === device)) {
      this.#set({ mediaProblems: this.#state.mediaProblems.filter((p) => p.device !== device) })
    }
  }

  async #useCamera(track: MediaStreamTrack) {
    if (this.#state.ended || this.#destroyed) {
      disposeTrack(track)
      return
    }
    this.#tracks.video = track
    // Every peer; one failing sender does not stop the others.
    for (const peer of this.#peers.values()) {
      await peer.video?.sender.replaceTrack(track).catch(() => {})
      void this.#applyVideoQuality(peer)
    }
    this.#watchTrackEnd()
    this.#setPreview()
  }

  /** Our camera preview: one stream per track, released when replaced. */
  #previewStream(): MediaStream | null {
    return this.#tracks.video ? new MediaStream([this.#tracks.video]) : null
  }

  #setPreview() {
    const previous = this.#state.localStream
    this.#set({ localStream: this.#previewStream() })
    releaseStream(previous)
  }

  /** A device taken by the system (a phone call, another app): carry on without it and say so. */
  #watchTrackEnd() {
    for (const kind of ['audio', 'video'] as const) {
      const track = this.#tracks[kind]
      if (!track) continue
      track.onended = () => {
        if (this.#tracks[kind] !== track || this.#state.ended) return
        this.#tracks[kind] = null
        for (const peer of this.#peers.values()) void peer[kind]?.sender.replaceTrack(null)
        this.#setLocal({ [kind]: false })
        if (kind === 'video') this.#setPreview()
        this.#addProblem({ device: kind === 'audio' ? 'microphone' : 'camera', kind: 'busy' })
      }
    }
  }

  #setLocal(patch: Partial<MediaState>) {
    const local = { ...this.#state.local, ...patch }
    this.#set({ local })
    this.#publish()
    this.#send({ type: 'media', media: local })
  }

  async #detectCameras() {
    const devices = (await mediaDevices.enumerateDevices().catch(() => [])) as { kind?: string }[]
    const cameras = devices.filter((d) => d.kind === 'videoinput').length
    if (!this.#state.ended) this.#set({ canFlip: cameras > 1 })
  }

  // -------------------------------------------------------------------------
  // Signaling socket
  // -------------------------------------------------------------------------

  #connect() {
    const token = sessionToken.get()
    if (!token) return this.#end('removed')
    const ws = new WebSocket(signalingUrl())
    this.#ws = ws

    ws.onopen = () => {
      // The first message proves who we are; the server answers with `welcome`.
      ws.send(
        JSON.stringify({
          type: 'auth',
          token,
          protocol: PROTOCOL_VERSION,
          instance: this.#instance,
          media: this.#state.local,
        } satisfies ClientMessage),
      )
    }
    ws.onmessage = (event) => {
      let message: ServerMessage
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      this.#enqueue(() => this.#handle(message))
    }
    ws.onclose = (event) => {
      if (this.#ws !== ws || this.#destroyed || this.#leaving || this.#state.ended) return
      this.#ws = null
      switch (event.code) {
        case CloseCode.SessionEnded:
          return this.#end(this.#roomEnd === 'host-timeout' ? 'host-timeout' : 'host-ended')
        case CloseCode.Replaced:
          return this.#end('replaced')
        case CloseCode.NotInCall:
          return this.#end('removed')
        case CloseCode.UnsupportedVersion:
          return this.#end('unsupported')
        default:
          // Network blip, the app in the background, or a server restart: keep
          // retrying. The server decides whether our seat still exists.
          this.#set({ phase: this.#welcomed ? 'reconnecting' : 'connecting' })
          this.#scheduleReconnect()
      }
    }
  }

  /** Runs signaling work one task at a time, in order (WebRTC calls must not interleave). */
  #enqueue(task: () => Promise<void>) {
    this.#queue = this.#queue
      .then(task)
      .catch((error: unknown) => console.warn('Signaling error', error))
  }

  #scheduleReconnect() {
    const delay = Math.min(500 * 2 ** this.#reconnectAttempts++, MAX_RECONNECT_DELAY_MS)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null
      this.#connect()
    }, delay * (0.75 + Math.random() * 0.5))
  }

  #send(message: ClientMessage) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message))
  }

  #signal(peer: Peer, data: SignalData) {
    this.#send({ type: 'signal', to: peer.id, toGeneration: peer.generation, data })
  }

  async #handle(message: ServerMessage): Promise<void> {
    if (this.#destroyed || this.#leaving || this.#state.ended) return

    switch (message.type) {
      case 'welcome':
        return this.#welcome(message)

      case 'participant-joining':
        this.#roster.set(message.participant.id, message.participant)
        return this.#publish()

      case 'participant-ready': {
        const p = message.participant
        const before = this.#roster.get(p.id)
        this.#roster.set(p.id, p)
        const peer = this.#peers.get(p.id)
        if (!peer || peer.generation !== p.generation) {
          this.#closePeer(p.id)
          await this.#openPeer(p)
        }
        if (!before || before.state === 'joining') this.#announce(`${p.label} joined`)
        this.#publish()
        return this.#applyAllVideoQuality()
      }

      case 'participant-resumed': {
        const p = message.participant
        this.#roster.set(p.id, p)
        const peer = this.#peers.get(p.id)
        if (!peer || peer.generation !== p.generation) {
          this.#closePeer(p.id)
          await this.#openPeer(p)
        } else if (peer.link !== 'connected') {
          // Our messages to them were dropped while they were away: try again.
          this.#freshAttempt(peer)
          await this.#restart(peer)
        }
        return this.#publish()
      }

      case 'participant-reconnecting': {
        const p = this.#roster.get(message.participantId)
        if (p) this.#roster.set(p.id, { ...p, state: 'reconnecting' })
        return this.#publish()
      }

      case 'participant-media': {
        const p = this.#roster.get(message.participantId)
        if (p) this.#roster.set(p.id, { ...p, media: message.media })
        return this.#publish()
      }

      case 'participant-left': {
        const p = this.#roster.get(message.participantId)
        this.#roster.delete(message.participantId)
        this.#closePeer(message.participantId)
        if (p && p.state !== 'joining') this.#announce(`${p.label} left`)
        this.#publish()
        return this.#applyAllVideoQuality()
      }

      case 'room-ended':
        this.#roomEnd = message.reason
        return

      case 'signal':
        return this.#handleSignal(message.from, message.fromGeneration, message.data)

      case 'error':
        // Stale or misaddressed signaling after churn: harmless, nothing was relayed.
        return
    }
  }

  async #welcome(message: Extract<ServerMessage, { type: 'welcome' }>) {
    this.#welcomed = true
    this.#reconnectAttempts = 0
    this.#iceServers = message.iceServers
    this.#roster = new Map(message.participants.map((p) => [p.id, p]))
    const self = this.#roster.get(message.selfId)
    this.#set({
      phase: 'live',
      role: self?.role ?? null,
      selfId: message.selfId,
      hostId: message.hostId,
      limits: message.limits,
    })

    // Reconcile with a fresh snapshot: keep healthy links of the same
    // generations (only after a resume), rebuild or drop everything else.
    for (const [id, peer] of this.#peers) {
      const p = this.#roster.get(id)
      if (!message.resumed || !p || p.generation !== peer.generation) this.#closePeer(id)
    }
    for (const p of this.#roster.values()) {
      if (p.id === message.selfId || p.state === 'joining' || p.generation === 0) continue
      const peer = this.#peers.get(p.id)
      if (!peer) await this.#openPeer(p)
      else if (peer.link !== 'connected' && p.state === 'connected') await this.#restart(peer)
    }
    this.#publish()
    await this.#applyAllVideoQuality()
  }

  // -------------------------------------------------------------------------
  // Peer connections
  // -------------------------------------------------------------------------

  async #openPeer(p: Participant) {
    const selfId = this.#state.selfId
    if (!selfId || p.id === selfId || this.#peers.has(p.id)) return
    const pc = new RTCPeerConnection({ iceServers: this.#iceServers, bundlePolicy: 'max-bundle' })
    const peer: Peer = {
      id: p.id,
      generation: p.generation,
      pc,
      offerer: selfId < p.id,
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],
      audio: null,
      video: null,
      videoTrack: null,
      videoStream: null,
      link: 'connecting',
      everConnected: false,
      attemptAt: Date.now(),
      unhealthySince: null,
      restarts: 0,
      tier: 0,
      connectedAt: 0,
      pausedAt: 0,
      pauses: 0,
      badSamples: 0,
      goodSamples: 0,
      framesDecoded: 0,
      stalledSamples: 0,
      videoStalled: false,
    }
    this.#peers.set(p.id, peer)
    const current = () => this.#peers.get(peer.id) === peer

    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate && current()) {
        this.#signal(peer, { kind: 'candidate', candidate: event.candidate.toJSON() as CandidateInit })
      }
    })
    pc.addEventListener('track', (event) => {
      if (!current() || !event.track) return
      // Audio plays by itself; only video needs a stream for RTCView.
      if (event.track.kind !== 'video') return
      const previous = peer.videoStream
      peer.videoTrack = event.track as MediaStreamTrack
      peer.videoStream = new MediaStream([event.track as MediaStreamTrack])
      releaseStream(previous)
      this.#publish()
    })
    pc.addEventListener('connectionstatechange', () => {
      if (!current()) return
      const state = pc.connectionState
      let link: LinkState =
        state === 'connected'
          ? 'connected'
          : (state === 'disconnected' || state === 'failed') && peer.everConnected
            ? 'reconnecting'
            : 'connecting'
      // Given up on: stays "Can't connect" until it connects or someone retries.
      if (peer.link === 'failed' && link !== 'connected') link = 'failed'
      if (link === 'connected') {
        peer.everConnected = true
        peer.connectedAt = Date.now()
        peer.badSamples = 0
        peer.goodSamples = 0
        peer.unhealthySince = null
        peer.restarts = 0
        void this.#applyVideoQuality(peer)
      } else if (link === 'reconnecting') {
        peer.unhealthySince ??= Date.now()
        if (state === 'failed' && peer.restarts < MAX_AUTO_RESTARTS) this.#enqueue(() => this.#restart(peer))
      }
      if (peer.link !== link) {
        peer.link = link
        this.#publish()
      }
    })

    if (peer.offerer) {
      // The offering side creates the transceivers; the answering side gets
      // matching ones from the offer and attaches its tracks then.
      peer.audio = pc.addTransceiver(this.#tracks.audio ?? 'audio', { direction: 'sendrecv' })
      peer.video = pc.addTransceiver(this.#tracks.video ?? 'video', { direction: 'sendrecv' })
      await this.#offer(peer)
    }
  }

  async #offer(peer: Peer, iceRestart = false) {
    if (this.#peers.get(peer.id) !== peer) return
    try {
      peer.makingOffer = true
      const offer = await peer.pc.createOffer(iceRestart ? { iceRestart: true } : {})
      if (peer.pc.signalingState !== 'stable' && !iceRestart) return
      await peer.pc.setLocalDescription(offer)
      this.#sendDescription(peer)
    } finally {
      peer.makingOffer = false
    }
  }

  async #handleSignal(from: string, fromGeneration: number, data: SignalData) {
    let peer = this.#peers.get(from)
    if (!peer || peer.generation !== fromGeneration) {
      const p = this.#roster.get(from)
      // Only a peer of the sender's current generation may start a connection.
      if (!p || p.generation !== fromGeneration || data.kind !== 'description' || data.description.type !== 'offer') return
      this.#closePeer(from)
      await this.#openPeer(p)
      peer = this.#peers.get(from)
      if (!peer) return
    }
    const pc = peer.pc

    switch (data.kind) {
      case 'description': {
        const description = data.description
        const collision = description.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable')
        peer.ignoreOffer = peer.offerer && collision
        if (peer.ignoreOffer) return
        if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') return
        if (collision) await pc.setLocalDescription({ type: 'rollback', sdp: '' } as never)
        await pc.setRemoteDescription(description)
        if (description.type === 'offer') {
          await this.#attachAnswerTracks(peer)
          await pc.setLocalDescription(await pc.createAnswer())
          this.#sendDescription(peer)
        }
        const queued = peer.pendingCandidates
        peer.pendingCandidates = []
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {})
        return
      }
      case 'candidate':
        if (pc.remoteDescription) {
          await pc.addIceCandidate(data.candidate).catch(() => {})
        } else {
          peer.pendingCandidates.push(data.candidate)
        }
        return
      case 'restart':
        // They asked (their retry, or their link is unhealthy): a fresh round on our side too.
        if (peer.link === 'failed') {
          this.#freshAttempt(peer)
          this.#publish()
        }
        if (peer.offerer) await this.#offer(peer, true)
        return
    }
  }

  /** Answering side: send our tracks on the transceivers the offer created. */
  async #attachAnswerTracks(peer: Peer) {
    if (peer.audio && peer.video) return
    for (const transceiver of peer.pc.getTransceivers()) {
      const kind = transceiver.receiver.track?.kind
      if (kind === 'audio' && !peer.audio) {
        peer.audio = transceiver
        transceiver.direction = 'sendrecv'
        await transceiver.sender.replaceTrack(this.#tracks.audio)
      } else if (kind === 'video' && !peer.video) {
        peer.video = transceiver
        transceiver.direction = 'sendrecv'
        await transceiver.sender.replaceTrack(this.#tracks.video)
      }
    }
  }

  /** Starts a new round of attempts for one link (after a manual retry or the other side's return). */
  #freshAttempt(peer: Peer) {
    peer.restarts = 0
    peer.attemptAt = Date.now()
    peer.unhealthySince = peer.everConnected ? Date.now() : null
    if (peer.link !== 'connected') peer.link = peer.everConnected ? 'reconnecting' : 'connecting'
  }

  /** ICE restart: the offering side renegotiates; the answering side asks it to. */
  async #restart(peer: Peer) {
    if (this.#peers.get(peer.id) !== peer || !this.#ws) return
    peer.restarts++
    if (peer.offerer) await this.#offer(peer, true)
    else this.#signal(peer, { kind: 'restart' })
  }

  #sendDescription(peer: Peer) {
    const description = peer.pc.localDescription
    if (!description || (description.type !== 'offer' && description.type !== 'answer')) return
    this.#signal(peer, { kind: 'description', description: { type: description.type, sdp: description.sdp } })
  }

  #closePeer(id: string) {
    const peer = this.#peers.get(id)
    if (!peer) return
    this.#peers.delete(id) // event listeners check this, so late events are ignored
    peer.pc.close()
    releaseStream(peer.videoStream)
    this.#levels.delete(id)
  }

  // -------------------------------------------------------------------------
  // Quality: video scaled to the call size and the network
  // -------------------------------------------------------------------------

  async #applyAllVideoQuality() {
    for (const peer of this.#peers.values()) await this.#applyVideoQuality(peer)
    this.#updateDegraded()
  }

  async #applyVideoQuality(peer: Peer) {
    const sender = peer.video?.sender
    const track = this.#tracks.video
    if (!sender || !track) return
    const params = sender.getParameters()
    if (!params.encodings?.length) return // not negotiated yet
    const base = baseQuality(this.#callSize())
    const tier = TIERS[peer.tier]
    const height = (track.getSettings() as { height?: number }).height ?? base.height
    const encoding = params.encodings[0]
    if (!tier) {
      encoding.active = false
    } else {
      encoding.active = true
      encoding.maxBitrate = Math.round(base.maxBitrate * tier.bitrate)
      encoding.maxFramerate = Math.max(8, Math.round(base.fps * tier.fps))
      encoding.scaleResolutionDownBy = Math.max(1, height / (base.height * tier.scale))
    }
    await sender.setParameters(params).catch(() => {})
  }

  /** People in the call (joining seats do not receive video yet). */
  #callSize(): number {
    let count = 0
    for (const p of this.#roster.values()) if (p.state !== 'joining') count++
    return count
  }

  #updateDegraded() {
    let worst = 0
    for (const peer of this.#peers.values()) worst = Math.max(worst, peer.tier)
    const degraded = worst >= PAUSED ? 2 : worst >= 2 ? 1 : 0
    if (degraded !== this.#state.degraded) this.#set({ degraded })
  }

  async #sampleStats() {
    if (this.#state.ended || this.#sampling) return
    this.#sampling = true
    try {
      await this.#adapt()
    } finally {
      this.#sampling = false
    }
  }

  /**
   * A link that is not connected: retry it after a while (ICE restart), a
   * bounded number of times, then give up and show "Can't connect". Only while
   * the other person is here: when they come back from reconnecting, their
   * return restarts the link anyway. Returns whether the link state changed.
   */
  #watchLink(peer: Peer): boolean {
    if (peer.link === 'failed' || peer.link === 'connected') return false
    const remote = this.#roster.get(peer.id)
    if (remote?.state !== 'connected' || this.#state.phase !== 'live') return false
    const now = Date.now()
    const since = peer.unhealthySince ?? peer.attemptAt
    const wait = peer.everConnected ? RESTART_AFTER_MS * 2 ** Math.min(peer.restarts, 4) : CONNECT_TIMEOUT_MS
    if (now - since < wait) return false
    if (peer.restarts >= MAX_AUTO_RESTARTS) {
      peer.link = 'failed'
      return true
    }
    peer.attemptAt = now
    if (peer.everConnected) peer.unhealthySince = now
    this.#enqueue(() => this.#restart(peer))
    return false
  }

  async #adapt() {
    let changed = false
    for (const peer of [...this.#peers.values()]) {
      if (peer.pc.connectionState !== 'connected') {
        if (this.#watchLink(peer)) changed = true
        continue
      }
      let report: StatsReport
      try {
        report = (await peer.pc.getStats()) as StatsReport
      } catch {
        continue
      }
      let loss = 0
      let available = 0
      let framesDecoded = peer.framesDecoded
      for (const stat of report.values()) {
        if (stat.type === 'remote-inbound-rtp' && stat.kind === 'video') loss = Number(stat.fractionLost ?? 0)
        if (stat.type === 'candidate-pair' && stat.nominated && stat.state === 'succeeded') {
          available = Number(stat.availableOutgoingBitrate ?? 0)
        }
        if (stat.type === 'inbound-rtp' && stat.kind === 'video') framesDecoded = Number(stat.framesDecoded ?? 0)
      }

      // Their video: on, but no new frames for a few seconds?
      const remote = this.#roster.get(peer.id)
      const expectingVideo = remote?.media.video === true && peer.videoTrack !== null
      peer.stalledSamples = expectingVideo && framesDecoded === peer.framesDecoded ? peer.stalledSamples + 1 : 0
      peer.framesDecoded = framesDecoded
      const stalled = peer.stalledSamples >= 2
      if (stalled !== peer.videoStalled) {
        peer.videoStalled = stalled
        changed = true
      }

      // Our video to them: step down quickly on trouble, back up slowly.
      // Only network signals count (see the web app's CallSession for why).
      if (!this.#tracks.video || Date.now() - peer.connectedAt < WARM_UP_MS) continue
      const now = Date.now()
      if (peer.tier === PAUSED) {
        // Paused video sends nothing to measure, so try again on a timer.
        if (now - peer.pausedAt > PAUSE_PROBE_MS * 2 ** Math.min(peer.pauses - 1, 3)) {
          peer.tier = PAUSED - 1
          peer.badSamples = 0
          peer.goodSamples = 0
          peer.connectedAt = now
          await this.#applyVideoQuality(peer)
        }
        continue
      }
      const target = baseQuality(this.#callSize()).maxBitrate * TIERS[peer.tier]!.bitrate
      const bad = loss > 0.08 || (available > 0 && available < target * 0.8)
      const good = loss < 0.02 && (available === 0 || available > target * 1.6)
      peer.badSamples = bad ? peer.badSamples + 1 : 0
      peer.goodSamples = good ? peer.goodSamples + 1 : 0
      if (peer.badSamples >= 2 && peer.tier < PAUSED - 1) {
        peer.tier++
        peer.badSamples = 0
        await this.#applyVideoQuality(peer)
      } else if (
        peer.badSamples >= 3 &&
        peer.tier === PAUSED - 1 &&
        ((available > 0 && available < PAUSE_BELOW_BPS) || loss > PAUSE_ABOVE_LOSS)
      ) {
        // Even the lowest step does not get through: keep the audio, pause our video to them.
        peer.tier = PAUSED
        peer.pausedAt = now
        peer.pauses++
        peer.badSamples = 0
        await this.#applyVideoQuality(peer)
      } else if (peer.goodSamples >= 5 && peer.tier > 0) {
        peer.tier--
        peer.goodSamples = 0
        if (peer.tier < PAUSED - 1) peer.pauses = 0
        await this.#applyVideoQuality(peer)
      }
    }
    this.#updateDegraded()
    if (changed) this.#publish()
  }

  // -------------------------------------------------------------------------
  // Speaking indicator (audio levels from receiver and sender stats)
  // -------------------------------------------------------------------------

  async #sampleLevels() {
    if (this.#state.ended) return
    const now = Date.now()
    const levels = new Map<string, number>()
    let ownLevel = 0
    for (const peer of [...this.#peers.values()]) {
      const person = this.#roster.get(peer.id)
      if (person?.state === 'reconnecting' || peer.link !== 'connected') {
        // Quiet because they are offline: drop the outline at once.
        this.#levels.delete(peer.id)
        continue
      }
      if (person?.media.audio === false) {
        levels.set(peer.id, 0)
        continue
      }
      const report = (await peer.audio?.receiver.getStats().catch(() => null)) as StatsReport | null
      let level = 0
      for (const stat of report?.values() ?? []) {
        if (stat.type === 'inbound-rtp' && stat.kind === 'audio') level = Number(stat.audioLevel ?? 0)
      }
      levels.set(peer.id, level)
      if (!ownLevel && this.#state.local.audio && peer.audio) {
        // Our own microphone level, from any sender carrying it.
        const sent = (await peer.audio.sender.getStats().catch(() => null)) as StatsReport | null
        for (const stat of sent?.values() ?? []) {
          if (stat.type === 'media-source' && stat.kind === 'audio') ownLevel = Number(stat.audioLevel ?? 0)
        }
      }
    }
    const selfId = this.#state.selfId
    if (selfId) levels.set(selfId, this.#state.local.audio ? ownLevel : 0)
    if (this.#state.ended) return

    let changed = false
    const speaking = new Set<string>()
    for (const [id, raw] of levels) {
      const entry = this.#levels.get(id) ?? { level: 0, on: false, quietSince: 0 }
      // Fast attack, slow release, and hysteresis: no flicker between words.
      entry.level = raw > entry.level ? raw * 0.6 + entry.level * 0.4 : entry.level * 0.6
      if (entry.level > 0.05) {
        entry.on = true
        entry.quietSince = 0
      } else if (entry.on && entry.level < 0.025) {
        entry.quietSince ||= now
        if (now - entry.quietSince > 900) entry.on = false
      }
      this.#levels.set(id, entry)
      if (entry.on) speaking.add(id)
    }
    const previous = this.#state.speaking
    if (speaking.size !== previous.size) changed = true
    else for (const id of speaking) if (!previous.has(id)) changed = true
    if (changed) this.#set({ speaking })
  }

  // -------------------------------------------------------------------------
  // State for React
  // -------------------------------------------------------------------------

  #publish() {
    const selfId = this.#state.selfId
    const people: Person[] = [...this.#roster.values()]
      .sort((a, b) => a.order - b.order)
      .map((p) => {
        const peer = this.#peers.get(p.id)
        const self = p.id === selfId
        return {
          id: p.id,
          name: p.name,
          label: p.label,
          role: p.role,
          state: p.state,
          media: self ? this.#state.local : p.media,
          order: p.order,
          self,
          link: self ? null : (peer?.link ?? 'connecting'),
          videoStream: peer?.videoStream ?? null,
          videoStalled: peer?.videoStalled ?? false,
        }
      })
    this.#set({ people })
  }

  #announce(text: string) {
    this.#set({ announcement: { id: ++this.#announcementId, text } })
  }

  // -------------------------------------------------------------------------
  // Shutdown
  // -------------------------------------------------------------------------

  #end(reason: EndReason) {
    if (this.#state.ended) return
    // The token is useless once the call is over, except when another device took over.
    if (reason !== 'replaced') sessionToken.clear()
    this.#cleanup()
    this.#set({ ended: reason, localStream: null, people: [] })
  }

  #cleanup() {
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    if (this.#levelTimer) clearInterval(this.#levelTimer)
    if (this.#statsTimer) clearInterval(this.#statsTimer)
    this.#levelTimer = this.#statsTimer = null
    for (const id of [...this.#peers.keys()]) this.#closePeer(id)
    const ws = this.#ws
    this.#ws = null
    ws?.close(1000, 'bye')
    this.#welcomed = false
    this.#cameraOp++ // a camera switch or open still running backs out
    disposeTrack(this.#tracks.audio)
    disposeTrack(this.#tracks.video)
    this.#tracks = { audio: null, video: null, facing: this.#tracks.facing }
    releaseStream(this.#state.localStream)
    this.#levels.clear()
    if (this.#audioSession) {
      InCallManager.stop()
      this.#audioSession = false
    }
  }
}

/** Frees a stream wrapper made for RTCView, leaving its tracks alone. */
function releaseStream(stream: MediaStream | null | undefined) {
  try {
    stream?.release(false)
  } catch {
    // Already released.
  }
}
