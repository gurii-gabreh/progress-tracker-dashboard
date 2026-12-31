---
name: new-app-kickoff
description: Kick off the planning phase for a brand-new app idea via a voice/chat-triggered phrase, as an automated alternate entry point into the EXISTING "🆕 新規相談"(new-consultation)flow that dashboard.html's copy-paste template already defines — not a separate/duplicate procedure. Triggered by claude-voice-bridge's fixed skill phrase "【新規アプリ構想】new-app-kickoffスキルを呼び出して実行してください。" (sent via the "🔧 スキル呼び出し文言" template button, though users can also type it directly). Reuses the same knowledge sources, interview style, userProfile.patterns check, and a/b/c/d classification as the dashboard button's prompt template; the only addition is automating room creation with create_session instead of manual copy-paste.
---

# 新規アプリ構想の立ち上げ(New app kickoff)

## これは何か

claude-voice-bridge側から音声・チャットの固定フレーズで、既存の「🆕 新規相談」フロー
(dashboard.htmlの依頼文テンプレート、`buildNewConsultationPromptText()`、2026-08-08追加、
README運用ルール31)を起動するための**自動化された別入口**(2026-09-25追加)。

**重要**: これは新規相談フローとは別の、新しい手順ではない。当初(2026-09-25)、この点を
確認せずに独自の手順(基本設定・調査ナレッジ・実績ナレッジの確認→リポジトリ無しの新規ルーム作成)
を設計してしまい、既存の「🆕 新規相談」フローとほぼ同じ目的の車輪の再発明になっていたことが
判明した(ユーザー指摘、CLAUDE.mdルール23違反)。このSKILL.mdはその後、中身を既存フローに
合わせて作り直したもの。**手順・確認するナレッジ・分類方法は、dashboard.htmlの
`buildNewConsultationPromptText()`が生成するテンプレートと同一にすること。** 将来どちらかを
変更する場合は、もう一方も必ず同時に更新して内容を一致させる(乖離を防ぐため)。

このスキルが追加する価値は1点だけ: 従来は「テンプレート文をコピーして手動で新しいチャットに
貼り付ける」必要があったが、`create_session`で新規ルームの作成そのものを自動化する。

## 手順

0. **【2026-11-23追加】最初にChatGPTでもできることを案内する**(claude-core-rules.mdルール34、ユーザー指示)。聞き取りを始める前に、
   「要件定義はChatGPTの音声会話でもできます。場所はChatGPTのProject『アプリ開発』で、音声で聞き取り→最後に文字で
   『引き継ぎプロンプトを出して』と頼む→出た【実装引き継ぎ】をClaude Codeのマネージャールームに貼る、の流れです」と伝え、
   ChatGPTで行うか、このままClaudeで行うかを選んでもらう。ChatGPTを選んだら、ここで終了し、貼られたときに取り込む。

1. **固定フレーズで起動する**。claude-voice-bridgeのサイドパネル/モバイル版の「🔧 スキル呼び出し文言」に
   ある「新規アプリの構想を始める」ボタンから送信されるか、ユーザーが直接下記を入力する。
   ```
   【新規アプリ構想】new-app-kickoffスキルを呼び出して実行してください。
   ```
   誤発火防止のため、このスキルは固定フレーズでのみ起動する(自然文からのAI自動判断はしない)。

2. **`source_url`にprogress-tracker-dashboard自身
   (`https://github.com/gurii-gabreh/progress-tracker-dashboard`)を指定して`create_session`で
   新規ルームを作成する**。
   - 理由: ①progress-tracker-dashboardは`.claude/settings.json`の許可リストが既に整備済みで、
     承認待ちで止まりにくい。②手順3で確認するナレッジ(下記)がほぼ全てこのリポジトリ内にあり、
     コピー・二重管理が不要。
   - 新しく専用リポジトリを作る必要はない(構想が固まりコードを書き始める段階で初めて別途
     リポジトリを作成する。それはこのスキルの範囲外)。
   - タイトルは`<アプリ名(仮)または依頼内容の要約> 構想ルーム`のようにわかりやすくする。
   - 新規ルームはmanager-room(このセッション)とは別セッションになるため、「manager-room自身は
     構想の中身に踏み込まない」という役割分担は保たれる。

