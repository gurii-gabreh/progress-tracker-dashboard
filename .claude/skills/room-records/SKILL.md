---
name: room-records
description: 表記(【回答】【相談】【処理開始/完了】)・計画タブ(TaskCreate/TaskUpdate)の書き方・作業記録(tasks.json/credit-log.json/Task-WBS)の残し方・タスクIDの採番・マネージャールームの作り直し(ローテーション)の手順。回答や相談を書くとき、計画タブに項目を作る/更新するとき、tasks.jsonへ記録・採番するとき、深夜の記録処理を行うとき、ルームを新しく作り直すときは、作業の前に必ず読む(claude-core-rules.mdルール14・28の詳しい手順)。
---

# 表記・計画タブ・作業記録・ルーム作り直しの手順

claude-core-rules.mdルール14・28の詳しい手順。経緯・旧文面は`docs/claude-core-rules-detail.md`。

## 1. 表記

- 回答・アウトプット: 【回答MM/DD HH:MM:SS】(その時点の日本時間)。ユーザーはこの日時で返信してよい。
- 判断を仰ぐ相談: 【相談MM/DD HH:MM:SS】。
  - その場で決めてほしい相談は、選択肢の画面(AskUserQuestion、1回に最大4問・各2〜4択、「その他」で自由入力可)で出す。回答まで作業が止まるため、溜まっている相談をまとめて出す用途には使わない。
  - 溜まっている相談は文章で一覧にする。ユーザーは「10:20:26 ①」のように日時と番号だけで答えてよい。
- 時間のかかる処理: 着手時に【処理開始MM/DD HH:MM:SS】、完了時に同じ日時で【処理完了MM/DD HH:MM:SS】(新しい日時を振り直さない)。
- ルームごとの通し番号は使わない(2026-09-26廃止)。
- 本文の書き分け: 地の文はそのまま、実装したコード・設定値はコードブロック、作業中の進捗の一言は引用(`>`)。

## 2. 未解決の相談と計画タブ

- 自分が出した【相談】でまだ回答が無いものは、毎回のやり取りで「【相談MM/DD HH:MM:SS】は未解決です」と報告する。
- 未完了の作業・相談中の項目(回答待ち・持ち越し・ユーザー側の作業待ち・保留)は、チャットだけでなく計画タブ(TaskCreate/TaskUpdate)に1件ずつ載せ、状態が変わるたびに更新する。
- 件名: 「【ステータス】【アプリ名】【タスクID】要件」。ステータスは相談・承認待ち・あなたの作業・あなたの確認・確認待ち・保留など。IDが無いものは【ID未採番】。Claudeアプリの計画欄は件名と状態しか表示しないため、件名だけで分かるようにする。件名はサイドアプリの「📋 計画のタスク」から返答に使われる。
- 説明欄(description): ①何の件か(経緯)②今の状態③ユーザーに決めてほしいこと/次にやること、を必ず書く。ユーザーが「計画の詳細を見せて」と言ったら全文を一覧で出す。
- 完了した項目は、深夜の記録処理がtasks.json等へ記録し終えた後にTaskUpdateのstatus: deletedで消す(計画タブには未完了・相談中だけを残す)。

## 3. 作業記録(深夜にまとめて記録する方式)

- 作業中はtasks.jsonの実績(detail・note・checkHistory)・credit-log.jsonに記録しない。実装のcommit・mainへの反映はその場で行う(後回しにするのは記録だけ)。状態・次にやること・判断事項・対応ルームは下記3dのとおりその場で反映する(ルール35)。Task-WBSへの記録は2027-01-02に廃止(PTD-190、tasks.jsonに一元化)。
- 代わりに計画タブの項目の`metadata`へ書いておく: `taskId`(該当タスクID、新規なら"new")・`detail`(何を・なぜ・どう対応したか)・`note`(経緯・ユーザー指示の原文)・`commits`(コミットID)・`checked`(確認・テストの内容と結果)。
- 記録はその日の夜にまとめて行う。計画タブは**そのルームの中からしか読めない**(他のルームの定期処理からは読めない)ため、各ルームが自分の分を記録する。
  - マネージャールーム: 0時の定期処理「マネージャールーム日次ログ(全履歴)」が記録する。
  - それ以外のルーム: **作業した日だけ、自分で今夜の記録を1回予約する**(下記3a)。毎日のルーティンは作らない(作業の無い日にも動いてクレジットを使うため。2026-12-02に各ルームの毎晩のルーティンを止めた経緯がある)。
