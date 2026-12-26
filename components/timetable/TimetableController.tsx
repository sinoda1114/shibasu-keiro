'use client'

import { useEffect, useReducer, useState } from 'react'
import { Stack, Title, SegmentedControl, Select, Text, Loader, Center, Alert } from '@mantine/core'
import { IconAlertCircle } from '@tabler/icons-react'
import { TimetableView, type TimetableEntry } from './TimetableView'
import type { TimetableDirection } from '@/app/api/timetable/route'
import { useIsHydrated } from '@/lib/use-is-hydrated'
import {
  formatJstYYYYMMDD,
  formatServiceDateLabel,
  getJstDayType,
  getJstTime,
  getServiceDate,
  type DayType,
} from '@/lib/jst'

const DAY_TYPE_OPTIONS = [
  { label: '平日', value: 'weekday' },
  { label: <Text size="sm" fw={600} c="blue.7" component="span">土曜</Text>, value: 'saturday' },
  { label: <Text size="sm" fw={600} c="red.7" component="span">休日</Text>, value: 'holiday' },
]

interface TimetableControllerProps {
  stopName: string
  provider: string
  initialHeadsign?: string
}

type FetchState = {
  // API に渡した日付（YYYYMMDD）。表示もこの値から出し、引いた日付と食い違わないようにする
  date: string | null
  loading: boolean
  error: string | null
  /** GTFS の有効期間が過ぎていて、前日の深夜便だけを出しているか */
  expired: boolean
  directions: TimetableDirection[]
  directionIndex: string
}

type FetchAction =
  | { type: 'FETCH_START'; date: string }
  | { type: 'FETCH_SUCCESS'; directions: TimetableDirection[]; expired: boolean; initialHeadsign?: string }
  | { type: 'FETCH_ERROR'; message: string }
  | { type: 'SET_DIRECTION'; index: string }

const initialFetchState: FetchState = {
  date: null,
  loading: true,
  error: null,
  expired: false,
  directions: [],
  directionIndex: '0',
}

function fetchReducer(state: FetchState, action: FetchAction): FetchState {
  switch (action.type) {
    case 'FETCH_START':
      return { ...initialFetchState, date: action.date }
    case 'FETCH_SUCCESS': {
      const matched = action.initialHeadsign
        ? action.directions.findIndex((d) => d.headsign === action.initialHeadsign)
        : -1
      return { ...state, loading: false, error: null, expired: action.expired, directions: action.directions, directionIndex: matched >= 0 ? String(matched) : '0' }
    }
    case 'FETCH_ERROR':
      return { ...state, loading: false, error: action.message }
    case 'SET_DIRECTION':
      return { ...state, directionIndex: action.index }
  }
}

const MINUTE_MS = 60 * 1000
// この時刻までは、前日の運行日の深夜便（24 時以降の便）がまだ走っている
const LATE_NIGHT_END_HOUR = 4

interface Clock {
  today: string
  dayType: DayType
  time: { hour: number; minute: number }
}

function readClock(now: Date): Clock {
  return { today: formatJstYYYYMMDD(now), dayType: getJstDayType(now), time: getJstTime(now) }
}

function isSameMinute(a: Clock, b: Clock): boolean {
  return a.today === b.today && a.time.hour === b.time.hour && a.time.minute === b.time.minute
}

