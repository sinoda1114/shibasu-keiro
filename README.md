# shibasu-keiro（市バス経路）

名古屋市バス・横浜市営バス・相鉄バスの直通便と時刻表を調べる Web アプリです。
本番: https://shibasu-keiro.vercel.app

- 画面と API: Next.js（App Router）/ Mantine
- データ: Turso（libSQL）。GTFS と ODPT から取り込んだ時刻表を、事業者ごとに版で管理する
- 配信: Vercel。main にマージすると本番へ反映される

## 開発

Node 22 と pnpm を使います。

```bash
pnpm install
pnpm dev
```

`.env.local` に接続先を設定します。

| 変数 | 用途 |
|---|---|
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | データベース。手元だけで試すなら `TURSO_DATABASE_URL=file:local.db` でよい |
| `NAGOYA_GTFS_URL` / `YOKOHAMA_GTFS_URL` | GTFS の取得元（取り込みのときだけ） |

`file:` のデータベースは、先に `pnpm db:migrate` でテーブルを作ります。

## 検証

```bash
pnpm exec tsc --noEmit
pnpm lint
pnpm exec vitest run
pnpm e2e
```

## 時刻表データの更新

`.github/workflows/gtfs-update.yml` が毎日 02:00（日本時間）に更新を確かめ、変わっていれば取り込みます。
有効な版の期限か祝日の例外の終わりが近いときも、このワークフローが知らせます。

手元から取り込むコマンドは `pnpm gtfs:import` と `pnpm odpt:import:sotetsu` です。
`pnpm db:reset` を含め、どれも `.env.local` の接続先に書き込むので、本番を指していないか確かめてから実行してください。

## 運用ルール

開発の進め方は [AGENTS.md](./AGENTS.md) と [notes/](./notes/) を見てください。
