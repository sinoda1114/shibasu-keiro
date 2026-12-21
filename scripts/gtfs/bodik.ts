/**
 * BODIK（CKAN）のデータセットから、最新の GTFS ZIP を探す。
 *
 * BODIK はダイヤ改正のたびに同じデータセットへ新しいリソース（別 URL の ZIP）を追加する。
 * 取得元にリソース URL を固定すると次の改正を拾えないので、毎回データセット全体を見て最新を選ぶ。
 */

const BODIK_HOST = 'data.bodik.jp'
const DATASET_PATH = /^\/dataset\/([^/]+)/

interface CkanResource {
  name?: string
  format?: string
  created?: string
  url?: string
}

export interface BodikZip {
  url: string
  name: string
}

export function isBodikDatasetUrl(url: string): boolean {
  const parsed = new URL(url)
  return parsed.host === BODIK_HOST && DATASET_PATH.test(parsed.pathname)
}

function isZip(resource: CkanResource): resource is CkanResource & { url: string; created: string } {
  if (!resource.url || !resource.created) return false
  return resource.format?.toUpperCase() === 'ZIP' || resource.url.toLowerCase().endsWith('.zip')
}

export async function resolveBodikLatestZip(url: string): Promise<BodikZip> {
  const parsed = new URL(url)
  const datasetId = DATASET_PATH.exec(parsed.pathname)?.[1]
  if (!datasetId) throw new Error(`BODIK のデータセット URL ではありません: ${parsed.origin}${parsed.pathname}`)

  const res = await fetch(`${parsed.origin}/api/3/action/package_show?id=${datasetId}`)
  if (!res.ok) throw new Error(`BODIK package_show failed: ${res.status} ${res.statusText}`)

  const body = (await res.json()) as { success?: boolean; result?: { resources?: CkanResource[] } }
  const zips = (body.result?.resources ?? []).filter(isZip)
  if (!body.success || zips.length === 0) {
    throw new Error(`BODIK: データセット ${datasetId} に ZIP のリソースが見つかりません`)
  }

  const latest = zips.reduce((a, b) => (Date.parse(b.created) > Date.parse(a.created) ? b : a))
  return { url: latest.url, name: latest.name ?? latest.url }
}
