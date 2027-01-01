# 基本ルール
- ビルドなしの静的サイト。外部ライブラリ・外部通信は使わない。
- `js/engine.js` 音声（WSOLA伸縮、先読み再生）／`js/db.js` 保存／`js/app.js` 画面と映像同期。
- 保存形式（IndexedDB `karaoke` v1、曲の項目名）を変えるときは、登録済みの曲を移行すること。
- 音源・動画・歌詞をコミットしない。
- iPadのSafariが主な対象。音声の開始は必ずタップ操作の中で行う。
- 変更後は `node tests/e2e.cjs` を実行する。進捗は `PROGRESS.md` に書く。
