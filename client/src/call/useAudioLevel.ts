import { useEffect, useState } from 'react'

/**
 * Live input level (0–1) of a microphone track, for a meter. The sound goes
 * into an analyser only: nothing is ever played back through the speakers.
 */
export function useAudioLevel(track: MediaStreamTrack | null): number {
  const [level, setLevel] = useState(0)

  useEffect(() => {
    if (!track || typeof AudioContext === 'undefined') {
      setLevel(0)
      return
    }
    let context: AudioContext
    try {
      context = new AudioContext()
    } catch {
      return
    }
    const analyser = context.createAnalyser()
    analyser.fftSize = 512
    const source = context.createMediaStreamSource(new MediaStream([track]))
    source.connect(analyser) // not connected to context.destination: silent
    const samples = new Float32Array(analyser.fftSize)
    let smoothed = 0
    const timer = setInterval(() => {
      if (context.state !== 'running') {
        void context.resume().catch(() => {})
        return
      }
      analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const s of samples) sum += s * s
      const raw = Math.min(1, Math.sqrt(sum / samples.length) * 5)
      smoothed = raw > smoothed ? raw : smoothed * 0.8 + raw * 0.2
      setLevel(Math.round(smoothed * 20) / 20) // a few steps: no re-render storm
    }, 100)
    return () => {
      clearInterval(timer)
      source.disconnect()
      void context.close().catch(() => {})
    }
  }, [track])

  return level
}