3. **新規ルームへ、以下の内容を`send_message`で伝える(`buildNewConsultationPromptText()`と
   同じ内容)**:
   1. まず下記を読み、関連する過去の実績・判断が無いか確認すること:
      - `data/ai-config.json`(AI基本設定)・`data/policy.json`(運用ポリシー)・`data/tasks.json`
        (過去の実装ナレッジ・issues)・`data/concept-log.json`(実装判断ログ)
      - `data/requirements.json`の`requirements`配列(過去の新規リポジトリ要件定義シート)と
        **`concerns`(陥りやすい問題の一覧。必ず確認すること)**
      - 参考として`gurii-gabreh/Knowledge-Dashboard`の`data/knowledge-index.json`
        (上記を横断集約した索引。ただし正本は常にprogress-tracker-dashboard側)
   2. **一度に全部聞かず、聞き取り形式(インタビュー形式)で、`data/requirements.json`の
      `interviewChecklist.items`を1つずつ順に確認する**(2026-09-25追加、ユーザー指示
      「確認する項目を統一したい」。2026-10-24変更、ユーザー指示「今相談していた最新仕様に
      統一して」を受け、項目を本ファイルへ直接ハードコードする方式をやめ、dashboard.html側の
      `buildNewConsultationPromptText()`と同じく`interviewChecklist`を都度読んで動的に項目数・
      内容を反映する方式に変更した。項目数・内容が変わっても、このSKILL.mdを都度書き換える
      必要がなくなる。2026-10-23時点で15項目(従来の基本10項目+IPA非機能要求グレード由来の
      セキュリティ・可用性・性能/拡張性・運用/保守性・移行性の5項目)。過去の実績・過去の
      要件定義シートで既に埋まる点は聞き直さない。**この段階では過去のトラブル事例との照合は
      行わず、まず全項目の回答を集め切ることを優先する**(2026-09-26変更、ユーザー指示
      「すべての項目確認してからでないと、また新たな懸念が出たりする」。1問ずつ照合すると、
      後の項目の回答で初めて見えてくる懸念を見落とすため)。
   2a. **全項目の回答が揃ったら、`data/requirements.json`の`interviewChecklist.babokPerspectives`
      (ビジネスアナリシス=BABOK v3の6つの知識エリア)の観点で、回答に抜けがないかを見直す**
      (2026-12-19追加、ユーザー指示「ビジネスアナリシスの考え方を要件定義の内容に観点として追加して」
      「要件定義を進める手順書にも組み込む」)。18項目の並び・項目名は変えない(質問を増やすのではなく
      観点として重ねる)。各観点の`relatedN`の回答で既に答えが出ていれば聞き直さず、抜けている観点だけを
      ユーザーに追加で1つずつ質問し、答えは該当するnの回答に書き添える。見直した結果(抜けが無かった場合も)
      は要件エントリの`note`に一言残す。事例はconcept-log.jsonのCL-073。
      **観点の最初に`rootProblem`(本当の問題の見極め)を必ず確認する**(2026-12-19追記、ユーザー指示
      「要件定義時は表面的な内容でなく、本当の問題を見極めるところを追加して」)。言われた要望・解決策の
      指定をそのまま受け取らず、「なぜ必要か」を重ねて聞き、根本の困りごとを言葉にしてから他の観点へ進む
      (claude-core-rules.mdルール15追記と同じ考え方。機能追加・改修の相談でも同様)。
   3. **全項目の回答が揃ったら、そこで初めて、回答全体をまとめて下記と照合する**
      (2026-09-26変更、順序をユーザー指示により「全項目確認→懸念点チェック」の2段階へ)。
      該当する事例が見つかったら、黙って進めずその場で指摘し、あわせて代替案を提示する。
      - `data/requirements.json`の`concerns`(陥りやすい問題の一覧。`confirmedByUser: true`の
        もののみ。ユーザー自身の思考の癖だけでなく、CLAUDE.mdルールの追加経緯・README記載の
        繰り返し違反から来る、実装・進め方そのものの陥りやすいパターンも含む)
      - `data/tasks.json`の`issues`(過去の実装で実際に起きた問題点)
      - `data/concept-log.json`(過去の設計判断・回避パターン)
      - `gurii-gabreh/servicenow-sub-agent`の`data/research-items.json`
        (AI/開発関連の外部調査ナレッジ。research-knowledge-lookupスキル・CLAUDE.mdルール26参照。
        `curated: true`のものを優先し、無ければ未検証の生データである旨を明記する)
      - `data/requirements.json`の過去の`requirements`配列(同種のアプリを過去に検討していないか)
      該当する`concerns`の項目が見えたら、「これまでの傾向・経緯からすると、こういう間違い・
      進み方になりやすいです」と、根拠(`source`・`observedIn`)を添えて指摘する(事実に基づき、
      押し付けがましくならないように)。ユーザーが新たに「確かにそうだ」と認めた傾向があれば、
      本人の了承を得た上で`concerns`へ追記してよい(AI側が一方的に決めつけて追加しない)。
      あわせて、**他人の失敗談(要件定義・設計の失敗)も確かめる**(2026-12-31追加、ユーザー指示「他の人の失敗談をもとに開発時に失敗しないようにしたい」「AI側の実装時も失敗した情報を考慮して実装してもらいたい」)。progress-tracker-dashboardで`python3 scripts/knowledge/search_knowledge.py "<作るもの・直すものを一文で>" --failures --top 5`を実行し(初回は`pip install fastembed`、検索モデルの初回ダウンロードあり)、servicenow-sub-agentが集めた他人の失敗談(カテゴリ11: dev.to・Qiita・Zennの障害振り返り・デバッグ記録)から似たものを探す。`--failures`を外せば、自分たちの教訓(concept-log.json)・過去のタスク(tasks.json)も同時に出る。当てはまる失敗があれば、その記事のURLを開いて中身を読み、「この失敗をしないために何を確かめるか」を懸念としてユーザーに伝え、`concernReview`に`{concernId: null, description, resolution}`として記録する(当てはまらなければ「該当なし」と書く)。失敗談の多くは未検証の生データ(英語が多い)なので参考扱いとし、採用するかは自分で判断する。回答には、参考にした記事と、採用した/しなかった理由を書く(ルール23と同じ考え方)。
   4. 聞き取りの中で、この相談が次のどれに当たるかを判断する:
      - a. 新規リポジトリが必要な話 → 要件定義シートとしてまとめる対象
      - b. 既存リポジトリのタスクで済む話 → 通常のタスクとして起票すれば足りる
      - c. 調査・確認だけで完結する話 → 調べて回答すれば終わり
      - d. その場で回答すれば終わる軽微な相談 → 記録は不要
   5. 出力の出し分け:
      - a: 聞き取りが十分固まったらシートの下書きを提示し、確定を得てから、下記の市場分析
        7ステップ(PEST→ファイブフォース→3C→SWOT→STP→4P→カスタマージャーニー)を**毎回必ず**
        実施する(2026-10-07追加、ユーザー指示「前にやった分析を要件定義時に盛り込めるか」
        「毎回必ず・全アプリ共通」「結果はrequirements.jsonに一緒にまとめたい」。詳細は
        `data/requirements.json`の`marketAnalysisFramework`参照)。AIが調査・Web検索して
        各ステップの下書きを作成し、ユーザーの確認・修正を得てから、全項目の回答とあわせて
        同じrequirementsエントリへ記録する。
        progress-tracker-dashboardの`data/requirements.json`の`requirements`配列へ1件追加して
        commit・push(**ユーザー指示により、聞き取った内容は必ずJSONデータへ記録しナレッジ化する**)。
        `answers`←各項目の回答をそのまま`{n, question, answer}`の配列として格納する
        (2026-09-26変更。以前はbackground/goals/decisions等の複数フィールドへ合成していたが、
        画面がJSONをそのまま映すだけで済むよう、interviewChecklistの項目と1対1対応する形に
        変更した。対象外・未確定の話が出た場合は、該当するnの`answer`内に書き添える)。
        `marketAnalysis`←市場分析7ステップの結論を`{pest, fiveForces, threeC, swot, stp, fourP,
        customerJourney}`としてそれぞれ文章で格納する(2026-10-07追加)。このとき、
        `data/requirements.json`の`requirements`配列の他のエントリに`marketAnalysis`を持つものが
        まだ1件も無かった場合(今回が初めての記録)は、あわせて`data/tasks.json`のPTD-070
        (「市場分析7ステップの実運用での初回検証待ち」)を`status: 完了`に更新し、`checkHistory`に
        今回のrepoとエントリIDを記録する(2026-10-10追加、ユーザー指示。すでに他のエントリで
        記録済みなら何もしない)。
        **`concernReview`←手順3で実際に浮かび上がった懸念を1件ずつ配列で
        記録する**(2026-09-26追加、ユーザー指示「懸念点については、相談した結果の最終的な
        回答も明記する仕様に」「相談途中に出てくる懸念は、全てJSON側に記録しナレッジとして
        使用できるように」)。`concerns`(既存の懸念点マスタ)と照合して該当したものは
        `{concernId, matchedBecause(なぜ該当したか), resolution(相談した結果、最終的にどう
        決着したか・どう回答したか)}`、`concerns`にまだ無い新規の懸念がその場で浮かび上がった
        場合も同様に`{concernId: null, description(浮かび上がった懸念の内容), resolution}`
        として**漏らさず記録する**(ユーザーが「確かにそうだ」と認め、他アプリにも当てはまる
        一般的な傾向だと判断できれば、`concerns`側へ新規追加してもよい)。`concerns`自体は
        一般化された問題の一覧、`concernReview`は「このアプリの相談で実際に出てきた懸念と、
        その解決内容」という個別記録)。
        あわせて対応するタスクを`data/tasks.json`へ起票する。
        **この`requirements.json`への記録だけで、progress-tracker-dashboardの📄開発資料タブ→
        📋要件定義に自動的に表示される**(2026-10-17追加、PTD-081/082/083。dashboard.html側が
        `data/requirements.json`を直接fetchして描画するビューアーのため、別途の書き込み・
        表示用データ作成は不要)。あわせて、実装が進み`data/tasks.json`にこのアプリのタスクと
        `checkHistory`が積み上がれば、同タブの🔀段階別フロー図にも自動で反映される(専用の
        フロー図用データファイルは持たず、`tasks.json`から都度生成する設計のため、
        タスク記録を通常通り`detail`/`note`/`checkHistory`へ埋めていれば追加作業は不要)。
      - b: `data/tasks.json`へ通常通り起票するだけでよい(要件定義シートは不要)
      - c・d: 記録不要。その場で調べて回答・相談に乗って終わってよい

