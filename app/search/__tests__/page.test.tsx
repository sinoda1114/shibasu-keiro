import { fireEvent, render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SearchResultPage from '../page'

// 検索画面が API の missingProviders（有効な版が無く検索できなかった事業者）を利用者に伝えるか（#70 の続き）。
// API は fetch をモックし、URL の検索条件は next/navigation をモックして渡す
let searchParams = new URLSearchParams()
const push = vi.fn()
vi.mock('next/navigation', () => ({
  useSearchParams: () => searchParams,
  useRouter: () => ({ push }),
}))

const TRIP = {
  tripId: 'T1',
  routeId: '8系統',
  headsign: '高島町',
  departureStopName: '横浜駅前',
  arrivalStopName: '高島町',
  departureTime: '08:00',
  arrivalTime: '08:20',
  departureSeconds: 8 * 3600,
  arrivalSeconds: 8 * 3600 + 20 * 60,
  providerId: 'yokohama_city_bus',
  providerDisplayName: '横浜市営バス',
}

const NOTICE = '相鉄バスの時刻表データを準備中のため、相鉄バスの便は表示していません。'

function mockApi(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })))
}

function renderPage(query: string) {
  searchParams = new URLSearchParams(query)
  return render(<MantineProvider><SearchResultPage /></MantineProvider>)
}

