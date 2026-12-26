import { getActiveVersionId, lastExceptionDate, lastServiceDate, loadServiceCalendar } from '../lib/gtfs/service-resolver'
import type { ProviderConfig } from '../lib/providers/providers'

const DAY_MS = 24 * 60 * 60 * 1000
export const WARN_DAYS = 14

export interface ExpiryReport {
  /** 版が切れた・切れる・無い。運行が全部消えるので取込の確認が要る */
  errors: string[]
  /** 祝日の例外だけが先に切れる。祝日は日曜ダイヤで代用される */
  warnings: string[]
}

function daysUntil(date: string, today: string): number {
  const toMs = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)))
  return (toMs(date) - toMs(today)) / DAY_MS
}

/** 有効な版の運行カレンダーが WARN_DAYS 日以内に切れる事業者を調べる（読み取りだけ） */
export async function checkExpiry(providers: readonly ProviderConfig[], today: string): Promise<ExpiryReport> {
  const report: ExpiryReport = { errors: [], warnings: [] }
  for (const { id, displayName, holidaysInCalendarDates } of providers) {
    const versionId = await getActiveVersionId(id)
    if (!versionId) {
      report.errors.push(`${displayName}: 有効な版がありません`)
      continue
    }
    const calendar = await loadServiceCalendar(id, versionId)
    const end = lastServiceDate(calendar)
    if (!end || daysUntil(end, today) <= WARN_DAYS) {
      report.errors.push(`${displayName}: 時刻表データの期間が ${end ?? '不明'} で終わります`)
      continue
    }
    const exceptionEnd = lastExceptionDate(calendar)
    if (holidaysInCalendarDates && (!exceptionEnd || daysUntil(exceptionEnd, today) <= WARN_DAYS)) {
      report.warnings.push(`${displayName}: 祝日の例外の収録が ${exceptionEnd ?? '不明'} で終わります（以後の祝日は日曜ダイヤで表示）`)
    }
  }
  return report
}
