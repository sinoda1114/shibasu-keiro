import { createHash } from 'node:crypto'
import type { OdptBusroutePattern, OdptBusstopPole, OdptBusTimetable } from './types'

type Days = Record<'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday', number>

const days = (weekday: number, saturday: number, sunday: number): Days =>
  ({ monday: weekday, tuesday: weekday, wednesday: weekday, thursday: weekday, friday: weekday, saturday, sunday })

// 祝日は検索側で日曜として扱う（lib/providers の holidaysInCalendarDates: false）ので、休日ダイヤは日曜に割り当てる
const SERVICES: Record<string, Days> = {
  weekday: days(1, 0, 0),
  saturday: days(0, 1, 0),
  holiday: days(0, 0, 1),
  saturday_holiday: days(0, 1, 1),
}

const CALENDAR_TO_SERVICE: Record<string, string> = {
  'odpt.Calendar:Weekday': 'weekday',
  'odpt.Calendar:Saturday': 'saturday',
  'odpt.Calendar:Holiday': 'holiday',
  'odpt.Calendar:Sunday': 'holiday',
  'odpt.Calendar:SaturdayHoliday': 'saturday_holiday',
}

const DAY_SECONDS = 24 * 60 * 60
// これより早い時刻に始まる便は、前の日の深夜便とみなす
const SERVICE_DAY_START_SECONDS = 3 * 60 * 60

export interface OdptFeed {
  stops: { stopId: string; stopName: string; stopLat: number | null; stopLon: number | null }[]
  routes: { routeId: string; routeShortName: string }[]
  services: ({ serviceId: string } & Days)[]
  trips: { tripId: string; routeId: string; serviceId: string; tripHeadsign: string | null; directionId: number }[]
  stopTimes: {
    tripId: string
    stopId: string
    arrivalTimeSeconds: number | null
    departureTimeSeconds: number | null
    stopSequence: number
  }[]
  /** 走る曜日が分からず、取り込まなかった便の数（ODPT の曜日区分ごと） */
  skippedCalendars: Record<string, number>
}

function toSeconds(hhmm: string | undefined): number | null {
  if (!hhmm) return null
  const [h, m] = hhmm.split(':').map(Number)
  return h * 3600 + m * 60
}

function routeShortName(dcTitle: string | undefined, routeId: string): string {
  return dcTitle?.split(' ')[0] || (routeId.split('.').at(-1) ?? routeId)
}

// ODPT は 0 時を過ぎた時刻を 00:10 のように書く。GTFS と同じく、運行日の 24 時以降（24:10）に直す
function convertStopTimes(timetable: OdptBusTimetable): OdptFeed['stopTimes'] {
  let previous: number | null = null
  const adjust = (seconds: number | null) => {
    if (seconds === null) return null
    // 数分の前後は元データの揺れなので、半日以上戻ったときだけ日付をまたいだとみなす
    const isNextDay = previous === null ? seconds < SERVICE_DAY_START_SECONDS : previous - seconds > DAY_SECONDS / 2
    previous = isNextDay ? seconds + DAY_SECONDS : seconds
    return previous
  }
  return timetable['odpt:busTimetableObject']
    .toSorted((a, b) => a['odpt:index'] - b['odpt:index'])
    .map((o) => ({
      tripId: timetable['owl:sameAs'],
      stopId: o['odpt:busstopPole'],
      arrivalTimeSeconds: adjust(toSeconds(o['odpt:arrivalTime'])),
      departureTimeSeconds: adjust(toSeconds(o['odpt:departureTime'])),
      stopSequence: o['odpt:index'],
    }))
}

/** ODPT の応答を GTFS の形に直す。応答の並び順が変わっても同じ結果になるよう、ID の順に並べる */
export function convertOdpt(
  poles: readonly OdptBusstopPole[],
  patterns: readonly OdptBusroutePattern[],
  timetables: readonly OdptBusTimetable[]
): OdptFeed {
  const patternById = new Map(patterns.map((p) => [p['owl:sameAs'], p]))
  const routes = new Map<string, string>()
  const usedServices = new Set<string>()
  const feed: OdptFeed = {
    stops: poles
      .map((p) => ({ stopId: p['owl:sameAs'], stopName: p['dc:title'], stopLat: p['geo:lat'] ?? null, stopLon: p['geo:long'] ?? null }))
      .toSorted((a, b) => (a.stopId < b.stopId ? -1 : 1)),
    routes: [],
    services: [],
    trips: [],
    stopTimes: [],
    skippedCalendars: {},
  }

  for (const timetable of timetables.toSorted((a, b) => (a['owl:sameAs'] < b['owl:sameAs'] ? -1 : 1))) {
    const pattern = patternById.get(timetable['odpt:busroutePattern'])
    if (!pattern) continue
    const calendar = timetable['odpt:calendar']
    const serviceId = CALENDAR_TO_SERVICE[calendar]
    if (!serviceId) {
      feed.skippedCalendars[calendar] = (feed.skippedCalendars[calendar] ?? 0) + 1
      continue
    }
    usedServices.add(serviceId)
    const routeId = pattern['odpt:busroute']
    if (!routes.has(routeId)) routes.set(routeId, routeShortName(timetable['dc:title'], routeId))
    feed.trips.push({
      tripId: timetable['owl:sameAs'],
      routeId,
      serviceId,
      tripHeadsign: timetable['odpt:busTimetableObject'].find((o) => o['odpt:destinationSign'])?.['odpt:destinationSign'] ?? null,
      directionId: parseInt(pattern['odpt:direction']) || 0,
    })
    feed.stopTimes.push(...convertStopTimes(timetable))
  }

  feed.routes = [...routes].map(([routeId, name]) => ({ routeId, routeShortName: name }))
  feed.services = Object.entries(SERVICES)
    .filter(([serviceId]) => usedServices.has(serviceId))
    .map(([serviceId, runsOn]) => ({ serviceId, ...runsOn }))
  return feed
}

/**
 * 取り込む行から作る版の識別子。ODPT の更新日は時刻表だけの更新を示さないことがあるので、中身で比べる。
 * ODPT は有効期間を持たず、endDate はこちらで決める。中身が同じまま期限が切れないよう、endDate が延びたら別の版とする
 */
export function feedHash({ stops, routes, services, trips, stopTimes }: OdptFeed, endDate: string): string {
  const rows = JSON.stringify({ endDate, stops, routes, services, trips, stopTimes })
  return `odpt:sotetsu:sha256:${createHash('sha256').update(rows).digest('hex')}`
}