3a. **新規ルームに「ルーム日次tasks.json記録」の定期実行を必ず設定する**(2026-11-21追加、ユーザー指示
   「ルーム毎に深夜に更新があればtasks.jsonに更新してほしい」「これ、実装ルームを作成するときのルームに
   設定しておいて」、PTD-138)。経緯: AI Lab構想ルームで11/08に行ったWBS改修5件がtasks.jsonに記録されず、
   マネージャールームの日次ログRoutineは自分の会話しか見返さないため拾えなかった(PTD-137として遡及記録)。
   他ルームの会話・右側の「計画」はそのルームの中からしか読めないため、各ルーム自身に記録させる。
   - `create_trigger`で`persistent_session_id`=作成したセッションID、
     `cron_expression`=`CRON_TZ=Asia/Tokyo 4x 23 * * *`(既存ルームと重ならない分を選ぶ。マネージャールームの
     日次ログ0:05より前に終わる時刻)、名前=`ルーム日次tasks.json記録(<ルーム名>)`で作成する。
   - プロンプトは既存の実例(`list_triggers`で「ルーム日次tasks.json記録」を検索、最初の実例は
     trig_01Wx8aAQBRpsUNBNmPz5mJXZ・trig_01WygZvt26TRNGcCGqgymnyH)と同じ内容にし、対象タスクIDだけ
     そのルーム用に書き換える。要点: 今日の会話・計画(TaskList)・今日のコミットを振り返る/更新が無ければ
     何もしない/あればtasks.jsonへ一括反映(checkHistory追加・note/detail/nextAction最新化・新規作業は新タスク・
     返事待ちはnextActionに明記)/statusを完了に変える判断はしない(ルール30)/Pythonで書いてmainへpush/
     承認が要る操作は使わない。
   - 2026-11-21追記: ルール14の4の追記により、作業中はtasks.json等へ記録せず、計画の項目のmetadataに
     taskId/detail/note/commits/checkedを書いておく方針になった。新しく作るルームのプロンプトでは、手順1の
     主な材料を「計画(TaskList)の各項目とそのmetadata」とし、不足分を会話・当日コミットで補う形にする。
     (最初の2件のトリガーは、他ルームのRoutineの指示文をマネージャールームから書き換えられない仕様のため
     初期版のまま。各ルームはCLAUDE.mdのルール14の4でmetadata運用を読むので実害は小さい。)
   - ルームを片付ける(archive)ときは、このトリガーも`delete_trigger`で一緒に消す。
   - 作成したtrigger_idは手順5の記録に含める。

