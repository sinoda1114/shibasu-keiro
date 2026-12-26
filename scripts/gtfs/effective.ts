import { parseGtfsFile, type GtfsCalendar, type GtfsCalendarDate } from './parse'

const SERVICE_ADDED = '1'

/**
 * フィードの運行の期間（YYYYMMDD）を返す。運行カレンダーが無ければ null。
 * 終わりは通常ダイヤの最後の日で、その後の単発の臨時便は数えない（lib/gtfs/service-resolver の lastServiceDate と同じ）。
 *
 * 改正版のフィードは改正日以降の運行しか持たないことがある。
 * 改正日前に有効化すると当日の便が消えるので、取込の可否をこの期間で決める。
 */
export function feedPeriod(dir: string): { start: string; end: string } | null {
  const calendars = parseGtfsFile<GtfsCalendar>(dir, 'calendar.txt')
  const added = parseGtfsFile<GtfsCalendarDate>(dir, 'calendar_dates.txt')
    .filter((d) => d.exception_type === SERVICE_ADDED)
    .map((d) => d.date)
  const starts = [...calendars.map((c) => c.start_date), ...added].filter(Boolean).sort()
  const ends = (calendars.length > 0 ? calendars.map((c) => c.end_date) : added).filter(Boolean).sort()
  if (starts.length === 0 || ends.length === 0) return null
  return { start: starts[0], end: ends[ends.length - 1] }
}

export type FeedDecision = 'import' | 'wait'

/** 取り込んでよいフィードか。使えないフィードは DB に書き込む前に例外で止め、今の版を残す */
export function decideImport(period: { start: string; end: string } | null, today: string): FeedDecision {
  if (!period) throw new Error('フィードに運行カレンダーがありません。今の版を残します。')
  if (period.end < today) throw new Error(`フィードの期間が ${period.end} で終わっています（今日 ${today}）。今の版を残します。`)
  return period.start > today ? 'wait' : 'import'
}