beforeEach(() => {
  localStorage.clear()
  push.mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('検索画面: 時刻表データが無い事業者の注意書き', () => {
  it('結果が空で一部の事業者のデータが無いとき、注意書きを出し、「直通バスはありません」を検索できた事業者に限って書く', async () => {
    mockApi({ success: true, data: [], date: '20260924', sotetsuStopsExist: false, missingProviders: ['sotetsu_bus'] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama')

    expect(await screen.findByText(NOTICE)).toBeInTheDocument()
    expect(screen.getByText(/直通バスはありません（横浜市営バスのデータで検索）/)).toBeInTheDocument()
    expect(screen.queryByText(/横浜市営バス・相鉄バスのデータで検索/)).not.toBeInTheDocument()
  })

  it('結果があっても一部の事業者のデータが無ければ注意書きを出す', async () => {
    mockApi({ success: true, data: [TRIP], date: '20260924', sotetsuStopsExist: false, missingProviders: ['sotetsu_bus'] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama&time=00:00&timeMode=depart')

    expect(await screen.findByText(NOTICE)).toBeInTheDocument()
    expect(screen.getByText('次に乗れるバス')).toBeInTheDocument()
  })

  it('データの欠けが無ければ注意書きを出さない', async () => {
    mockApi({ success: true, data: [], date: '20260924', sotetsuStopsExist: false, missingProviders: [] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama')

    expect(await screen.findByText(/直通バスはありません（横浜市営バス・相鉄バスのデータで検索）/)).toBeInTheDocument()
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
  })

  it('近くから探すでも、一部の事業者のデータが無ければ注意書きを出す', async () => {
    mockApi({ success: true, data: [], date: '20260924', missingProviders: ['sotetsu_bus'] })
    renderPage('lat=35.4667&lon=139.6223&to=高島町&area=yokohama')

    expect(await screen.findByText(NOTICE)).toBeInTheDocument()
    expect(screen.getByText('近くにバス停が見つかりませんでした')).toBeInTheDocument()
  })

  it('近くから探すで結果が空かつ一部の事業者のデータが無いとき、「直通便がありません」を検索できた事業者に限って書く', async () => {
    mockApi({ success: true, data: [], date: '20260924', missingProviders: ['sotetsu_bus'] })
    renderPage('lat=35.4667&lon=139.6223&to=高島町&area=yokohama')

    expect(await screen.findByText(/500m以内に高島町への直通便がありません（横浜市営バスのデータで検索）/)).toBeInTheDocument()
  })

  it('近くから探すで欠けが無ければ、「直通便がありません」の文言はこれまでどおり', async () => {
    mockApi({ success: true, data: [], date: '20260924', missingProviders: [] })
    renderPage('lat=35.4667&lon=139.6223&to=高島町&area=yokohama')

    expect(await screen.findByText('現在地から500m以内に高島町への直通便がありません。ダイヤ区分や時刻を変えてお試しください。')).toBeInTheDocument()
  })
})

function at(h: number, m = 0) {
  return h * 3600 + m * 60
}

function trip(tripId: string, departure: [number, number], arrival: [number, number]) {
  const label = ([h, m]: [number, number]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return {
    ...TRIP,
    tripId,
    departureTime: label(departure),
    arrivalTime: label(arrival),
    departureSeconds: at(...departure),
    arrivalSeconds: at(...arrival),
  }
}

function fixClock(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(iso))
}

describe('検索画面: 近くから探すの時刻指定', () => {
  const stops = [{ stopName: '横浜駅前', distanceM: 100, trips: [trip('A', [7, 0], [7, 20]), trip('B', [8, 0], [8, 20]), trip('C', [9, 0], [9, 20])] }]
  const nearby = 'lat=35.4667&lon=139.6223&to=高島町&area=yokohama&dayType=weekday'

  // 今の時刻（12:00）より前の時刻を指定しても、指定した時刻で絞り込む
  beforeEach(() => fixClock('2026-10-13T12:00:00+09:00'))

  it('出発時刻を指定したら、その時刻以降の便を出す', async () => {
    mockApi({ success: true, data: stops })
    renderPage(`${nearby}&time=07:30&timeMode=depart`)
    expect(await screen.findByText('08:00')).toBeInTheDocument()
    expect(screen.getByText('09:00')).toBeInTheDocument()
    expect(screen.queryByText('07:00')).not.toBeInTheDocument()
  })

  it('到着時刻を指定したら、間に合う便だけを遅い順に出す', async () => {
    mockApi({ success: true, data: stops })
    renderPage(`${nearby}&time=08:30&timeMode=arrive`)
    await screen.findByText('08:00')
    expect(screen.getAllByText(/^0[789]:00$/).map((e) => e.textContent)).toEqual(['08:00', '07:00'])
  })

  it('指定した時刻に合う便が無ければ、空の画面にせず知らせる', async () => {
    mockApi({ success: true, data: stops })
    renderPage(`${nearby}&time=10:00&timeMode=depart`)
    expect(await screen.findByText(/指定の時刻に合う便がありません/)).toBeInTheDocument()
  })
})

describe('検索画面: 終バスを過ぎた時刻の案内', () => {
  it('今日の終バスがまだ出ていなければ「終了しました」と書かない', async () => {
    fixClock('2026-10-13T12:00:00+09:00')
    mockApi({ success: true, data: [trip('A', [22, 0], [22, 20])] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama&dayType=weekday&time=23:00&timeMode=depart')
    expect(await screen.findByText(/最終便は 22:00 発です/)).toBeInTheDocument()
    expect(screen.queryByText('本日の運行は終了しました')).not.toBeInTheDocument()
  })
})

describe('検索画面: 事業者ごとの案内', () => {
  it('有効期間が過ぎた事業者を知らせ、「直通バスはありません」の根拠に含めない', async () => {
    mockApi({ success: true, data: [], missingProviders: [], expiredProviders: ['sotetsu_bus'] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama')
    expect(await screen.findByText('一部の時刻表データの有効期間が過ぎています')).toBeInTheDocument()
    expect(screen.getByText(/直通バスはありません（横浜市営バスのデータで検索）/)).toBeInTheDocument()
  })

  it('時刻表へは、見つかった便の事業者で移動する', async () => {
    mockApi({ success: true, data: [{ ...TRIP, providerId: 'sotetsu_bus', providerDisplayName: '相鉄バス' }] })
    renderPage('from=横浜駅西口&to=梅の木&area=yokohama')
    await screen.findByText('次に乗れるバス')
    fireEvent.click(screen.getByRole('button', { name: '横浜駅西口の時刻表を見る' }))
    expect(new URL(push.mock.calls[0][0], 'http://localhost').searchParams.get('provider')).toBe('sotetsu_bus')
  })

  it('時刻表へは、指定の時刻で除いた便ではなく、表示中の便の事業者と方面で移動する', async () => {
    mockApi({ success: true, data: [
      { ...TRIP, departureSeconds: 7 * 3600, headsign: '梅の木', providerId: 'sotetsu_bus', providerDisplayName: '相鉄バス' },
      TRIP,
    ] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama&time=07:30&timeMode=depart')
    await screen.findByText('次に乗れるバス')
    fireEvent.click(screen.getByRole('button', { name: '横浜駅前の時刻表を見る' }))
    const params = new URL(push.mock.calls[0][0], 'http://localhost').searchParams
    expect([params.get('provider'), params.get('headsign')]).toEqual(['yokohama_city_bus', '高島町'])
  })

  it('期限切れの事業者の深夜便を、その日の終バスとして案内しない', async () => {
    mockApi({ success: true, data: [{ ...TRIP, departureTime: '00:30', departureSeconds: 1800 }], missingProviders: [], expiredProviders: ['yokohama_city_bus'] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama&time=08:00&timeMode=depart')
    expect(await screen.findByText('この時間帯に運行するバスはありません')).toBeInTheDocument()
    expect(screen.queryByText(/最終便/)).not.toBeInTheDocument()
  })

  it('行き先が無い便に「行き」だけを出さない', async () => {
    mockApi({ success: true, data: [{ ...TRIP, headsign: null }] })
    renderPage('from=横浜駅前&to=高島町&area=yokohama')
    await screen.findByText('次に乗れるバス')
    expect(screen.queryByText('行き')).not.toBeInTheDocument()
  })
})
