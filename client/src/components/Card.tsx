import { type ReactNode, useEffect, useState } from 'react'
import { AppGlyph } from './Icons.tsx'

/** Centered panel used by every page except the call itself. */
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="page">
      <section className="card">
        <AppGlyph />
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  )
}

/** After this long, explain the wait: a sleeping server (e.g. Render free plan) is starting. */
const SLOW_MS = 4_000

export function Loading() {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(timer)
  }, [])

  return (
    <main className="page" aria-busy="true">
      <div className="loading">
        <div className="spinner" role="status" aria-label="Loading" />
        {slow && <p className="hint">Waking up the server. This can take up to a minute…</p>}
      </div>
    </main>
  )
}