- statusを「完了」にするのは、ユーザーが明示的に了承したものだけ(ルール30)。
- 例外: Felo・Grok・AI Lab構想ルームのように、ユーザーが「その場で記録」を選んだルームは、処理のたびにtasks.jsonへ記録する(ルーム一覧の`recording`を`on-the-spot`にする)。その場で記録するときも、下記3cの開始・終了時刻(`start`・`end`・`room`・`timeSource`)を書く。

### 3a. 今夜の記録の予約(作業した日だけ)

2026-12-31、ユーザー指示「ルームが更新された時だけルーティンが動くようにしたい」「その方式でいい」。「ルームで会話があったら動く」というきっかけの機能は無いため、作業したルーム自身が一度だけ動く予約(send_later)を入れる。

1. その日にそのルームで記録すべきこと(コミット・決定・新しい相談・残タスクの変化)が出たら(**コミットを伴わない相談だけの日も含む**。マネージャールームの0時の確認はコミットからしか漏れを見つけられないため。迷ったら予約する)、計画タブのmetadataを書いたうえで、`list_triggers`(`recurring: false`)で「今夜の記録(<ルーム名> MM/DD)」という名前の予約がまだ無いかを確かめる。
2. 無ければ`send_later`で、当日23:50(`YYYY-MM-DDT23:50:00[Asia/Tokyo]`、0時を過ぎていれば次の23:50)に、名前「今夜の記録(<ルーム名> MM/DD)」で下の文面を予約する。既にあれば重ねて予約しない。
3. 予約が届いたら(作業中なら作業が終わってから届く)、文面の手順で記録する。予約は一度動くと自動で無効になる。
4. 予約できなかった(承認で止まった等)場合は、その場でtasks.jsonへ記録し、その旨を回答に書く。

予約する文面:

```
【今夜の記録(このルーム)】room-recordsスキルの3.の手順で、今日(JST)このルームで行ったことをtasks.jsonへ記録してください。
1. 主な材料は計画タブ(TaskList)の各項目のmetadata(taskId/detail/note/commits/checked)。不足分は今日の会話とコミット(git log --since=今日0時JST)で補う。
2. taskIdが"new"の項目は4.の手順で採番して追加する(detail/note/checkHistoryを空欄にしない)。既存タスクはdetail/note/checkHistory(今日の日付で1件)/nextAction/output/updatedを更新する。返事待ちの相談はnextActionに「ユーザー確認待ち: …」と書く。
3. statusを「完了」にするのはユーザーが明示的に了承したものだけ。完了にしたらcredit-log.jsonへ1行追記する。意味のある判断はconcept-log.jsonにも記録する。
4. 今日扱った各タスクのcheckHistoryの今日の件に、start・end・room・timeSourceを書く(room-recordsスキル3cの手順。時刻はこのルームの会話の記録のtimestampから、定期処理・予約の時刻は入れない。同じタスク×日付×ルームは1件だけ)。
5. ai-config.jsonのai.roomRegistryのこのルームのlastRecordedAtを今日にする。
6. Pythonで書き込み、JSONの妥当性とtasks.jsonのID重複0件、同じタスク×日付×ルームの件の重複0件を確かめてからmainへcommit・push(コミットメッセージに「ルーム日次記録(<ルーム名>)」)。拒否されたらpull --rebaseして最大3回。失敗したら計画タブの項目を消さずに報告する。
7. 記録とpushが成功した項目のうちstatusがcompletedのものだけ、計画タブから削除する(status: deleted)。
```

### 3c. 各タスクの開始・終了時刻(2027-01-01追加)

