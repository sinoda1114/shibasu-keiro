import type { OdptBusstopPole, OdptBusroutePattern, OdptBusTimetable } from './types'
import { isOdptAuthFailure, odptAuthError, odptKeyLocation } from '../gtfs/utils'
import { resolveOdptConsumerKey } from './consumer-key'

function authError(status: number): Error {
  return odptAuthError(status, odptKeyLocation(resolveOdptConsumerKey().envName))
}

const BASE_URL = 'https://api.odpt.org/api/v4'
const OPERATOR = 'odpt.Operator:SotetsuBus'

// $limit/$skip が使えないため、リクエスト 1 回で取得する。
// 時刻表は 1000 件ちょうどで返る（2026-11-01 の取り込みログ）ので、API の上限で一部が欠けている可能性が高い
async function fetchAll<T>(resource: string, consumerKey: string): Promise<T[]> {
  const url = `${BASE_URL}/${resource}?odpt:operator=${OPERATOR}&acl:consumerKey=${consumerKey}`
  const res = await fetch(url)
  if (isOdptAuthFailure(res.status)) throw authError(res.status)
  if (!res.ok) throw new Error(`ODPT API ${resource} failed: ${res.status} ${res.statusText}`)
  return (await res.json()) as T[]
}

export async function fetchBusstopPoles(consumerKey: string): Promise<OdptBusstopPole[]> {
  return fetchAll<OdptBusstopPole>('odpt:BusstopPole', consumerKey)
}

export async function fetchBusroutePatterns(consumerKey: string): Promise<OdptBusroutePattern[]> {
  return fetchAll<OdptBusroutePattern>('odpt:BusroutePattern', consumerKey)
}

export async function fetchBusTimetables(consumerKey: string): Promise<OdptBusTimetable[]> {
  return fetchAll<OdptBusTimetable>('odpt:BusTimetable', consumerKey)
}

export async function fetchLatestDcDate(consumerKey: string): Promise<string | null> {
  // 更新の有無は、件数の少ない BusstopPole の先頭の dc:date で判断する（時刻表だけの更新は見つけられない）
  const url = `${BASE_URL}/odpt:BusstopPole?odpt:operator=${OPERATOR}&acl:consumerKey=${consumerKey}`
  const res = await fetch(url)
  if (isOdptAuthFailure(res.status)) throw authError(res.status)
  if (!res.ok) throw new Error(`ODPT API probe failed: ${res.status} ${res.statusText}`)
  const records = (await res.json()) as Array<{ 'dc:date'?: string }>
  return records[0]?.['dc:date'] ?? null
}
