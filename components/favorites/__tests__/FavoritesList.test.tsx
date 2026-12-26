import { fireEvent, render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FavoritesList } from '../FavoritesList'

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

function openTimetable(areaId: string, providerDisplayName: string): URLSearchParams {
  localStorage.setItem('shibasu_keiro_favorites_v2', JSON.stringify([
    { id: '1', areaId, providerDisplayName, fromStopName: '横浜駅西口', toStopName: '梅の木', createdAt: '2026-01-01T00:00:00Z' },
  ]))
  render(<MantineProvider><FavoritesList /></MantineProvider>)
  fireEvent.click(screen.getByRole('button', { name: '時刻表を見る' }))
  return new URL(push.mock.calls[0][0], 'http://localhost').searchParams
}

describe('お気に入りの時刻表', () => {
  beforeEach(() => push.mockClear())

  it('保存した会社の時刻表を開く', () => {
    const params = openTimetable('yokohama', '相鉄バス')
    expect(params.get('stopName')).toBe('横浜駅西口')
    expect(params.get('provider')).toBe('sotetsu_bus')
  })

  it('会社名が分からなければ、エリアの既定の会社で開く', () => {
    expect(openTimetable('yokohama', '古い社名').get('provider')).toBe('yokohama_city_bus')
  })
})
