import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockApi } from '../test/mockApi.ts'
import { HomePage } from './HomePage.tsx'

function renderHome() {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/call" element={<p>call page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HomePage', () => {
  it('shows the login form when the site is free', async () => {
    mockApi({ 'GET /api/session': { body: { role: null, hostSlotFree: true } } })
    renderHome()
    expect(await screen.findByLabelText('Password')).toBeInTheDocument()
  })

  it('shows capacity full when someone else is the host', async () => {
    mockApi({ 'GET /api/session': { body: { role: null, hostSlotFree: false } } })
    renderHome()
    expect(await screen.findByRole('heading', { name: 'Capacity full' })).toBeInTheDocument()
  })

  it('goes straight to the call when already in it', async () => {
    mockApi({ 'GET /api/session': { body: { role: 'host', hostSlotFree: false } } })
    renderHome()
    expect(await screen.findByText('call page')).toBeInTheDocument()
  })

  it('logs in, keeps the session token, and opens the call', async () => {
    const { calls } = mockApi({
      'GET /api/session': { body: { role: null, hostSlotFree: true } },
      'POST /api/login': { body: { role: 'host', token: 'host-token' } },
    })
    renderHome()
    await userEvent.type(await screen.findByLabelText('Password'), 'secret')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByText('call page')).toBeInTheDocument()
    expect(calls).toContain('POST /api/login')
    expect(localStorage.getItem('vc_session')).toBe('host-token')
  })

  it('sends the stored token and forgets it once the call is over', async () => {
    localStorage.setItem('vc_session', 'old-token')
    const { requests } = mockApi({
      'GET /api/session': { body: { role: null, hostSlotFree: true } },
    })
    renderHome()
    expect(await screen.findByLabelText('Password')).toBeInTheDocument()
    expect(requests[0].authorization).toBe('Bearer old-token')
    expect(localStorage.getItem('vc_session')).toBeNull()
  })

  it('shows an error for a wrong password', async () => {
    mockApi({
      'GET /api/session': { body: { role: null, hostSlotFree: true } },
      'POST /api/login': { status: 401, body: { error: 'invalid_password' } },
    })
    renderHome()
    await userEvent.type(await screen.findByLabelText('Password'), 'nope')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong password.')
  })

  it('switches to capacity full if someone logged in first', async () => {
    mockApi({
      'GET /api/session': { body: { role: null, hostSlotFree: true } },
      'POST /api/login': { status: 409, body: { error: 'capacity_full' } },
    })
    renderHome()
    await userEvent.type(await screen.findByLabelText('Password'), 'secret')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await screen.findByRole('heading', { name: 'Capacity full' })).toBeInTheDocument()
  })
})