export function TimetableController({ stopName, provider, initialHeadsign }: TimetableControllerProps) {
  const isHydrated = useIsHydrated()
  // 今日（JST）と、今日の曜日区分・現在時刻。1 分ごとに 3 つをまとめて更新する
  const [clock, setClock] = useState(() => readClock(new Date()))
  // 利用者が選んだ区分。選んでいなければ今日の区分に従い、日付をまたいだら選び直す
  const [chosenDayType, setChosenDayType] = useState<DayType | null>(null)
  const dayType = chosenDayType ?? clock.dayType
  const currentTime = clock.time
  // 今日の時刻表を 0 時過ぎに見ているときは、前日の深夜便も出す
  const withLateNight = dayType === clock.dayType && currentTime.hour < LATE_NIGHT_END_HOUR
  const [{ date, loading, error, expired, directions, directionIndex }, dispatch] = useReducer(
    fetchReducer,
    initialFetchState,
  )

  // ページを開いたままでも次の便の強調を今の時刻に合わせ、日付をまたいだら翌日の日付で引き直す。
  // タイマーに加え、バックグラウンドでタイマーが止まる端末のためにタブが再び表示されたときも確かめる
  useEffect(() => {
    const sync = () => {
      const next = readClock(new Date())
      setClock((prev) => (isSameMinute(prev, next) ? prev : next))
    }
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      timer = setTimeout(() => {
        sync()
        schedule()
      }, MINUTE_MS - (Date.now() % MINUTE_MS))
    }
    schedule()
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') sync()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  useEffect(() => {
    // 検索と同じく、選んだ曜日区分を日付に直して渡す（API は日付で運行日を引き、祝日・年末年始の例外を反映する）。
    // 今日の日付はサーバーとブラウザで食い違いうるので、描画中ではなくここで決める
    const serviceDate = getServiceDate(dayType)
    dispatch({ type: 'FETCH_START', date: serviceDate })

    // 区分を切り替えたら前の要求は中断し、遅れて届いた応答で今の日付の表示を上書きしない
    const controller = new AbortController()
    const params = new URLSearchParams({ stopName, date: serviceDate, provider })
    if (withLateNight) params.set('lateNight', '1')
    fetch(`/api/timetable?${params}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json: { success: boolean; error?: string; data: TimetableDirection[]; expired?: boolean }) => {
        if (controller.signal.aborted) return
        if (!json.success) throw new Error(json.error ?? 'データ取得に失敗しました')
        dispatch({ type: 'FETCH_SUCCESS', directions: json.data, expired: json.expired ?? false, initialHeadsign })
      })
      .catch((e: unknown) => {
        // 中断による AbortError はエラーとして出さない
        if (controller.signal.aborted) return
        dispatch({
          type: 'FETCH_ERROR',
          message: e instanceof Error ? e.message : 'エラーが発生しました',
        })
      })
    return () => controller.abort()
    // clock.today は日付をまたいだら getServiceDate を計算し直すためだけに依存に入れる
  }, [stopName, dayType, provider, clock.today, withLateNight, initialHeadsign])

  const selectedDirection = directions[Number(directionIndex)] ?? directions[0]
  const directionOptions = directions.map((d, i) => ({ label: d.headsign, value: String(i) }))
  const entries: TimetableEntry[] = selectedDirection?.entries ?? []
  const dateLabel = date ? formatServiceDateLabel(date) : null

  return (
    <Stack gap="md">
      <Title order={2} size="h3">
        {stopName}
      </Title>

      <SegmentedControl
        fullWidth
        data={DAY_TYPE_OPTIONS}
        // 今日の曜日区分はサーバーとブラウザで食い違いうるので、ハイドレーション後に選択を出す
        value={isHydrated ? dayType : ''}
        onChange={(v) => setChosenDayType(v as DayType)}
      />

      {dateLabel && (
        <Text size="sm" c="dimmed" ta="center">
          {dateLabel}の運行{withLateNight && '（前日の深夜便を含む）'}
        </Text>
      )}

      {loading && (
        <Center py="xl">
          <Loader size="sm" />
        </Center>
      )}

      {!loading && error && (
        <Alert icon={<IconAlertCircle size={16} />} color="red" title="エラー">
          {error}
        </Alert>
      )}

      {!loading && !error && expired && (
        <Alert icon={<IconAlertCircle size={16} />} color="yellow" title="時刻表データの有効期間が過ぎています">
          前日の深夜便だけを表示しています。この日のほかの便は、データの更新をお待ちください。
        </Alert>
      )}

      {!loading && !error && directions.length === 0 && (
        <Text c="dimmed" size="sm" ta="center" py="xl">
          {dateLabel ? `${dateLabel}は運行がありません` : 'この日は運行がありません'}
        </Text>
      )}

      {!loading && !error && directions.length > 0 && (
        <>
          {directionOptions.length > 1 && (
            <Select
              label="方面"
              data={directionOptions}
              value={directionIndex}
              onChange={(v) => dispatch({ type: 'SET_DIRECTION', index: v ?? '0' })}
              allowDeselect={false}
            />
          )}
          <TimetableView
            entries={entries}
            lastDeparture={selectedDirection?.lastDeparture}
            currentTime={date === clock.today ? currentTime : undefined}
          />
        </>
      )}
    </Stack>
  )
}