2027-01-01、ユーザー指示「こっちが聞きたいのは開始時間と終了時間がわかればいい」「各タスクの開始時間終了時間(その日の一番最後のやり取り時間)を記録できるか明記させろ。また、日付が変わったら、またその日の開始時刻終了時刻をかかせるようにしろ」。依頼事項の正本はgurii-gabreh/mirai-journalの`docs/work-log-requirements.md`(fb47d07)。マネージャールームの0時の処理、3aの今夜の記録、その場で記録(on-the-spot)のどれでも同じ項目を書く。

1. 書く場所: tasks.jsonの、その日に扱った各タスクの`checkHistory`の**その日の1件**。
   ```json
   {"date": "2027-01-01", "summary": "その日にやったこと", "start": "09:12", "end": "15:30", "room": "ジャーナル専用ルーム(mirai-journal)", "timeSource": "conversation"}
   ```
   - `start`: その日、そのタスクについて最初にやり取りした時刻(JST、HH:MM)
   - `end`: その日、そのタスクについて最後にやり取りした時刻(JST、HH:MM)
   - `room`: ルーム名(ai.roomRegistryの`name`)
   - `timeSource`: `conversation`(会話の記録の時刻)か`commits`(会話の記録が読めなかったときのコミットの時刻)
2. 日付ごとに1件。翌日も扱ったら翌日の日付で新しい1件を追加する(前の日の件は書き換えない)。日付をまたいで続けて作業したら、前の日の件の`end`を`24:00`、翌日の件の`start`を`00:00`にする。
3. 同じ日・同じタスク・同じルームの件が既にあれば追加せず、`start`(早いほう)・`end`(遅いほう)・`summary`を更新する(再実行で増やさない)。複数のルームが同じ日に同じタスクを扱ったら、ルームごとに1件(`room`で区別)。
4. 時刻の決め方:
   1. 会話の記録から(優先): そのルーム自身の会話の記録(`~/.claude/projects/<作業ディレクトリ>/<セッション>.jsonl`の各行の`timestamp`、UTCなのでJSTに直す)から、その日(JST)にそのタスクについてユーザーとやり取りした発言の最初と最後の時刻を取る。**定期処理・予約(今夜の記録・0時の処理など)が動いた時刻は入れない**。どの発言がどのタスクか分けられないときは、その日のルーム全体の最初と最後の時刻を書き、`summary`に「タスク別に分けられないためルーム全体の時刻」と書く。
   - 会話の記録の読み方の注意(2027-01-01、マネージャールームで実際の記録から確かめた): `type`が`user`の行のうち、`<task-notification>`で始まるもの(定期処理・予約の通知)、`Base directory for this skill`で始まるもの(スキルの読み込み)、`SYSTEM NOTIFICATION`・`worker process was restarted`を含むものは除く。一方、選択肢の画面への回答(`Your questions have been answered`/`The user answered`)と作業中に届いた発言(`The user sent a new message`)は`tool_result`の中に入っているので、これも「やり取り」として数える(数えないと`end`が早くなる)。
   2. 会話の記録が読めないとき: その日のそのタスクのコミット(`Claude-Session`の行でルームを見分ける)の最初と最後の時刻を書き、`timeSource`を`commits`にする。
   3. どちらも無ければ`start`・`end`を書かず、`summary`に理由を書く。**推測で作らない**。
5. 書き込みはPythonで行い、JSONの妥当性、ID重複0件、同じタスク×日付×ルームの件の重複0件を確かめてからpushする。

確認用の例(同じタスク×日付×ルームの重複):

```python
import json, collections
t = json.load(open('data/tasks.json'))['tasks']
def walk(ts):
    for x in ts:
        yield x; yield from walk(x.get('subtasks') or [])
keys = [(x['id'], c.get('date'), c.get('room')) for x in walk(t) for c in (x.get('checkHistory') or []) if c.get('room')]
assert not [k for k, v in collections.Counter(keys).items() if v > 1]
```

### 3d. タスク台帳の登録・更新(その場で反映するもの、2027-01-02追加、ルール35)

2027-01-02、PTD-190、ユーザー指示「ユーザーがClaudeと会話するだけでタスクが自動登録・更新され、ダッシュボードで現在の状況が分かる状態にしたい」「状態はその場・実績は夜」。

