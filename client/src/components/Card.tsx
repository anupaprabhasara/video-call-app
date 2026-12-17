import type { ReactNode } from 'react'

/** Centered panel used by every page except the call itself. */
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="page">
      <section className="card">
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  )
}

export function Loading() {
  return (
    <main className="page" aria-busy="true">
      <div className="spinner" role="status" aria-label="Loading" />
    </main>
  )
}
