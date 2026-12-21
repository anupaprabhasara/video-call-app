// Real media between real browsers: every room is its own Chromium process
// with its own synthetic camera (a solid room color with a moving bar) and
// microphone (a pulsed tone at a room-specific pitch), so media leaking
// between rooms would show up as the wrong color or the wrong pitch.
//
//   npx playwright test e2e/media.spec.ts                          1 room, 1 minute
//   MEDIA_ROOMS=3 MEDIA_MINUTES=10 npx playwright test e2e/media.spec.ts
//
// Writes e2e/.results/media-metrics.json. All of this runs on one machine,
// over loopback: it measures the app and this computer, not a real network.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join as joinPath } from 'node:path'
import { type Browser, chromium, expect, test } from '@playwright/test'
import { closeAll, inviteLink, join, newPerson, type Person, showControls, startCall, waitForNoCalls, waitForPeople } from './helpers.ts'

const ROOMS = Math.min(3, Math.max(1, Number(process.env.MEDIA_ROOMS ?? 1)))
const MINUTES = Math.max(0.5, Number(process.env.MEDIA_MINUTES ?? 1))
const PEOPLE = 6
const SAMPLE_EVERY_MS = 30_000

const MEDIA_DIR = joinPath(import.meta.dirname, '.media', 'v2')
const RESULTS = joinPath(import.meta.dirname, '.results')

/** Each room: a color only it shows and a pitch only it plays. */
const ROOM_MEDIA = [
  { name: 'red', rgb: [200, 30, 30], channel: 0, tone: 440 },
  { name: 'green', rgb: [30, 170, 30], channel: 1, tone: 660 },
  { name: 'blue', rgb: [40, 60, 210], channel: 2, tone: 990 },
] as const

// ---------------------------------------------------------------------------
// Synthetic media files
// ---------------------------------------------------------------------------