1. 実行すると決まった作業が出たら(相談中に実行が決まったもの・作業中の追加対応を含む。雑談・不採用の案は対象外)、tasks.jsonに既存タスクがないかIDやキーワードで探す(全体を開かず、Pythonで`id`・`task`・`status`だけ一覧する)。あれば更新、無ければ新規。
2. 書き換えは必ず`scripts/task_update.py`で行う。操作をJSONに書いて渡す:
   ```json
   [
     {"op": "add", "parent": null, "task": {"id": "auto:PTD", "repo": "progress-tracker-dashboard", "task": "要件", "priority": "中", "status": "対応中", "wbsCategory": "アプリ作成", "nextAction": "次にやること", "note": "経緯・ユーザー指示の原文"}},
     {"op": "set", "id": "PTD-190", "fields": {"status": "対応中", "nextAction": "…"}},
     {"op": "decision", "id": "PTD-190", "decision": {"needed": true, "reason": "判断してほしいこと", "recommendation": "AIの推奨案", "since": "2027-01-02"}},
     {"op": "room", "id": "PTD-190", "room": {"roomKey": "<get_sessionのid>", "role": "作業・実装ルーム", "main": true, "active": true, "since": "2027-01-02"}}
   ]
   ```
   `python3 scripts/task_update.py ops.json -m "PTD-190: 状態更新(<ルーム名>)"`。成功すると「反映しました: <コミットID>」と出る。「未反映」と出たら、その旨をユーザーに報告する(計画タブのmetadataにも残す)。
3. その場で反映するのは status(作業開始時に対応中)・nextAction・decision・rooms。判断が済んだら`decision.needed`をfalseにする。statusを完了にするのはユーザーの了承後(ルール30)。
4. 夜にまとめるもの(detail・note・checkHistory・credit-log・schedule.actualEnd)は、従来どおり計画タブのmetadataに材料を残し、3aの今夜の記録で書く。今夜の記録もtask_update.pyの`history`操作で書いてよい(同じ日付×ルームは増えずに更新される)。
5. 引き継ぎ: 新しいルームに引き継ぐときは、旧ルームの`room`を`active:false`にして残し(消さない)、新しいルームを`main:true`で登録する。
6. 作業の終わりに、この会話で出た「実行が決まった作業」がtasks.jsonにすべてあるか、状態・次にやることが最新かを確かめる。
7. ダッシュボードの🧭タスクWBS(wbs/)は閲覧専用で、tasks.jsonを5分ごと・画面復帰時に読み直す。pushしたら数分で画面に出る。

### 3e. タスクの文章の書き方(2027-01-02追加、ルール35、PTD-191)

2027-01-02、ユーザー指示「タスク詳細を開いて数秒で、何のタスクか・何のためか・どこまで進んだか・何が問題か・自分が何を判断すればよいか・選択肢・AIの推奨・次にやること・どのルームで回答するかが分かる状態にしたい」「ユーザーが文章を何度も読み返したり、Claudeに内容を説明し直してもらったりすることなく、タスクの状況と判断すべき内容を理解できる状態にする」。🧭タスクWBSの詳細画面は、次の項目をこの順で表示する(目的→状況→判断→次にやること→ルーム、詳細は折りたたみ)。

| 項目 | 書くこと | 目安 |
|---|---|---|
| `title` | 何をするタスクか(タスク名だけで概要が分かる。意味を削って短くしない) | 30文字以内。長い正式名称は`task`に残す |
| `goal` | 最終的に実現したいこと | 1〜2文 |
| `currentSummary` | 今どこまで進み、何待ちか。確認事項の全文は書かない(例:「集計方法の決定待ち(3件)」) | 100文字以内 |
| `blockers` | 進行を妨げている問題。1項目に1つ | 配列 |
| `decision.questions` | ユーザーに決めてほしいこと。1問1論点 | 下の形式 |
| `nextActions` | 判断後・並行して行う作業。1項目1作業。`assignee`は`AI`か`ユーザー` | 配列 |
| `nextAction` | 一覧に出す1行要約(他のツールも読む)。返事待ちは「ユーザー確認待ち: 判断n件(見出し…)」 | 1行 |
| `detail`・`checkHistory`・`note` | 技術的な詳細・日ごとの作業と結果・経緯(夜に記録、ルール14) | 画面では折りたたみ |

