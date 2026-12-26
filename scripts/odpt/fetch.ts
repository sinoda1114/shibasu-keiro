import type { OdptBusstopPole, OdptBusroutePattern, OdptBusTimetable } from './types'
import { isOdptAuthFailure, odptAuthError, odptKeyLocation } from '../gtfs/utils'
import { resolveOdptConsumerKey } from './consumer-key'

const BASE_URL = 'https://api.odpt.org/api/v4'
const OPERATOR = 'odpt.Operator:SotetsuBus'

// 検索 API は上限を超えた分を、知らせずに切り捨てる。続きを取る手段（$skip など）は無い
const TIMETABLE_LIMIT = 1000

const MAX_ATTEMPTS = 4
const TIMEOUT_MS = 60_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 通信の失敗と 5xx・429 は待って再試行する。例外の文言に URL（キーを含む）は入れない */
async function fetchResource<T>(resource: string, consumerKey: string, filter: Record<string, string> = {}): Promise<T[]> {
  const query = Object.entries({ 'odpt:operator': OPERATOR, ...filter, 'acl:consumerKey': consumerKey })
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  for (let attempt = 1; ; attempt++) {
    let failure: string
    try {
      const res = await fetch(`${BASE_URL}/${resource}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (res.ok) return (await res.json()) as T[]
      if (isOdptAuthFailure(res.status)) throw odptAuthError(res.status, odptKeyLocation(resolveOdptConsumerKey().envName))
      failure = `${res.status} ${res.statusText}`
      if (res.status < 500 && res.status !== 429) attempt = MAX_ATTEMPTS
    } catch (err) {
      // 通信の失敗は TypeError、途中で切れた応答は SyntaxError、時間切れは TimeoutError になる
      const name = (err as Error).name
      if (!['TypeError', 'SyntaxError', 'TimeoutError'].includes(name)) throw err
      failure = name
    }
    if (attempt >= MAX_ATTEMPTS) throw new Error(`ODPT API ${resource} failed: ${failure}`)
    await sleep(1000 * 2 ** attempt)
  }
}

export async function fetchBusstopPoles(consumerKey: string): Promise<OdptBusstopPole[]> {
  return fetchResource<OdptBusstopPole>('odpt:BusstopPole', consumerKey)
}

export async function fetchBusroutePatterns(consumerKey: string): Promise<OdptBusroutePattern[]> {
  return fetchResource<OdptBusroutePattern>('odpt:BusroutePattern', consumerKey)
}

/** 全便の時刻表を、上限で切れないよう系統ごとに分けて取る。1 系統でも上限に達したら、欠けたまま使わずに失敗させる */
export async function fetchBusTimetables(consumerKey: string, patternIds: readonly string[]): Promise<OdptBusTimetable[]> {
  const timetables = new Map<string, OdptBusTimetable>()
  for (const patternId of patternIds) {
    const rows = await fetchResource<OdptBusTimetable>('odpt:BusTimetable', consumerKey, { 'odpt:busroutePattern': patternId })
    if (rows.length >= TIMETABLE_LIMIT) {
      throw new Error(`ODPT API odpt:BusTimetable: ${patternId} が上限の ${TIMETABLE_LIMIT} 件に達したため、一部が欠けている可能性があります`)
    }
    for (const row of rows) {
      // 絞り込みが効かずに別の系統が返ってきたら、全件の先頭だけを繰り返し読んでいることになる
      if (row['odpt:busroutePattern'] !== patternId) {
        throw new Error(`ODPT API odpt:BusTimetable: ${patternId} の要求に別の系統の時刻表が返りました`)
      }
      timetables.set(row['owl:sameAs'], row)
    }
  }
  return [...timetables.values()]
}
