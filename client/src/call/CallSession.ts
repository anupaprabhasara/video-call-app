// One video call from this browser's point of view: camera/mic, the signaling
// WebSocket, and the RTCPeerConnection to the other person.
//
// Flow:
//   1. getUserMedia (camera + mic) before anything else, so tracks are ready.
//   2. Open the /ws signaling socket; the server answers with `welcome`.
//   3. When both people are connected the server sends `peer-ready` to both:
//      each side builds a fresh RTCPeerConnection and the HOST sends the offer.
//   4. Offer/answer and ICE candidates are relayed through the server;
//      after that, audio and video flow directly between the browsers.
//
// React reads the state through subscribe/getState (useSyncExternalStore).
import {
  CloseCode,
  type ClientMessage,
  type IceServer,
  type Role,
  type ServerMessage,
  type SignalData,
} from '../protocol.ts'
import { api, signalingUrl } from '../api.ts'
import { sessionToken } from '../session.ts'

export type CallStatus =
  /** Getting camera/mic and connecting to the server. */
  | 'starting'
  /** In the room, the other person is not here yet. */
  | 'waiting'
  /** Host only: the guest used the invite and is opening the call. */
  | 'peer-joining'
  /** Both here, WebRTC connection being set up. */
  | 'connecting'
  /** Media is flowing. */
  | 'connected'
  /** The other person's connection dropped; their slot is held for a while. */
  | 'peer-reconnecting'
  /** Our own signaling connection dropped; retrying. */
  | 'reconnecting'

export type EndReason = 'left' | 'host-ended' | 'replaced' | 'removed'

export interface MediaState {
  audio: boolean
  video: boolean
}

export type Facing = 'user' | 'environment'

export interface CallState {
  status: CallStatus
  role: Role | null
  localStream: MediaStream | null
  /** Which camera we use: front (mirrored preview) or back. */
  facing: Facing
  /** More than one camera (phones: front and back), so it can be switched. */
  canFlip: boolean
  remoteStream: MediaStream | null
  local: MediaState
  peer: MediaState
  /** Camera/mic problem the user must fix (permission denied, no device, ...). */
  mediaError: string | null
  /** Set once the call is over for this browser. */
  ended: EndReason | null
}

const initialCallState: CallState = {
  status: 'starting',
  role: null,
  localStream: null,
  facing: 'user',
  canFlip: false,
  remoteStream: null,
  local: { audio: true, video: true },
  peer: { audio: true, video: true },
  mediaError: null,
  ended: null,
}

const MAX_RECONNECT_DELAY_MS = 5_000

/** 720p at up to 30 fps: sharp enough for a call, easy on phone batteries and data. */
const VIDEO: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
}

export class CallSession {
  #state: CallState = initialCallState
  readonly #listeners = new Set<() => void>()

  #ws: WebSocket | null = null
  #pc: RTCPeerConnection | null = null
  #iceServers: IceServer[] = []
  /** ICE candidates that arrived before the remote description was set. */
  #pendingCandidates: RTCIceCandidateInit[] = []
  /** Incoming messages are handled one at a time, in order. */
  #queue: Promise<void> = Promise.resolve()
  #reconnectAttempts = 0
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null
  #destroyed = false
  /** Set while the leave request is in flight, so the server closing our socket is expected. */
  #leaving = false
  /** Bumped by start() and destroy(), so a slow camera prompt from an old start is discarded. */
  #generation = 0
  #flipping = false

