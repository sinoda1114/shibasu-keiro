'use client'

import { useSearchParams, useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import {
  Container,
  Stack,
  Title,
  Text,
  Group,
  Button,
  Divider,
  Badge,
  Alert,
  Loader,
  Center,
  rem,
} from '@mantine/core'
import { IconAlertCircle, IconBus, IconStar, IconClock, IconMapPin, IconExternalLink } from '@tabler/icons-react'
import { addFavorite, removeFavorite, getFavorites } from '@/lib/favorites/local-storage'
import { notifyFavoriteUnsaved } from '@/components/favorites/notify-favorite-unsaved'
import { getAreaConfig, providerIdToDisplayName } from '@/lib/providers/providers'
import { SearchResultCard } from '@/components/search/SearchResultCard'
import { NearbyResultGroup } from '@/components/search/NearbyResultGroup'
import { Suspense } from 'react'
import type { NearbyStop } from '@/app/api/routes/nearby/route'
import { useIsHydrated } from '@/lib/use-is-hydrated'
import { formatJstYYYYMMDD, getSecondsSinceJstDate, getServiceDate, isDayType, type DayType } from '@/lib/jst'

interface DirectRouteResult {
  tripId: string
  routeId: string
  headsign: string | null
  departureStopName: string
  arrivalStopName: string
  departureTime: string
  arrivalTime: string
  departureSeconds: number
  arrivalSeconds: number
  providerId: string
  providerDisplayName: string
}

const DAY_TYPE_LABELS: Record<DayType, string> = {
  weekday: '平日',
  saturday: '土曜',
  holiday: '休日',
}

function timeToSeconds(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 3600 + m * 60
}

function calcMinutesUntil(depSec: number, nowSec: number | null): number | null {
  if (nowSec === null) return null
  const diff = Math.floor((depSec - nowSec) / 60)
  return diff >= 0 ? diff : null
}

/** 検索条件の時刻に合う便を、乗る候補の順に返す（到着指定では遅く着く便から） */
function filterByTime<T extends { departureSeconds: number; arrivalSeconds: number }>(
  trips: T[],
  timeSeconds: number,
  isArriveMode: boolean
): T[] {
  return isArriveMode
    ? trips.filter((r) => r.arrivalSeconds <= timeSeconds).reverse()
    : trips.filter((r) => r.departureSeconds >= timeSeconds)
}

function calcRideMinutes(depSec: number, arrSec: number): number {
  return Math.round((arrSec - depSec) / 60)
}

interface SearchResponse {
  key: string
  /** API に渡した日付（YYYYMMDD）。便の時刻はこの日の 0 時からの秒数で返る */
  date: string
  results: DirectRouteResult[]
  nearbyResults: NearbyStop[]
  sotetsuStopsExist: boolean
  /** 有効な GTFS の版が無く、API が検索できなかった事業者の ID */
  missingProviders: string[]
  /** 時刻表データの有効期間が過ぎていて、API が検索できなかった事業者の ID */
  expiredProviders: string[]
  error: string | null
}

function SearchResultContent() {
  const searchParams = useSearchParams()
  const router = useRouter()

  const from = searchParams.get('from') ?? ''
  const to = searchParams.get('to') ?? ''
  const lat = searchParams.get('lat')
  const lon = searchParams.get('lon')
  const isNearbyMode = !!(lat && lon)
  // 未知の値は平日として扱う。検索に使う日付とバッジの表示を同じ値で揃える
  const rawDayType = searchParams.get('dayType')
  const dayType: DayType = isDayType(rawDayType) ? rawDayType : 'weekday'
  const rawTime = searchParams.get('time') ?? ''
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime) ? rawTime : ''
  const timeMode = searchParams.get('timeMode') ?? 'now'
  const area = searchParams.get('area') ?? 'nagoya'
  const areaConfig = getAreaConfig(area)
  const firstProviderId = areaConfig.providerIds[0]

  // 応答は検索条件のキーと一緒に持ち、今の条件のものだけを使う。同じページのまま条件が変わっても、
  // 前の条件の結果やエラーを使わない（古い結果の社名でお気に入りを保存しない）。loading も
  // 「今の条件の応答があるか」で決まり、中断されたリクエスト（StrictMode の再実行や条件変更）は応答にならない
  const requestKey = JSON.stringify([from, to, lat, lon, isNearbyMode, dayType, area])
  const willFetch = isNearbyMode ? !!(lat && lon && to) : !!(from && to)
  const [response, setResponse] = useState<SearchResponse | null>(null)
  const current = response?.key === requestKey ? response : null
  const loading = willFetch && !current
  const results = current?.results ?? []
  const nearbyResults = current?.nearbyResults ?? []
  const sotetsuStopsExist = current?.sotetsuStopsExist ?? false
  const missingProviders = current?.missingProviders ?? []
  const expiredProviders = current?.expiredProviders ?? []
  const error = current?.error ?? null

  // お気に入り済みかどうかも区間のキーと一緒に持つ。区間が変われば保存領域から読み直す。
  // localStorage はサーバーに無いので、ハイドレーションが終わるまでは未登録として描く
  const isHydrated = useIsHydrated()
  const favoriteKey = JSON.stringify([from, to, area])
  const [favoritedOverride, setFavoritedOverride] = useState<{ key: string; value: boolean } | null>(null)
  const isFavorited = favoritedOverride?.key === favoriteKey
    ? favoritedOverride.value
    : isHydrated && getFavorites().some(f => f.fromStopName === from && f.toStopName === to && f.areaId === area)
  const setIsFavorited = (value: boolean) => setFavoritedOverride({ key: favoriteKey, value })

  useEffect(() => {
    const date = getServiceDate(dayType)
    const controller = new AbortController()
    const settle = (partial: Partial<Omit<SearchResponse, 'key' | 'date'>>) => {
      if (controller.signal.aborted) return
      setResponse({ key: requestKey, date, results: [], nearbyResults: [], sotetsuStopsExist: false, missingProviders: [], expiredProviders: [], error: null, ...partial })
    }
    const onNetworkError = (err: unknown) => {
      if (err instanceof Error && err.name !== 'AbortError') settle({ error: '通信エラーが発生しました' })
    }

    if (isNearbyMode && to) {
      fetch(
        `/api/routes/nearby?lat=${lat}&lon=${lon}&to=${encodeURIComponent(to)}&date=${date}&area=${encodeURIComponent(area)}`,
        { signal: controller.signal }
      )
        .then((r) => r.json())
        .then((json: { success: boolean; data?: NearbyStop[]; error?: string; missingProviders?: string[]; expiredProviders?: string[] }) => {
          if (json.success) settle({ nearbyResults: json.data ?? [], missingProviders: json.missingProviders ?? [], expiredProviders: json.expiredProviders ?? [] })
          else settle({ error: json.error ?? '検索に失敗しました' })
        })
        .catch(onNetworkError)
    } else if (from && to) {
      fetch(
        `/api/routes/direct?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${date}&area=${encodeURIComponent(area)}`,
        { signal: controller.signal }
      )
        .then((r) => r.json())
        .then((json: { success: boolean; data?: DirectRouteResult[]; error?: string; sotetsuStopsExist?: boolean; missingProviders?: string[]; expiredProviders?: string[] }) => {
          if (json.success) {
            settle({
              results: json.data ?? [],
              sotetsuStopsExist: json.sotetsuStopsExist ?? false,
              missingProviders: json.missingProviders ?? [],
              expiredProviders: json.expiredProviders ?? [],
            })
          } else {
            settle({ error: json.error ?? '検索に失敗しました' })
          }
        })
        .catch(onNetworkError)
    }

    return () => controller.abort()
  }, [from, to, lat, lon, isNearbyMode, dayType, area, requestKey])

  const date = current?.date ?? getServiceDate(dayType)
  // 今日の便のときだけ「あと何分」を出す
  const nowSec = date === formatJstYYYYMMDD() ? getSecondsSinceJstDate(date) : null

  const timeSeconds = timeToSeconds(time || '00:00')
  const isArriveMode = timeMode === 'arrive'
  const filtered = filterByTime(results, timeSeconds, isArriveMode)
  const nearbyStops = nearbyResults
    .map((s) => ({ ...s, trips: filterByTime(s.trips, timeSeconds, isArriveMode) }))
    .filter((s) => s.trips.length > 0)
  // 期限切れの事業者は前日の深夜便しか届かず、その日の終バスは分からない
  const lastResult = results.at(-1)
  const lastBus = !isArriveMode && lastResult && !expiredProviders.includes(lastResult.providerId) ? lastResult : null
  const isServiceOver = nowSec !== null && lastBus !== null && lastBus.departureSeconds < nowSec
  const [nextBus, ...restBuses] = filtered
  const otherBuses = restBuses.slice(0, 4)
  // データが無く検索できなかった事業者は「直通バスはありません」の根拠に含めない
  const missingProviderNames = missingProviders.map(providerIdToDisplayName).join('・')
  const expiredProviderNames = expiredProviders.map(providerIdToDisplayName).join('・')
  const searchedProviderNames = areaConfig.providerIds
    .filter((id) => !missingProviders.includes(id) && !expiredProviders.includes(id))
    .map(providerIdToDisplayName)
    .join('・')

  return (
    <Container size="sm" py="md" px="md">
      <Stack gap="md">
        {/* 検索条件の概要 */}
        <Stack gap={8}>
          <Group gap="xs" align="center" justify="space-between" wrap="nowrap">
            <Group gap="xs" align="center" style={{ minWidth: 0 }}>
              {isNearbyMode
                ? <IconMapPin size={rem(18)} color="var(--mantine-color-blue-6)" stroke={1.5} style={{ flexShrink: 0 }} />
                : <IconBus size={rem(18)} color="var(--mantine-color-blue-6)" stroke={1.5} style={{ flexShrink: 0 }} />
              }
              <Title order={2} size="h4" fw={800} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {isNearbyMode ? `現在地 → ${to}` : `${from} → ${to}`}
              </Title>
            </Group>
            {!isNearbyMode && (
              <Button
                variant={isFavorited ? 'filled' : 'outline'}
                color="yellow"
                size="sm"
                radius="md"
                leftSection={<IconStar size={rem(15)} fill={isFavorited ? 'currentColor' : 'none'} />}
                aria-label={isFavorited ? 'お気に入りを解除' : 'お気に入りに追加'}
                // 結果が届く前やエラーのときは実際の運行事業者が分からず、エリア既定の社名で保存されてしまう
                disabled={(loading || !!error) && !isFavorited}
                onClick={() => {
                  if (isFavorited) {
                    const target = getFavorites().find(f => f.fromStopName === from && f.toStopName === to && f.areaId === area)
                    const removed = target ? removeFavorite(target.id) : true
                    if (removed) setIsFavorited(false)
                    else notifyFavoriteUnsaved()
                  } else {
                    const providerCounts = new Map<string, number>()
                    for (const r of results) {
                      providerCounts.set(r.providerDisplayName, (providerCounts.get(r.providerDisplayName) ?? 0) + 1)
                    }
                    const topProvider = [...providerCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
                    const providerLabel = topProvider ?? providerIdToDisplayName(firstProviderId)
                    if (addFavorite(from, to, area, providerLabel)) setIsFavorited(true)
                    else notifyFavoriteUnsaved()
                  }
                }}
                style={{ flexShrink: 0 }}
              >
                {isFavorited ? 'お気に入り済み' : 'お気に入りに追加'}
              </Button>
            )}
          </Group>
          <Group gap="xs">
            <Badge variant="light" color="gray" size="sm" radius="sm">
              {DAY_TYPE_LABELS[dayType]}
            </Badge>
            {time && (
              <Badge variant="light" color="gray" size="sm" radius="sm">
                {isArriveMode ? `${time} までに到着` : `${time} 以降に出発`}
              </Badge>
            )}
          </Group>
          {!isNearbyMode && from && (
            <Button
              variant="light"
              color="blue"
              size="sm"
              radius="md"
              leftSection={<IconClock size={rem(16)} stroke={1.5} />}
              onClick={() => {
                const shownBus = nextBus ?? results[0]
                const params = new URLSearchParams({ stopName: from, provider: shownBus?.providerId ?? firstProviderId })
                if (shownBus?.headsign) params.set('headsign', shownBus.headsign)
                router.push(`/timetable?${params}`)
              }}
              style={{ alignSelf: 'flex-start' }}
            >
              {from}の時刻表を見る
            </Button>
          )}
        </Stack>

        {/* ローディング */}
        {loading && (
          <Center py="xl">
            <Loader size="md" />
          </Center>
        )}

        {/* エラー */}
        {!loading && error && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="エラーが発生しました"
            color="red"
            radius="md"
          >
            {error}
          </Alert>
        )}

        {/* 一部の事業者の時刻表データが無い（結果の有無にかかわらず、その事業者の便を表示していないことを伝える） */}
        {!loading && !error && missingProviders.length > 0 && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="一部の時刻表データを準備中です"
            color="yellow"
            radius="md"
          >
            {missingProviderNames}の時刻表データを準備中のため、{missingProviderNames}の便は表示していません。
          </Alert>
        )}

        {!loading && !error && expiredProviders.length > 0 && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="一部の時刻表データの有効期間が過ぎています"
            color="yellow"
            radius="md"
          >
            {expiredProviderNames}の時刻表データは更新待ちのため、前日から続く深夜便を除き、{expiredProviderNames}の便は表示していません。
          </Alert>
        )}

        {/* 近くから探す — 結果 */}
        {!loading && !error && isNearbyMode && nearbyResults.length > 0 && nearbyStops.length === 0 && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="この時間帯に運行するバスはありません"
            color="orange"
            radius="md"
          >
            近くのバス停から{to}への直通便はありますが、指定の時刻に合う便がありません。ダイヤ区分や時刻を変えてお試しください。
          </Alert>
        )}
        {!loading && !error && isNearbyMode && nearbyResults.length === 0 && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="近くにバス停が見つかりませんでした"
            color="orange"
            radius="md"
          >
            {missingProviders.length + expiredProviders.length > 0
              ? `現在地から500m以内に${to}への直通便がありません（${searchedProviderNames}のデータで検索）。ダイヤ区分や時刻を変えてお試しください。`
              : `現在地から500m以内に${to}への直通便がありません。ダイヤ区分や時刻を変えてお試しください。`}
          </Alert>
        )}
        {!loading && !error && isNearbyMode && nearbyStops.length > 0 && (
          <Stack gap="lg">
            <Text size="sm" c="dimmed">
              近くのバス停から {to} への直通便
            </Text>
            {nearbyStops.map((s) => (
              <NearbyResultGroup
                key={s.stopName}
                stopName={s.stopName}
                distanceM={s.distanceM}
                trips={s.trips}
                toStopName={to}
                date={date}
                currentSeconds={nowSec}
              />
            ))}
          </Stack>
        )}

        {/* 通常検索 — 結果なし（相鉄バスのバス停は存在するが直通便なし／データ未収録） */}
        {!loading && !error && !isNearbyMode && results.length === 0 && sotetsuStopsExist && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="直通バスが見つかりませんでした"
            color="red"
            radius="md"
          >
            <Text size="sm">
              相鉄バスのバス停は存在しますが、データ未収録の可能性があります。
              <br />
              公式サイトで経路のご確認をお願いします。{' '}
              <Button
                component="a"
                href="https://www.sotetsu.co.jp/bus/"
                target="_blank"
                rel="noopener noreferrer"
                variant="subtle"
                color="red"
                size="xs"
                rightSection={<IconExternalLink size={rem(12)} />}
                px={0}
              >
                相鉄バス公式サイト
              </Button>
            </Text>
          </Alert>
        )}

        {/* 通常検索 — 結果なし（バス停名が見つからない／経路なし） */}
        {!loading && !error && !isNearbyMode && results.length === 0 && !sotetsuStopsExist && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title="直通バスが見つかりませんでした"
            color="red"
            radius="md"
          >
            <Text size="sm">
              {from} から {to} への直通バスはありません（{searchedProviderNames}のデータで検索）。バス停名を確認するか、別の停留所名をお試しください。
            </Text>
          </Alert>
        )}

        {/* 通常検索 — 結果なし（時間帯に便がない） */}
        {!loading && !error && !isNearbyMode && results.length > 0 && filtered.length === 0 && (
          <Alert
            icon={<IconAlertCircle size={rem(16)} />}
            title={
              isServiceOver
                ? '本日の運行は終了しました'
                : 'この時間帯に運行するバスはありません'
            }
            color={isServiceOver ? 'gray' : 'orange'}
            radius="md"
          >
            {isArriveMode
              ? '指定時刻までに到着できるバスはありません。ダイヤ区分や時刻を変えてお試しください。'
              : isServiceOver
                ? `この路線の最終便（${lastBus!.departureTime} 発）はすでに終了しています。`
                : lastBus
                  ? `指定の時刻より後の便はありません。この路線の最終便は ${lastBus.departureTime} 発です。`
                  : '指定の時刻に合う便が見つかりませんでした。'}
          </Alert>
        )}

        {/* 通常検索 — 次のバス（強調表示） */}
        {!loading && !error && !isNearbyMode && nextBus && (
          <Stack gap="xs">
            <Text size="sm" fw={700} c="blue.7">
              {isArriveMode ? '最後に乗れるバス' : '次に乗れるバス'}
            </Text>
            <SearchResultCard
              routeShortName={nextBus.routeId}
              headsign={nextBus.headsign ?? ''}
              departureTime={nextBus.departureTime}
              arrivalTime={nextBus.arrivalTime}
              minutesUntil={timeMode === 'now' ? calcMinutesUntil(nextBus.departureSeconds, nowSec) : null}
              rideMinutes={calcRideMinutes(nextBus.departureSeconds, nextBus.arrivalSeconds)}
              isNext
              tripId={nextBus.tripId}
              fromStopName={from}
              toStopName={to}
              date={date}
              departureSeconds={nextBus.departureSeconds}
              provider={nextBus.providerId}
              providerDisplayName={nextBus.providerDisplayName}
            />
          </Stack>
        )}

        {/* 通常検索 — 2本目以降の候補 */}
        {!loading && !error && !isNearbyMode && otherBuses.length > 0 && (
          <Stack gap="xs">
            <Text size="sm" fw={600} c="gray.7">
              {isArriveMode ? 'その前のバス' : 'その後のバス'}
            </Text>
            <Stack gap="xs">
              {otherBuses.map((bus) => (
                <SearchResultCard
                  key={`${bus.tripId}-${bus.departureSeconds}`}
                  routeShortName={bus.routeId}
                  headsign={bus.headsign ?? ''}
                  departureTime={bus.departureTime}
                  arrivalTime={bus.arrivalTime}
                  minutesUntil={timeMode === 'now' ? calcMinutesUntil(bus.departureSeconds, nowSec) : null}
                  rideMinutes={calcRideMinutes(bus.departureSeconds, bus.arrivalSeconds)}
                  tripId={bus.tripId}
                  fromStopName={from}
                  toStopName={to}
                  date={date}
                  departureSeconds={bus.departureSeconds}
                  provider={bus.providerId}
                  providerDisplayName={bus.providerDisplayName}
                />
              ))}
            </Stack>
          </Stack>
        )}

        {/* 通常検索 — 終バス */}
        {!loading && !error && !isNearbyMode && lastBus && (
          <>
            <Divider label="終バス" labelPosition="left" c="dimmed" />
            <SearchResultCard
              routeShortName={lastBus.routeId}
              headsign={lastBus.headsign ?? ''}
              departureTime={lastBus.departureTime}
              arrivalTime={lastBus.arrivalTime}
              minutesUntil={null}
              rideMinutes={calcRideMinutes(lastBus.departureSeconds, lastBus.arrivalSeconds)}
              isLast
              tripId={lastBus.tripId}
              fromStopName={from}
              toStopName={to}
              date={date}
              departureSeconds={lastBus.departureSeconds}
              provider={lastBus.providerId}
              providerDisplayName={lastBus.providerDisplayName}
            />
          </>
        )}
      </Stack>
    </Container>
  )
}

export default function SearchResultPage() {
  return (
    <Suspense
      fallback={
        <Container size="sm" py="md" px="md">
          <Text c="dimmed">読み込み中...</Text>
        </Container>
      }
    >
      <SearchResultContent />
    </Suspense>
  )
}