4. **manager-room自身は構想の中身(要件定義・機能設計・技術選定など)に踏み込まない**。手順2〜3を
   終えたら、作成したセッションIDと新規ルームのタイトルをユーザーへ報告して完了とする。

   **チェイン(続けて②基本設計も相談するか聞く、2026-10-25追加)**: ただし、手順3-5aで①要件定義が
   `data/requirements.json`へ記録された直後は、その**新規ルーム自身**(作成したセッションの中)が、
   ユーザーへ「続けて②基本設計も相談しますか？」と尋ねる(ユーザー指示「要は続けてやりたいけど
   一気にはできないと思う。要件定義側には基本設計の方も続けて相談するかを聞くようにしておき、
   聞かれたら基本設計のスキルを実行」)。
   - 「はい」→ その同じルームで、新しいセッションを作らずに`basic-design-kickoff`スキル
     (`.claude/skills/basic-design-kickoff/SKILL.md`)の手順2以降をそのまま続けて実施する
     (対象アプリは今回確定したものを使うため、アプリ選択はスキップしてよい)。
   - 「いいえ」→ 従来通りここで終了する。
   manager-room(このルームを呼び出した側)は、この分岐の結果を待たずに手順5(記録)の報告を
   受けた時点で完了としてよい(分岐自体は新規ルーム側の対話で完結するため)。

5. **記録**: 実施した新規アプリ構想の立ち上げ(いつ・どのアプリ案・どのセッションID)を
   progress-tracker-dashboardの`data/concept-log.json`または`data/tasks.json`に記録する。
