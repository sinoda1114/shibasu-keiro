import { formatJstYYYYMMDD } from '../lib/jst'
import { PROVIDER_CONFIGS, PROVIDERS } from '../lib/providers/providers'
import { checkExpiry } from './expiry'

async function main() {
  // gtfs-update.yml は YOKOHAMA_GTFS_URL が無ければ横浜と相鉄を取り込まないので、確認する対象もそろえる
  const imported = process.env.YOKOHAMA_GTFS_URL
    ? PROVIDER_CONFIGS
    : PROVIDER_CONFIGS.filter((p) => p.id === PROVIDERS.NAGOYA_CITY_BUS)
  const { errors, warnings } = await checkExpiry(imported, formatJstYYYYMMDD())
  // GitHub Actions の注釈として実行結果の画面に出す
  for (const message of warnings) console.log(`::warning::${message}`)
  for (const message of errors) console.log(`::error::${message}`)
  if (errors.length > 0) process.exit(1)
  console.log('✓ GTFS expiry check finished')
}

main().catch((e: unknown) => {
  console.error(e)
  process.exit(1)
})