判断事項の形式(`decision.needed: true`のとき。`decision.reason`は「何について何件の判断が必要か」の短い要約):

```json
{"id": "MJ-006-Q1", "title": "間が空いた時間の除外基準", "question": "やり取りが何分以上空いたら、作業時間から外しますか?",
 "reason": "すぐに対応している時間だけを記録したいため", "type": "single",
 "options": [{"id": "A", "label": "15分以上"}, {"id": "B", "label": "30分以上"}, {"id": "C", "label": "60分以上", "current": true}],
 "reference": ["12/31: 記録74分・目安382分"], "allowOther": true,
 "recommendation": {"optionIds": ["B"], "reason": "推奨する理由", "basis": "根拠(会話・記録・実装のどこか)"},
 "status": "pending", "revision": 1}
```

- `type`: `single`(1つ選ぶ)/`multi`(複数)/`yesno`(はい・いいえ)/`free`(自由記述)。画面では全ての質問に「保留」と、選択式には「その他(自由記述)」が付く。
- 質問ID(`<タスクID>-Q<番号>`)と選択肢IDは一度付けたら変えない。質問文・選択肢を変えたら`revision`を+1する(画面の古い回答が誤って使われないようにするため)。
- 推奨案は根拠があるときだけ。根拠が無いなら`recommendation: null`(画面に「AIの推奨: 記録なし」と出る)。
- ユーザーに聞くのは、仕様の選択・方針の決定・優先順位・好み・承認が必要な操作だけ。定期実行の結果確認・動作検証・調査・テスト・整合性確認など、AIが自分でできることは質問にせず`nextActions`(assignee: AI)に書く。
- 回答を受けたら、その質問に`answer`(回答の要点)と`status: "answered"`を書き、全部答えが出たら`decision.needed: false`にする。未回答・保留の質問は消さない。画面の「📋 回答内容をコピー」で届く回答文には、タスクID・質問ID・版が入っている。
- 禁止: ①②③で複数の論点を1つの長文にまとめる/括弧の中に重要な情報を大量に詰める/同じ内容を複数の項目にコピーする/判断事項とAI側の残作業を混ぜる/根拠のない推奨案/未回答の内容を決定事項として扱う/要約で重要な条件や数値を消す/当初の要望や目的を勝手に変える。
- 書き換えは`scripts/task_update.py`の`set`(例: `{"op": "set", "id": "MJ-006", "fields": {"currentSummary": "...", "decision": {...}}}`)で行う。検証(`validate_tasks.py`)は、タスク名30文字超・状況100文字超・同じ文章の重複・①②の詰め込み・質問/選択肢/推奨IDの不整合を**警告**で知らせる(登録は止めない)。
- 既存タスクをまとめて整理するときは`scripts/tasks/restructure_ptd191.py`を使う(元の値を`legacy`に残す・数値が消えたら警告・根拠の無い推奨を拒否)。記録だけでは意味が曖昧なら、推測で書かず`needsReview`に理由を書く(画面に「⚠ 要確認」と出る)。

### 3b. ルーム一覧(ai-config.jsonのai.roomRegistry)

- 新しいルームを作ったら(create_sessionで作った場合は作った側、ユーザーが作った場合はそのルーム自身が最初の作業で)、一覧の`rooms`に登録する: `name`・`sessionId`・`purpose`・`repos`・`recording`(`self-reserve`=3aの予約方式/`on-the-spot`=その場で記録/`manager-nightly`=マネージャールームの0時の処理)・`createdAt`・`lastRecordedAt`・`role`(マネージャールーム/作業・実装ルーム/タスク相談ルーム/その他)・`account`(「アカウントA」等の呼び名。メールアドレスは書かない。`list_sessions`(mine:true)に出るルームは同じアカウント。分からなければ書かない)。sessionIdとタイトルは`get_session`(引数なし)で自分のものを取る。
- ルームが不要になったら一覧から外す(残っている「今夜の記録」の予約があれば`delete_trigger`で消す)。外したことはmanager-room-log.json等の記録とコミット履歴に残る。
- マネージャールームの0時の処理は、一覧の各ルームについて、前日にそのルームから行われたコミット(コミットの`Claude-Session`の行で見分ける)があるのにtasks.jsonへの記録が無ければ、記録漏れとして報告する。

