import { render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BusStopProgress } from '../BusStopProgress'

const stop = (stopName: string, hour: number, stopSequence: number) => ({
  stopName, stopSequence,
  arrivalTimeSeconds: hour * 3600, departureTimeSeconds: hour * 3600,
  arrivalTime: `${hour}:00`, departureTime: `${hour}:00`,
})

function renderAt(iso: string, date: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(iso))
  vi.stubGlobal('fetch', vi.fn(async () => ({
    json: async () => ({ success: true, data: [stop('栄', 8, 1), stop('中間', 9, 2), stop('大曽根', 10, 3)] }),
  })))
  render(
    <MantineProvider>
      <BusStopProgress tripId="T" fromStopName="栄" toStopName="大曽根" date={date} departureSeconds={8 * 3600} provider="nagoya_city_bus" />
    </MantineProvider>
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('検索した日を API の URL に入れる（ダイヤ改正の前後で CDN の応答を共有しない）', async () => {
  renderAt('2026-10-13T07:00:00+09:00', '20261013')
  await screen.findByText('中間')
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain('date=20261013')
})

describe('BusStopProgress のバスの位置', () => {
  it('今日の便は、今の時刻の位置を出す', async () => {
    renderAt('2026-10-13T09:30:00+09:00', '20261013')
    expect(await screen.findByText(/← 現在地/)).toBeInTheDocument()
  })

  it('別の日の便は、同じ時刻でも走行中として出さない', async () => {
    renderAt('2026-10-13T09:30:00+09:00', '20261017')
    expect(await screen.findByText('出発前')).toBeInTheDocument()
    expect(screen.queryByText(/← 現在地/)).not.toBeInTheDocument()
  })

  it('出発の 10 分前からは「まもなく出発」と出す', async () => {
    renderAt('2026-10-13T07:55:00+09:00', '20261013')
    expect(await screen.findByText('まもなく出発')).toBeInTheDocument()
  })
})
