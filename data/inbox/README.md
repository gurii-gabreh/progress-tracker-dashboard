# data/inbox — Claude以外のAIが書いてよい唯一の場所

- 作成: 2026-11-22(ユーザー承認「この形で反映(推奨)」。経緯: ChatGPTと音声で要件定義の聞き取りをし、その結果をClaude Code(マネージャールーム)へ渡して実装するため)
- ルールの正本: `data/claude-core-rules.md` のルール34

## 使い方

1. ChatGPT/Codexは、聞き取りの結果を `data/inbox/YYYY-MM-DD-<アプリ名の英字>.json` として保存する(形式は `_template.json`)。
2. **このフォルダ以外のファイルは書き換えない**(`tasks.json`・`requirements.json`などの正本はClaudeだけが更新する)。
3. 保存したら、聞き取りの最後に「Claude Codeのマネージャールームへの実装引き継ぎプロンプト」を出力する(ルール34)。
4. Claude Codeは、引き継ぎプロンプトを貼られたとき、または毎晩0:05の定期処理で、`status` が「取り込み待ち」のファイルを読み、内容を確認して `requirements.json`・`tasks.json` に登録し、`status` を「取り込み済み」に変える。足りない点はユーザーに質問する。**実装はユーザーの確認後に始める。**

## status の値

| 値 | 意味 |
|---|---|
| 取り込み待ち | 保存直後。Claudeがまだ読んでいない |
| 確認中 | Claudeが読み、ユーザーに質問している |
| 取り込み済み | requirements.json・tasks.json に登録済み(`importedTo` に登録先を書く) |
| 格言取り込み待ち | 格言データ専用(下記)。毎晩0:05の定期処理は読まずに飛ばす |

## 格言データ(daily-maxim)の受け渡し

> **現在は未使用(2026-12-30〜)**: Web版Codexに動画を添付して読めるかが公式資料で確認できなかったため、ユーザーがWhisper Web(ブラウザ内で動く文字起こし)で取った文字をClaude Codeのルームに貼り、Claudeが`tmp/daily-maxim/data/quotes.json`へ直接登録する流れに変えた(ユーザー選択「文字をClaudeに貼る」)。下の手順は、再びCodexへ渡すときのために残している。

- 追加: 2026-12-30(ユーザー指示「これ、codex側で対応するようにしたい」「inboxでお願い」、status案はユーザー選択。PTD-023)
- 経緯: 動画から格言を作る作業をCodexへ移した。定期処理の手順9bは status「取り込み待ち」の全ファイルを要件として登録するため、格言ファイルは別の status にして誤登録を避ける。
- Codexは `data/inbox/YYYY-MM-DD-daily-maxim-quotes.json` を `"type": "daily-maxim-quotes"`、`"status": "格言取り込み待ち"` で保存する。`quotes` の各件は `id`/`text`/`author`/`note`(サイト用)と `sourceVideo`/`reportNotes`(確認用)。
- Claude Codeは、ユーザーが取り込み依頼文を貼ったときに中身を確認し、`id`/`text`/`author`/`note` だけを `tmp/daily-maxim/data/quotes.json` へ取り込み、`node tmp/daily-maxim/test/check.js` が全項目成功したら status を「取り込み済み」にする(`importedTo` に取り込み先を書く)。
- 作り方のルール(1動画1件・字幕を丸写ししない・名前が出なければ「発言者不明」・推測で補わない等)は、Codexへの引き継ぎプロンプトとPTD-023に従う。
