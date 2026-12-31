---
name: past-case-review
description: 実装・改修・新規アプリの案を出すときに使う。案を出す前に、同じアプリ・同じ技術の過去の課題、教訓(concept-log)、陥りやすい問題(concerns)、error-logと照らし合わせ、【過去事例照合】の表を付けて【相談】で問い合わせる。実装後は同じ一覧で対策できたかを照らし合わせて報告し、開発仕様書の「🔍 過去事例との比較」(requirements.jsonのpastCaseReviews)に記録する(claude-core-rules.mdルール23の詳しい手順)。JSONのデータ更新・文書の修正だけの作業には使わない。
---

# 過去事例と照らし合わせてから作る(past-case-review)

2026-12-31作成(PTD-182)。ユーザー指示「一番は、開発するときに過去の事例と比較するフェーズを作り、その時の問題点を考慮しているかを考察できるようにしたい。だから、案が出てきたら、昔の問題と比較して問題ないかをする問い合わせとしてほしい、その後する場合は照らし合わせてほしい」「開発仕様書にも、課題管理表の下に過去事例との比較を作り、そこに比較した調査結果を一覧化する仕様にしたい」。

背景: 2026-12-30〜31の開発仕様書・課題管理表の後埋め(PTD-179)で、同じ失敗がアプリをまたいで繰り返されていることが分かった(例: GASの手動再デプロイ忘れ 11アプリ15件、文書とコードのずれ 11アプリ20件、mainに入っていない変更 5アプリ12件)。過去の課題はアプリごとに見えるだけで、次の案のときに照らし合わせる工程が無かった。

## 対象

- 対象: 実装・改修・新規アプリの案(機能追加、不具合修正の方針、設計変更、新しいアプリの構成)。
- 対象外: JSONのデータ更新だけ、文書の修正だけ、設定値の変更だけの作業。
- 新規アプリ構想(new-app-kickoff)の`concernReview`(聞き取り後にconcerns CN-xxxと照合)はそのまま行う。このスキルは、それ以降の各案で使う。

## 手順

### 1. 検索する(3段階で、必要な分だけ読む)

検索結果をClaudeが読む量がそのままクレジットになるため、全文を一度に読まない(2026-12-31追加、ユーザー指示「データ構造を必要な分だけ読む仕様に変えたい」「意味検索を最初の手順に入れる」)。

```bash
# ① 意味検索(チャンク索引 data/vector-index.json): 言い回しが違っても似た失敗を上位だけ短く出す
python3 scripts/knowledge/search_knowledge.py "<案の内容を一文で>" --top 5
python3 scripts/knowledge/search_knowledge.py "<案の内容を一文で>" --failures --top 3   # 他人の失敗談
# ② 漏れの確認: 同じアプリ・同じ技術の課題を一覧(ID・状態・分野|型・題名)で確かめる
python3 scripts/knowledge/past_cases.py --repo <アプリ> --tech <技術> --keyword <案の要点> --error-logs
python3 scripts/knowledge/past_cases.py --repo <アプリ> --type deploy,sync --status 未対応,保留   # 多いときは絞る
# ③ 全文: 関係ありそうなIDだけ
python3 scripts/knowledge/past_cases.py --show ISS-049,CL-016,CN-004
```

- ①は上位数件しか出ないため、それだけで終わらせない。②の一覧(同じアプリの課題、同じ技術の他アプリの課題)は題名まで全件に目を通す。
- ①で使う埋め込みモデルはHugging Faceから読み込む(1回数秒)。読み込めない環境では①を飛ばし、その旨を照合表に書く。
- ②のキーワードは案の中身から2〜5語(例: 同期、上書き、再デプロイ、main、認証)。案の性質が分かっていれば`--type`(例: GASの変更ならdeploy、定義は`--list-categories`)で先に絞る。
- `--full`は従来の詳しい一覧(対応内容つき)。通常は使わない。
- 参考(2026-12-31に測定): ①は約6.5秒・出力約1.5KB、②は約0.07秒・出力約1.2万バイト(絞り込みで約0.6万バイト)。

### 2. 【過去事例照合】の表を作る

案と関係する過去事例を1行ずつ並べる。関係ないものは載せない。

| 過去事例ID | 過去に起きたこと | 今回の案で起きうるか | 案での対策 |
|---|---|---|---|
| ISS-049 | gas/Code.gsの変更が自動連携されず反映されなかった | 起きうる(今回もCode.gsを変更する) | 反映手順を案に入れ、実装後に本番URLで確認する |

- 「起きうるか」は「起きうる」「起きない(理由を書く)」「要確認」のどれか。
- 該当が1件も無いときは「該当なし」と書き、使った検索条件(アプリ・技術・キーワード)を添える。黙って省略しない。
- 根拠は課題ID・CL番号・CN番号・error-logの日時で示す。記録にないことを推測で足さない。

### 3. 案と一緒に【相談】で問い合わせる

- 案と【過去事例照合】の表をセットで出し、選択肢の画面(AskUserQuestion)で「この対策で進めてよいか」を聞く(ルール10・21)。
- 「要確認」の行があれば、それをどう確かめるかも選択肢に入れる。

### 4. その場で記録する

`data/requirements.json`の対象アプリの`pastCaseReviews`へ、1行=案1件×過去事例1件で追記する(形式は同ファイルの`pastCaseReviewSchema`)。開発仕様書の設計記録なので、深夜の一括記録を待たずに記録してよい。

- 問い合わせた時点: `id`(requirements.json全体で一意のPCR-NNN)・`reviewedAt`・`taskId`・`proposal`・`pastCaseId`・`pastCaseSummary`・`risk`・`countermeasure`・`status: 問い合わせ中`
- ユーザーの回答後: `userDecision`(回答の要点)・`status: 了承済み`(見送りなら`見送り`)
- 該当なしの場合も1行残す(`pastCaseId: "該当なし"`、`pastCaseSummary`に検索条件)。

### 5. 対策を完成条件に入れる

了承された対策ごとに「どう確かめるか」を決め、verify-firstスキルの完成条件(計画タブの説明欄)に加える。`postCheckMethod`にも書く。

### 6. 実装後に照らし合わせる

- 同じ一覧の各行について「対策できたか・確認方法・結果」を報告する。できていない行は隠さずに報告し、どうするかを相談する。
- `pastCaseReviews`の各行に`postCheckResult`・`postCheckedAt`を書き足し、`status: 照合済み`にする。
- 計画タブの`metadata.checked`にも同じ結果を残す(深夜の記録処理がtasks.jsonのcheckHistoryへ反映する)。

### 7. 新しい失敗が出たら

実装中・実装後に新しい問題が見つかったら、課題管理表(tasks.jsonの該当タスクの`issues`)に登録する。登録するときは`domains`(分野)と`types`(失敗の型)も必ず付ける(定義はrequirements.jsonの`issueCategories`)。複数のアプリで繰り返す型なら、concept-logの教訓・tech-stack-catalogの`concerns`への追記を提案する(勝手に追記しない)。

## 関連

- ルール23(提案前の確認)、ルール12とverify-firstスキル(完成条件)、ルール10・21(確認してから実装)。
- 画面: 📄開発資料→開発アプリ一覧→「🔍 過去事例との比較」(課題管理表の次)。
- 検索スクリプト: `scripts/knowledge/past_cases.py`。対象は課題(tasks.jsonのissues)・requirements.jsonの②〜⑦・pastCaseReviews・concerns・concept-log・tech-stack-catalog・各アプリのerror-log。
