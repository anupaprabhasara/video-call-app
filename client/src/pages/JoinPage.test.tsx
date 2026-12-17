import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockApi } from '../test/mockApi.ts'
import { JoinPage } from './JoinPage.tsx'

function renderJoin(token = 'abc') {
  render(
    <MemoryRouter initialEntries={[`/join/${token}`]}>
      <Routes>
        <Route path="/join/:token" element={<JoinPage />} />
        <Route path="/call" element={<p>call page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

const visitor = { 'GET /api/session': { body: { role: null, hostSlotFree: false } } }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('JoinPage', () => {
  it('joins with a valid invite', async () => {
    mockApi({
      ...visitor,
      'GET /api/invite/abc': { body: { valid: true } },
      'POST /api/join': { body: { role: 'guest', token: 'guest-token' } },
    })
    renderJoin()
    await userEvent.click(await screen.findByRole('button', { name: 'Join call' }))
    expect(await screen.findByText('call page')).toBeInTheDocument()
    expect(localStorage.getItem('vc_session')).toBe('guest-token')
  })

  it('says capacity full when the link was already used', async () => {
    mockApi({
      ...visitor,
      'GET /api/invite/abc': { body: { valid: false, reason: 'capacity_full' } },
    })
    renderJoin()
    expect(await screen.findByRole('heading', { name: 'Capacity full' })).toBeInTheDocument()
  })

  it('explains an expired or unknown link', async () => {
    mockApi({
      ...visitor,
      'GET /api/invite/abc': { body: { valid: false, reason: 'invalid_invite' } },
    })
    renderJoin()
    expect(
      await screen.findByRole('heading', { name: 'Invite link not valid' }),
    ).toBeInTheDocument()
  })

  it('handles the link being used while the page was open', async () => {
    mockApi({
      ...visitor,
      'GET /api/invite/abc': { body: { valid: true } },
      'POST /api/join': { status: 409, body: { error: 'capacity_full' } },
    })
    renderJoin()
    await userEvent.click(await screen.findByRole('button', { name: 'Join call' }))
    expect(await screen.findByRole('heading', { name: 'Capacity full' })).toBeInTheDocument()
  })
})