  // -------------------------------------------------------------------------
  // React bindings
  // -------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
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
   * Acquire camera/mic, then join the room. Safe to call again after a media
   * error, and after destroy() (React StrictMode mounts, unmounts, mounts).
   */
  async start(): Promise<void> {
    const generation = ++this.#generation
    this.#destroyed = false
    this.#leaving = false
    this.#set(initialCallState)
    const stream = await this.#getMedia()
    if (!stream) return
    if (generation !== this.#generation || this.#destroyed) {
      stopStream(stream)
      return
    }
    this.#set({
      localStream: stream,
      local: {
        audio: stream.getAudioTracks().length > 0,
        video: stream.getVideoTracks().length > 0,
      },
    })
    this.#connect()
    void this.#detectCameras()
  }

  toggleAudio() {
    this.#setLocalMedia({ ...this.#state.local, audio: !this.#state.local.audio })
  }

  toggleVideo() {
    this.#setLocalMedia({ ...this.#state.local, video: !this.#state.local.video })
  }

  /**
   * Switch between the front and back camera (or, on computers, to the next
   * camera). The new track replaces the old one in the live call, so no
   * renegotiation is needed.
   */
  async flipCamera(): Promise<void> {
    const stream = this.#state.localStream
    const current = stream?.getVideoTracks()[0]
    if (!stream || !current || this.#flipping) return
    this.#flipping = true
    const generation = this.#generation
    try {
      const { deviceId } = current.getSettings()
      const cameras = await this.#cameraIds()
      const nextId = cameras[(cameras.indexOf(deviceId ?? '') + 1) % cameras.length]
      const facing: Facing = this.#state.facing === 'user' ? 'environment' : 'user'

      // Phones run one camera at a time: release the current one first.
      current.stop()
      const track =
        (await openCamera({ facingMode: { exact: facing } })) ??
        (nextId ? await openCamera({ deviceId: { exact: nextId } }) : null) ??
        (await openCamera(deviceId ? { deviceId: { exact: deviceId } } : {}))
      if (generation !== this.#generation || this.#state.ended) {
        track?.stop()
        return
      }

      const sender = this.#pc?.getSenders().find((s) => s.track === current)
      const audio = stream.getAudioTracks()
      if (!track) {
        // No camera could be reopened: carry on as a voice call.
        await sender?.replaceTrack(null)
        this.#set({ localStream: new MediaStream(audio), canFlip: false })
        this.#setLocalMedia({ ...this.#state.local, video: false })
        return
      }
      track.enabled = this.#state.local.video
      await sender?.replaceTrack(track)
      this.#set({
        localStream: new MediaStream([...audio, track]),
        facing: track.getSettings().facingMode === 'environment' ? 'environment' : 'user',
      })
    } finally {
      this.#flipping = false
    }
  }

  /**
   * Leave the call for good. The server is told first, so the other person
   * sees "left" immediately rather than "lost connection".
   */
  async leave(): Promise<void> {
    if (this.#leaving || this.#state.ended) return
    this.#leaving = true
    await api.leave().catch(() => {}) // offline or already gone: leave locally anyway
    this.#end('left')
  }

  /** Tear down without leaving (component unmount). A page refresh rejoins. */
  destroy() {
    this.#generation++
    this.#destroyed = true
    this.#cleanup()
  }

  // -------------------------------------------------------------------------
  // Media
  // -------------------------------------------------------------------------

  async #getMedia(): Promise<MediaStream | null> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.#set({
        mediaError:
          'Camera access needs a secure connection. Open this page over HTTPS (or on localhost).',
      })
      return null
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: { ...VIDEO, facingMode: 'user' },
      })
    } catch (error) {
      const name = (error as DOMException).name
      // No usable camera: fall back to a voice call rather than failing.
      if (
        name === 'NotFoundError' ||
        name === 'NotReadableError' ||
        name === 'OverconstrainedError'
      ) {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: true })
        } catch (audioError) {
          this.#set({ mediaError: describeMediaError(audioError) })
          return null
        }
      }
      this.#set({ mediaError: describeMediaError(error) })
      return null
    }
  }

  async #cameraIds(): Promise<string[]> {
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
    return devices.filter((d) => d.kind === 'videoinput').map((d) => d.deviceId)
  }

  async #detectCameras() {
    const cameras = await this.#cameraIds()
    if (this.#state.localStream?.getVideoTracks().length) this.#set({ canFlip: cameras.length > 1 })
  }

  #setLocalMedia(media: MediaState) {
    const stream = this.#state.localStream
    if (!stream) return
    for (const track of stream.getAudioTracks()) track.enabled = media.audio
    for (const track of stream.getVideoTracks()) track.enabled = media.video
    this.#set({ local: media })
    this.#send({ kind: 'media', ...media })
  }

  // -------------------------------------------------------------------------
  // Signaling socket
  // -------------------------------------------------------------------------

  #connect() {
    const token = sessionToken.get()
    if (!token) return this.#end('removed')
    const ws = new WebSocket(signalingUrl())
    this.#ws = ws

    ws.addEventListener('open', () => {
      this.#reconnectAttempts = 0
      // The first message proves who we are; the server answers with `welcome`.
      ws.send(JSON.stringify({ type: 'auth', token } satisfies ClientMessage))
    })
    ws.addEventListener('message', (event) => {
      let message: ServerMessage
      try {
        message = JSON.parse(event.data as string)
      } catch {
        return
      }
      this.#enqueue(() => this.#handle(message))
    })
    ws.addEventListener('close', (event) => {
      if (this.#ws !== ws || this.#destroyed || this.#leaving || this.#state.ended) return
      this.#ws = null
      switch (event.code) {
        case CloseCode.SessionEnded:
          return this.#end('host-ended')
        case CloseCode.Replaced:
          return this.#end('replaced')
        case CloseCode.NotInCall:
          return this.#end('removed')
        default:
          // Network blip or server restart: keep retrying. The server decides
          // whether our slot still exists (if not, it closes with NotInCall).
          // Media flows peer-to-peer, so a connected call keeps going meanwhile.
          if (this.#state.status !== 'connected') this.#set({ status: 'reconnecting' })
          this.#scheduleReconnect()
      }
    })
  }

  /** Runs signaling work one task at a time, in order (WebRTC calls must not interleave). */
  #enqueue(task: () => Promise<void>) {
    this.#queue = this.#queue
      .then(task)
      .catch((error: unknown) => console.error('Signaling error', error))
  }

  #scheduleReconnect() {
    const delay = Math.min(500 * 2 ** this.#reconnectAttempts++, MAX_RECONNECT_DELAY_MS)
    this.#reconnectTimer = setTimeout(() => this.#connect(), delay)
  }

  #send(data: SignalData) {
    if (this.#ws?.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'signal', data } satisfies ClientMessage))
    }
  }

  async #handle(message: ServerMessage): Promise<void> {
    if (this.#destroyed || this.#leaving || this.#state.ended) return

    switch (message.type) {
      case 'welcome':
        this.#iceServers = message.iceServers
        this.#set({ role: message.role })
        // After a reconnect, catch up on anything missed while offline.
        switch (message.peer) {
          case 'absent':
            this.#peerGone()
            return
          case 'joining':
            this.#set({ status: 'peer-joining' })
            return
          case 'disconnected':
            this.#set({ status: 'peer-reconnecting' })
            return
          case 'connected':
            // A peer-ready message follows; keep a live call on screen until then.
            if (this.#state.status !== 'connected') this.#set({ status: 'connecting' })
            return
        }

      case 'peer-ready':
        this.#newPeerConnection()
        this.#set({ status: 'connecting' })
        this.#send({ kind: 'media', ...this.#state.local })
        if (this.#state.role === 'host') await this.#sendOffer()
        return

      case 'peer-joining':
        this.#set({ status: 'peer-joining' })
        return

      case 'peer-disconnected':
        this.#set({ status: 'peer-reconnecting' })
        return

      case 'peer-left':
        this.#peerGone()
        return

      case 'signal':
        await this.#handleSignal(message.data)
        return
    }
  }

  async #handleSignal(data: SignalData): Promise<void> {
    switch (data.kind) {
      case 'media':
        this.#set({ peer: { audio: data.audio, video: data.video } })
        return

      case 'description': {
        // An offer goes to the connection built on peer-ready (or the live one, for an ICE restart).
        const pc =
          data.description.type === 'offer' ? (this.#pc ?? this.#newPeerConnection()) : this.#pc
        if (!pc) return
        if (data.description.type === 'answer' && pc.signalingState !== 'have-local-offer') return
        await pc.setRemoteDescription(data.description)
        await this.#flushCandidates(pc)
        if (data.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer())
          this.#sendDescription(pc)
        }
        return
      }

      case 'candidate': {
        const pc = this.#pc
        if (pc?.remoteDescription) {
          await pc.addIceCandidate(data.candidate).catch(() => {})
        } else {
          this.#pendingCandidates.push(data.candidate)
        }
        return
      }
    }
  }

  // -------------------------------------------------------------------------
  // WebRTC
  // -------------------------------------------------------------------------

  /** Replaces any existing peer connection with a fresh one carrying our tracks. */
  #newPeerConnection(): RTCPeerConnection {
    this.#closePeerConnection()
    const pc = new RTCPeerConnection({ iceServers: this.#iceServers })
    this.#pc = pc

    const stream = this.#state.localStream
    if (stream) for (const track of stream.getTracks()) pc.addTrack(track, stream)

    pc.onicecandidate = (event) => {
      if (event.candidate && this.#pc === pc) {
        this.#send({
          kind: 'candidate',
          candidate: event.candidate.toJSON() as Record<string, unknown>,
        })
      }
    }

    pc.ontrack = (event) => {
      if (this.#pc !== pc) return
      const remote = event.streams[0] ?? new MediaStream([event.track])
      this.#set({ remoteStream: remote })
    }

    pc.onconnectionstatechange = () => {
      if (this.#pc !== pc) return
      switch (pc.connectionState) {
        case 'connected':
          this.#set({ status: 'connected' })
          return
        case 'disconnected':
          if (this.#state.status === 'connected') this.#set({ status: 'connecting' })
          return
        case 'failed':
          this.#set({ status: 'connecting' })
          // The host renegotiates with new ICE candidates (network change, etc.).
          if (this.#state.role === 'host')
            this.#enqueue(() => this.#sendOffer({ iceRestart: true }))
          return
      }
    }

    return pc
  }

  #peerGone() {
    this.#closePeerConnection()
    this.#set({ status: 'waiting', remoteStream: null, peer: initialCallState.peer })
  }

  async #sendOffer(options?: RTCOfferOptions) {
    const pc = this.#pc
    if (!pc) return
    await pc.setLocalDescription(await pc.createOffer(options))
    this.#sendDescription(pc)
  }

  #sendDescription(pc: RTCPeerConnection) {
    const description = pc.localDescription
    if (!description || (description.type !== 'offer' && description.type !== 'answer')) return
    this.#send({
      kind: 'description',
      description: { type: description.type, sdp: description.sdp },
    })
  }

  async #flushCandidates(pc: RTCPeerConnection) {
    const candidates = this.#pendingCandidates
    this.#pendingCandidates = []
    for (const candidate of candidates) await pc.addIceCandidate(candidate).catch(() => {})
  }

  #closePeerConnection() {
    if (!this.#pc) return
    this.#pc.onicecandidate = null
    this.#pc.ontrack = null
    this.#pc.onconnectionstatechange = null
    this.#pc.close()
    this.#pc = null
    this.#pendingCandidates = []
  }

  // -------------------------------------------------------------------------
  // Shutdown
  // -------------------------------------------------------------------------

  #end(reason: EndReason) {
    if (this.#state.ended) return
    // The token is useless once the call is over, except when another tab took over.
    if (reason !== 'replaced') sessionToken.clear()
    this.#cleanup()
    this.#set({ ended: reason, remoteStream: null, localStream: null })
  }

  #cleanup() {
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    this.#closePeerConnection()
    this.#ws?.close(1000, 'bye')
    this.#ws = null
    if (this.#state.localStream) stopStream(this.#state.localStream)
  }
}

async function openCamera(constraints: MediaTrackConstraints): Promise<MediaStreamTrack | null> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { ...VIDEO, ...constraints } })
    return stream.getVideoTracks()[0] ?? null
  } catch {
    return null
  }
}

function stopStream(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop()
}

function describeMediaError(error: unknown): string {
  switch ((error as DOMException)?.name) {
    case 'NotAllowedError':
      return 'Camera and microphone access was blocked. Allow access in your browser’s site settings, then try again.'
    case 'NotFoundError':
      return 'No microphone was found. Connect one and try again.'
    case 'NotReadableError':
      return 'Your camera or microphone is being used by another app. Close it and try again.'
    default:
      return 'Could not start your camera or microphone. Please try again.'
  }
}
