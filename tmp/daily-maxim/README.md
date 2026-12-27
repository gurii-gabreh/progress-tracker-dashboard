# daily-maxim(格言通知サイト・仮)

「今日の格言」を1日1件表示し、一覧ページで全件を見られるサイト。GitHub Pages(無料)で動かす。

- 表示: 今日の格言1件(日本時間の日付で決まり、同じ日は何度開いても同じ)+ 一覧ページ(`?page=list`)
- 項目: 文言・発言者・解説
- データ: `data/quotes.json`(公開)。解説は動画の文字起こしを載せず、自分の言葉で書き直した短い要約だけにする(著作権への配慮。文字起こしは作業中にだけ使い、保存・公開しない)
- 通知: 別ルームで作成中のタスク一覧アプリに、このサイトのURLを置く

## データの形式(data/quotes.json)

```json
{ "quotes": [ { "id": "q001", "text": "格言の文言", "author": "発言者", "note": "解説(書き直した要約)" } ] }
```

`id`は重複させない。追加してpushすれば、GitHub Pagesに反映される。

## 公開手順(初回だけ)

リポジトリの Settings → Pages → Build and deployment で、Source: Deploy from a branch、Branch: `main` / `/(root)` を選んで保存する。

## 確認テスト

```
node test/check.js   # PC/iPhone幅で、今日の格言1件・一覧全件・同じ日は同じ格言・0件でもエラー無し・JSON形式
```
