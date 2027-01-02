# data/backup

PTD-190(タスクWBS刷新、2027-01-02)のデータ移行前のバックアップ。読み取り専用の記録で、画面やスクリプトからは読まない。

- `tasks-before-PTD-190-2027-01-02.json`: 移行直前のprogress-tracker-dashboard `data/tasks.json`(347件)
- `Task-WBS-tasks-f677d8a3042b75de91e0c2f2bcb5dea3897f9081.json`: 移行元 gurii-gabreh/Task-WBS の `data/tasks.json`(コミット f677d8a3042b75de91e0c2f2bcb5dea3897f9081)

移行スクリプト: `scripts/tasks/migrate_ptd190.py`

- `tasks-before-PTD-191-2027-01-02.json`: PTD-191(タスク詳細の文章整理)の反映前のdata/tasks.json。整理で変えた項目の元の値は各タスクの`legacy`にも残る。
