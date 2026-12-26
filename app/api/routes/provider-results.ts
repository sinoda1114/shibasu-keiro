import { NextResponse } from 'next/server'

export const NO_ACTIVE_VERSION_ERROR = '時刻表のデータを準備中です。時間をおいて再度お試しください。'
export const EXPIRED_VERSION_ERROR = '時刻表データの有効期間が過ぎています。データの更新をお待ちください。'

/**
 * missing は有効な GTFS の版が無い（インポートの障害）、expired は版の期間が検索日より前に終わっている。
 * expired でも、期間の最終日の深夜便は翌日の 0 時台に走るので、value にその便が入ることがある
 */
export type ProviderResult<T> =
  | { status: 'ok' | 'expired'; value: T[] }
  | { status: 'missing' }

export type ProviderResultsOutcome<T> =
  | { ok: true; results: T[]; missingProviders: string[]; expiredProviders: string[] }
  | { ok: false; response: NextResponse }

export function dataUnavailableResponse(error: string): NextResponse {
  return NextResponse.json(
    { success: false, error },
    { status: 503, headers: { 'Cache-Control': 'no-store' } }
  )
}

/**
 * 事業者ごとの検索結果をまとめる。データが無い・期限切れなのは「便が無い」（空配列）とは別物として扱う（#70、#136）。
 * - エリアの全事業者が使えず、出せる便も無い: 503 とエラーの文言を返す（画面は「直通便なし」ではなくエラーを出す）
 * - 一部の事業者だけ使えない: ログに残し、残りの事業者の結果で続ける（一部の欠落で全体を落とさない）。
 *   欠けた事業者を応答に含めて、画面が注意書きを出せるようにする
 */
export function collectProviderResults<T>(
  routeName: string,
  providerIds: readonly string[],
  results: readonly ProviderResult<T>[]
): ProviderResultsOutcome<T> {
  const idsOf = (status: ProviderResult<T>['status']) => providerIds.filter((_, i) => results[i].status === status)
  const missingProviders = idsOf('missing')
  const expiredProviders = idsOf('expired')
  const reasons = [
    missingProviders.length > 0 && `有効な GTFS の版がありません: ${missingProviders.join(', ')}`,
    expiredProviders.length > 0 && `GTFS の有効期間が切れています: ${expiredProviders.join(', ')}`,
  ].filter(Boolean).join(' / ')

  const values = results.flatMap((r) => (r.status === 'missing' ? [] : r.value))
  if (missingProviders.length + expiredProviders.length === providerIds.length && values.length === 0) {
    console.error(`[${routeName}] ${reasons}（全事業者）`)
    return {
      ok: false,
      response: dataUnavailableResponse(missingProviders.length > 0 ? NO_ACTIVE_VERSION_ERROR : EXPIRED_VERSION_ERROR),
    }
  }

  if (reasons) console.warn(`[${routeName}] ${reasons}（残りの便だけを返します）`)

  return {
    ok: true,
    results: values,
    missingProviders,
    expiredProviders,
  }
}