## 4. タスクIDの採番(必ず一意にする)

2026-12-06、ユーザー指示「task.json内は必ず一意になるようにIDを振ってね」。

1. 新しいIDは、そのアプリの接頭辞(例: PTD・AIL・CVB・MJ)で、tasks.json全体(トップレベル+全subtasks)の中の最大番号+1にする。番号の再利用・飛ばし埋めはしない。
2. 書き込む直前に、tasks.json全体のIDを数え、重複が0件であることをPythonで確認する。重複が見つかったら書き込まずに報告する。
3. 同じ日に複数のルームが採番しうるので、採番前に必ず`git pull`で最新を取り込んでから番号を決める。pushが拒否されたら、pull後に番号を決め直す。
4. ID未採番(計画タブの【ID未採番】)の項目も、tasks.jsonに記録するときは必ずIDを振る。

確認用の例:

```python
import json, collections
t = json.load(open('data/tasks.json'))['tasks']
def walk(ts):
    for x in ts:
        yield x; yield from walk(x.get('subtasks') or [])
ids = [x.get('id') for x in walk(t)]
dups = [k for k, v in collections.Counter(ids).items() if v > 1]
assert not dups and all(ids), (dups, ids.count(None))
```

## 5. マネージャールームの日次ログ

- `data/manager-room-log.json`の`entries`へ、前日の会話(相談・決定・完了作業・未解決)を時系列で要約して追記する。新しいルームや他のルームへ引き継ぐときは、まずこのファイルを読む。
- 同じ処理で次も確認する: 完了なのにdetailが空のタスク、credit-log.jsonへの書き漏れ、AI最新情報のC-番号の採番、data/inbox/の取り込み待ち。(Task-WBS「各アプリ作成」へのコピーは2027-01-02に廃止、PTD-190。Task-WBSは読み取り専用の記録)詳しい手順はその定期処理の指示文が正本。
- 定期処理の紐付け先(session_id・trigger_id)はファイルに固定で書かず、`list_triggers`で確認する。

## 6. マネージャールームの作り直し(ローテーション)

2026-12-06、ユーザー指示「ルームが新しくなるときは古いルームの未完了タスクは必ずtask.jsonに明記してほしい」「0時の処理をその時は強制的に動かす」。12/03の作り直しでは未完了を引き継ぎメモ(manager-room-log.jsonのhandoffPlanItems)にだけ残し、【ID未採番】の項目がtasks.jsonに入らなかった反省から。

古いルームで行うこと:
1. 古いルームの日次ログ定期処理を`fire_trigger`ですぐに動かす(当日分も含めて記録する)。
2. 計画タブの未完了・相談中の項目を**全て**tasks.jsonに記録する。【ID未採番】の項目には4.の手順で新しいIDを振る。各タスクのnextActionに現在の状態(「ユーザー確認待ち: …」等)を書く。
3. manager-room-log.jsonに引き継ぎ用のエントリ(handoffPlanItems: 件名・説明欄)を追記する。
4. 上記をcommit・pushし、pushが成功したことを確認する。失敗したら新しいルームを作らずに報告する。

新しいルームを作るとき:
5. 新しいルームを作り、定期処理(日次ログ・CLAUDE.md定期確認)の紐付け先を新しいルームへ付け替える。`list_triggers`で紐付け先と有効状態を確認し、古いルーム側の定期処理は止める/消す。
6. 新しいルームでは、tasks.jsonの未完了タスクとhandoffPlanItemsから計画タブを作り直す(件名・説明欄・metadata.taskId)。
7. 新しいルームで、引き継いだ件数と、ユーザーに決めてほしいことを短く報告する。