function writeY4m(path: string, rgb: readonly number[], width = 640, height = 360, fps = 15, seconds = 4) {
  const [r, g, b] = rgb
  const yOf = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
  const y = Math.round(yOf(r, g, b))
  const u = Math.round(128 - 0.168736 * r - 0.331264 * g + 0.5 * b)
  const v = Math.round(128 + 0.5 * r - 0.418688 * g - 0.081312 * b)
  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`)
  const frameHeader = Buffer.from('FRAME\n')
  const lumaSize = width * height
  const chromaSize = (width / 2) * (height / 2)
  const frames: Buffer[] = [header]
  const total = fps * seconds
  for (let n = 0; n < total; n++) {
    // Per-pixel noise around the room color: as costly to encode as a real
    // camera (a flat color would need almost no bits), same average color.
    const luma = Buffer.alloc(lumaSize)
    for (let i = 0; i < lumaSize; i++) luma[i] = Math.max(16, Math.min(235, y + Math.round((Math.random() - 0.5) * 50)))
    const cb = Buffer.alloc(chromaSize, u)
    const cr = Buffer.alloc(chromaSize, v)
    // A white bar sweeping across, so the encoder has motion to work on.
    const barX = 2 * Math.floor(((n / total) * (width - 40)) / 2)
    for (let row = 0; row < height; row++) luma.fill(235, row * width + barX, row * width + barX + 40)
    for (let row = 0; row < height / 2; row++) {
      cb.fill(128, row * (width / 2) + barX / 2, row * (width / 2) + (barX + 40) / 2)
      cr.fill(128, row * (width / 2) + barX / 2, row * (width / 2) + (barX + 40) / 2)
    }
    frames.push(frameHeader, luma, cb, cr)
  }
  writeFileSync(path, Buffer.concat(frames))
}

function writeWav(path: string, frequency: number, seconds = 4, rate = 48_000) {
  const samples = rate * seconds
  const data = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) {
    // 300 ms beeps with 100 ms gaps: not a steady tone a noise suppressor would remove.
    const inCycle = (i / rate) % 0.4
    const envelope = inCycle < 0.3 ? Math.min(1, inCycle / 0.01, (0.3 - inCycle) / 0.01) : 0
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / rate) * envelope * 0.5 * 32767), i * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  writeFileSync(path, Buffer.concat([header, data]))
}

function mediaFiles(room: number) {
  mkdirSync(MEDIA_DIR, { recursive: true })
  const spec = ROOM_MEDIA[room]
  const video = joinPath(MEDIA_DIR, `room-${spec.name}.y4m`)
  const audio = joinPath(MEDIA_DIR, `room-${spec.name}-${spec.tone}.wav`)
  if (!existsSync(video)) writeY4m(video, spec.rgb)
  if (!existsSync(audio)) writeWav(audio, spec.tone)
  return { video, audio }
}

// ---------------------------------------------------------------------------
// In-page probes
// ---------------------------------------------------------------------------

/** Keeps every RTCPeerConnection the app makes, so stats can be read. */
const TRACK_PEERS = () => {
  const Native = window.RTCPeerConnection
  const all: RTCPeerConnection[] = []
  ;(window as unknown as { __peers: RTCPeerConnection[] }).__peers = all
  window.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super(config)
      all.push(this)
    }
  } as typeof RTCPeerConnection
}

interface PageStats {
  at: number
  peers: number
  inboundVideo: { key: string; bytes: number; width: number; height: number; fps: number; lost: number; received: number; freezes: number }[]
  inboundAudio: { key: string; bytes: number; lost: number; received: number; concealed: number; samples: number }[]
  outboundVideo: { bytes: number; width: number; fps: number; limitation: string }[]
  rtt: number[]
  available: number[]
}

async function readStats(person: Person): Promise<PageStats> {
  return person.page.evaluate(async () => {
    const peers = ((window as unknown as { __peers?: RTCPeerConnection[] }).__peers ?? []).filter(
      (pc) => pc.connectionState === 'connected',
    )
    const out: PageStats = { at: Date.now(), peers: peers.length, inboundVideo: [], inboundAudio: [], outboundVideo: [], rtt: [], available: [] }
    for (const [index, pc] of peers.entries()) {
      const report = await pc.getStats()
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          out.inboundVideo.push({
            key: `${index}:${s.ssrc}`,
            bytes: s.bytesReceived ?? 0,
            width: s.frameWidth ?? 0,
            height: s.frameHeight ?? 0,
            fps: s.framesPerSecond ?? 0,
            lost: s.packetsLost ?? 0,
            received: s.packetsReceived ?? 0,
            freezes: s.freezeCount ?? 0,
          })
        } else if (s.type === 'inbound-rtp' && s.kind === 'audio') {
          out.inboundAudio.push({
            key: `${index}:${s.ssrc}`,
            bytes: s.bytesReceived ?? 0,
            lost: s.packetsLost ?? 0,
            received: s.packetsReceived ?? 0,
            concealed: s.concealedSamples ?? 0,
            samples: s.totalSamplesReceived ?? 0,
          })
        } else if (s.type === 'outbound-rtp' && s.kind === 'video') {
          out.outboundVideo.push({
            bytes: s.bytesSent ?? 0,
            width: s.frameWidth ?? 0,
            fps: s.framesPerSecond ?? 0,
            limitation: s.qualityLimitationReason ?? 'none',
          })
        } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
          if (typeof s.currentRoundTripTime === 'number') out.rtt.push(s.currentRoundTripTime * 1000)
          if (typeof s.availableOutgoingBitrate === 'number') out.available.push(s.availableOutgoingBitrate)
        }
      })
    }
    return out
  })
}

/** Average color of every remote video on screen. */
async function remoteColors(person: Person): Promise<number[][]> {
  return person.page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 18
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    const colors: number[][] = []
    for (const tile of document.querySelectorAll('.tile')) {
      if (tile.hasAttribute('data-self')) continue
      const video = tile.querySelector('video')
      if (!video || video.videoWidth === 0) continue
      context.drawImage(video, 0, 0, 32, 18)
      const { data } = context.getImageData(0, 0, 32, 18)
      const sum = [0, 0, 0]
      for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c]
      colors.push(sum.map((x) => Math.round(x / (data.length / 4))))
    }
    return colors
  })
}

/** The loudest pitch in each remote person's audio, and how many audio players there are. */
async function remoteAudio(person: Person) {
  return person.page.evaluate(async () => {
    const players = [...document.querySelectorAll<HTMLAudioElement>('audio[data-remote-audio]')]
    const streams = players.map((p) => p.srcObject as MediaStream | null)
    const unique = new Set(streams.flatMap((s) => s?.getAudioTracks().map((t) => t.id) ?? []))
    const context = new AudioContext()
    await context.resume()
    const analysers = streams.map((stream) => {
      if (!stream) return null
      const analyser = context.createAnalyser()
      analyser.fftSize = 8192
      context.createMediaStreamSource(stream).connect(analyser)
      return analyser
    })
    const sums = analysers.map((a) => (a ? new Float64Array(a.frequencyBinCount) : null))
    const bins = new Float32Array(4096)
    for (let step = 0; step < 20; step++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      analysers.forEach((a, i) => {
        if (!a) return
        a.getFloatFrequencyData(bins)
        for (let k = 0; k < bins.length; k++) sums[i]![k] += 10 ** (bins[k] / 20)
      })
    }
    const peaks = sums.map((sum) => {
      if (!sum) return 0
      let best = 1
      for (let k = 2; k < sum.length; k++) if (sum[k] > sum[best]) best = k
      return Math.round((best * context.sampleRate) / 8192)
    })
    await context.close()
    return {
      players: players.length,
      uniqueTracks: unique.size,
      peaks,
      selfMuted: [...document.querySelectorAll('video')].every((v) => v.muted),
    }
  })
}

function chromeCpu(): number {
  try {
    const out = execFileSync('ps', ['-A', '-o', '%cpu=,comm='], { encoding: 'utf8' })
    return Math.round(
      out
        .split('\n')
        .filter((line) => /chrom/i.test(line))
        .reduce((sum, line) => sum + (Number.parseFloat(line) || 0), 0),
    )
  } catch {
    return -1
  }
}

const median = (values: number[]) => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

interface Room {
  index: number
  browser: Browser
  people: Person[]
  url: string
}

test(`real media: ${ROOMS} room(s) × ${PEOPLE} people for ${MINUTES} min`, async () => {
  test.setTimeout((MINUTES * 60 + 600) * 1000)
  await waitForNoCalls()
  const rooms: Room[] = []
  const timeline: Record<string, unknown>[] = []
  const checks: Record<string, unknown>[] = []

  try {
    // One Chromium process per room, each with its own camera and microphone.
    for (let index = 0; index < ROOMS; index++) {
      const files = mediaFiles(index)
      const browser = await chromium.launch({
        args: [
          '--use-fake-ui-for-media-stream',
          '--use-fake-device-for-media-stream',
          `--use-file-for-fake-video-capture=${files.video}`,
          `--use-file-for-fake-audio-capture=${files.audio}`,
          '--autoplay-policy=no-user-gesture-required',
        ],
      })
      const room: Room = { index, browser, people: [], url: '' }
      rooms.push(room)
      const host = await newPerson(browser, `Host ${ROOM_MEDIA[index].name}`)
      await host.context.addInitScript(TRACK_PEERS)
      room.people.push(host)
      await startCall(host)
      room.url = await inviteLink(host)
    }

    // Everyone joins, room by room.
    const joinStarted = Date.now()
    for (const room of rooms) {
      for (let n = 1; n < PEOPLE; n++) {
        const guest = await newPerson(room.browser, `Guest ${n}`)
        await guest.context.addInitScript(TRACK_PEERS)
        room.people.push(guest)
        await join(guest, room.url)
      }
    }
    for (const room of rooms) for (const person of room.people) await waitForPeople(person.page, PEOPLE)
    const joinSeconds = (Date.now() - joinStarted) / 1000

    const verify = async (label: string) => {
      for (const room of rooms) {
        const spec = ROOM_MEDIA[room.index]
        for (const person of room.people) {
          const colors = await remoteColors(person)
          const audio = await remoteAudio(person)
          const wrongColor = colors.filter((c) => c.indexOf(Math.max(...c)) !== spec.channel)
          const wrongPitch = audio.peaks.filter((p) => Math.abs(p - spec.tone) > 20)
          checks.push({ label, room: spec.name, person: person.name, colors, ...audio })
          expect(colors, `${label}: ${person.name} in ${spec.name} sees 5 videos`).toHaveLength(PEOPLE - 1)
          expect(wrongColor, `${label}: ${person.name} in ${spec.name} sees only its own room`).toEqual([])
          expect(audio.players, `${label}: one audio player per other person`).toBe(PEOPLE - 1)
          expect(audio.uniqueTracks, `${label}: no duplicated audio`).toBe(PEOPLE - 1)
          expect(audio.selfMuted, `${label}: no video element plays sound`).toBe(true)
          expect(wrongPitch, `${label}: ${person.name} in ${spec.name} hears only its own room (${audio.peaks})`).toEqual([])
        }
      }
    }
    await verify('start')

    const previous = new Map<Person, PageStats>()
    const sample = async (elapsed: number) => {
      const perRoom = []
      for (const room of rooms) {
        const rows: { kbpsIn: number[]; fps: number[]; width: number[]; loss: number[]; rtt: number[]; limits: string[]; freezes: number; audioConcealed: number[] }
          = { kbpsIn: [], fps: [], width: [], loss: [], rtt: [], limits: [], freezes: 0, audioConcealed: [] }
        for (const person of room.people) {
          const stats = await readStats(person)
          const before = previous.get(person)
          expect(stats.peers, `${person.name} keeps ${PEOPLE - 1} connections`).toBe(PEOPLE - 1)
          if (before) {
            const seconds = (stats.at - before.at) / 1000
            for (const v of stats.inboundVideo) {
              const earlier = before.inboundVideo.find((b) => b.key === v.key)
              if (!earlier) continue
              const delta = v.bytes - earlier.bytes
              expect(delta, `${person.name}: video keeps arriving`).toBeGreaterThan(0)
              rows.kbpsIn.push((delta * 8) / seconds / 1000)
            }
            for (const a of stats.inboundAudio) {
              const earlier = before.inboundAudio.find((b) => b.key === a.key)
              if (!earlier) continue
              expect(a.bytes - earlier.bytes, `${person.name}: audio keeps arriving`).toBeGreaterThan(0)
              const samples = a.samples - earlier.samples
              if (samples > 0) rows.audioConcealed.push((100 * (a.concealed - earlier.concealed)) / samples)
            }
          }
          for (const v of stats.inboundVideo) {
            rows.fps.push(v.fps)
            rows.width.push(v.width)
            rows.loss.push(v.received + v.lost > 0 ? (100 * v.lost) / (v.received + v.lost) : 0)
            rows.freezes += v.freezes
          }
          rows.rtt.push(...stats.rtt)
          rows.limits.push(...stats.outboundVideo.map((o) => o.limitation))
          previous.set(person, stats)
        }
        const limitCounts: Record<string, number> = {}
        for (const l of rows.limits) limitCounts[l] = (limitCounts[l] ?? 0) + 1
        perRoom.push({
          room: ROOM_MEDIA[room.index].name,
          medianKbpsPerStream: rows.kbpsIn.length ? Math.round(median(rows.kbpsIn)!) : null,
          minKbpsPerStream: rows.kbpsIn.length ? Math.round(Math.min(...rows.kbpsIn)) : null,
          medianFps: median(rows.fps),
          minFps: rows.fps.length ? Math.min(...rows.fps) : null,
          medianWidth: median(rows.width),
          maxLossPct: Number(Math.max(...rows.loss).toFixed(2)),
          medianRttMs: rows.rtt.length ? Number(median(rows.rtt)!.toFixed(1)) : null,
          medianAudioConcealedPct: rows.audioConcealed.length ? Number(median(rows.audioConcealed)!.toFixed(2)) : null,
          freezeCount: rows.freezes,
          encoderLimits: limitCounts,
        })
      }
      const row = { elapsedSeconds: Math.round(elapsed / 1000), chromeCpuPct: chromeCpu(), loadAvg1m: Number(loadavg()[0].toFixed(1)), rooms: perRoom }
      timeline.push(row)
      console.log(JSON.stringify(row))
    }

    // Steady state, with churn halfway: one person leaves and someone new
    // joins, and one person refreshes, in every room.
    const started = Date.now()
    const end = started + MINUTES * 60_000
    let churned = false
    await sample(0)
    while (Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(SAMPLE_EVERY_MS, end - Date.now())))
      if (!churned && Date.now() - started >= (MINUTES * 60_000) / 2) {
        churned = true
        const churnStarted = Date.now()
        for (const room of rooms) {
          const leaving = room.people.pop()!
          await showControls(leaving.page)
          await leaving.page.getByRole('button', { name: 'Leave call' }).click()
          await leaving.page.waitForURL('**/ended**')
          await leaving.context.close()
          const newcomer = await newPerson(room.browser, 'Newcomer')
          await newcomer.context.addInitScript(TRACK_PEERS)
          room.people.push(newcomer)
          await join(newcomer, room.url)
          await room.people[1].page.reload()
        }
        for (const room of rooms) for (const person of room.people) await waitForPeople(person.page, PEOPLE)
        timeline.push({ event: 'churn', recoverySeconds: (Date.now() - churnStarted) / 1000 })
        previous.clear()
        await verify('after churn')
        await sample(Date.now() - started)
        continue
      }
      await sample(Date.now() - started)
    }
    await verify('end')

    mkdirSync(RESULTS, { recursive: true })
    const summary = { rooms: ROOMS, peoplePerRoom: PEOPLE, minutes: MINUTES, joinSeconds, cpus: execFileSync('sysctl', ['-n', 'hw.ncpu'], { encoding: 'utf8' }).trim(), timeline, checks }
    writeFileSync(joinPath(RESULTS, 'media-metrics.json'), JSON.stringify(summary, null, 2))
  } finally {
    for (const room of rooms) {
      await closeAll(room.people)
      await room.browser.close()
    }
  }
})
