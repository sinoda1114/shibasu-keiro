import { checkOdptUpdate, fetchOdptFeed, importOdpt } from './import'
import { resolveOdptConsumerKey } from './consumer-key'
import { validateImport } from '../gtfs/validate'
import { activateVersion } from '../gtfs/activate'
import { cleanupOldVersions } from '../gtfs/cleanup'

const PROVIDER_ID = 'sotetsu_bus'

async function main(): Promise<void> {
  const consumerKey = resolveOdptConsumerKey().key
  if (!consumerKey) throw new Error('ODPT_CONSUMER_KEY が設定されていません（または YOKOHAMA_GTFS_URL からキーを取得できませんでした）')
  if (!process.env.TURSO_DATABASE_URL) throw new Error('TURSO_DATABASE_URL is not set')

  // 1. 全データを読み、有効な版と中身が違うときだけ取り込む
  console.log(`Checking for ODPT updates (${PROVIDER_ID})...`)
  const feed = await fetchOdptFeed(consumerKey)
  const { hasUpdate, sourceHash } = await checkOdptUpdate(feed)

  if (!hasUpdate) {
    console.log('No update detected. Skipping import.')
    return
  }

  console.log(`Update detected (sourceHash: ${sourceHash}). Starting import...`)

  // 2. DB に取り込む（staging）
  const versionId = await importOdpt(feed, sourceHash)

  // 3. 検証
  const valid = await validateImport(versionId)
  if (!valid) {
    throw new Error(`Validation failed for version ${versionId}`)
  }

  // 4. staging → active 昇格
  await activateVersion(versionId, PROVIDER_ID)

  // 5. 古いバージョンのクリーンアップ
  await cleanupOldVersions(PROVIDER_ID)

  console.log('\n🎉 Sotetsu Bus ODPT import completed successfully!')
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
