# 基本ルール
- ビルドなしの静的サイト。外部ライブラリは使わない。外部通信はSupabase（`js/sync.js`）だけ。
- `js/engine.js` 音声（WSOLA伸縮、先読み再生）／`js/db.js` 端末保存／`js/sync.js` ログインと同期／`js/app.js` 画面と映像同期。
- 保存形式（IndexedDB `karaoke` v1、曲の項目名）を変えるときは、登録済みの曲を移行すること。
- 音源・動画・歌詞をコミットしない。
- iPadのSafariが主な対象。音声の開始は必ずタップ操作の中で行う。
- 変更後は `node tests/e2e.cjs` と `node tests/sync.cjs` を実行する。進捗は `PROGRESS.md` に書く。
- Supabaseプロジェクトは `karaoke`（idqlkwwmcoohjblpyjsw）。同じ組織の別ゲーム用プロジェクトには触れない。DB変更は `supabase/migrations` に残す。
- 保存を許可するメールは `private.members` で管理し、メールアドレスや秘密キーをコミットしない。
- 曲データの変更は `db.patch` で行い、`cloud.touch` を呼ぶ（同期と競合させないため）。
