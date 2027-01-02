#!/usr/bin/env python3
"""validate_tasks.py と task_update.py の操作の自己テスト(PTD-190)。
わざと壊したデータで検証が失敗すること、更新操作が重複を作らないことを確かめる。"""
import copy
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from validate_tasks import validate  # noqa: E402
from task_update import apply_ops  # noqa: E402

schema = json.load(open(os.path.join(ROOT, "data", "tasks.schema.json"), encoding="utf-8"))
base = {"tasks": [
    {"id": "TST-001", "task": "a", "status": "未着手", "priority": "中", "issues": [], "checkHistory": [],
     "subtasks": [{"id": "TST-002", "task": "b", "status": "完了", "priority": "低", "issues": []}]},
]}
fails = 0


def expect(name, data, ok):
    global fails
    errors, _, _ = validate(data, schema)
    good = (not errors) == ok
    print(("PASS" if good else "FAIL"), name, "" if good else errors[:3])
    fails += 0 if good else 1


expect("正常データ", base, True)
d = copy.deepcopy(base); d["tasks"][0]["subtasks"][0]["id"] = "TST-001"
expect("ID重複を検出", d, False)
d = copy.deepcopy(base); d["tasks"][0]["status"] = "進行中"
expect("6種類以外のstatusを検出", d, False)
d = copy.deepcopy(base); d["tasks"][0]["schedule"] = {"start": "-"}
expect("日付でない値(-)を検出", d, False)
d = copy.deepcopy(base); del d["tasks"][0]["task"]
expect("必須項目の欠落を検出", d, False)
d = copy.deepcopy(base); d["tasks"][0]["checkHistory"] = [{"date": "2027-01-02", "room": "R"}, {"date": "2027-01-02", "room": "R"}]
expect("タスク×日付×ルームの重複を検出", d, False)
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": ""}
expect("判断待ちの理由が空を検出", d, False)

# 文章の読みやすさの警告(PTD-191): エラーにはせず、警告で知らせる
def expect_warn(name, data, needle):
    global fails
    errors, warns, _ = validate(data, schema)
    good = not errors and any(needle in w for w in warns)
    print(("PASS" if good else "FAIL"), name, "" if good else (errors[:2], [w for w in warns][:3]))
    fails += 0 if good else 1


Q = {"id": "TST-001-Q1", "title": "基準", "question": "何分にしますか?", "type": "single",
     "options": [{"id": "A", "label": "15分"}, {"id": "B", "label": "30分"}], "revision": 1}
d = copy.deepcopy(base); d["tasks"][0]["title"] = "あ" * 31
expect_warn("31文字のタスク名を警告", d, "タスク名が31文字")
d = copy.deepcopy(base); d["tasks"][0]["nextAction"] = "同じ文章が二か所にあります"; d["tasks"][0]["decision"] = {"needed": True, "reason": "同じ文章が二か所にあります"}
expect_warn("同じ文章の重複を警告", d, "同じ文章")
d = copy.deepcopy(base); d["tasks"][0]["nextAction"] = "①Aを決める ②Bを決める"
expect_warn("①②の詰め込みを警告", d, "詰め込まれている")
q = copy.deepcopy(Q); q["recommendation"] = {"optionIds": ["C"], "reason": "x"}
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": "r", "questions": [q]}
expect_warn("存在しない推奨IDを警告", d, "推奨 C が選択肢に無い")
q = copy.deepcopy(Q); q["options"][1]["id"] = "A"
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": "r", "questions": [q]}
expect_warn("選択肢IDの重複を警告", d, "選択肢ID A が2件")
q = copy.deepcopy(Q); q["recommendation"] = {"optionIds": ["B"]}
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": "r", "questions": [q]}
expect_warn("理由の無い推奨を警告", d, "推奨に理由が無い")
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": "r", "questions": [copy.deepcopy(Q), copy.deepcopy(Q)]}
expect_warn("質問IDの重複を警告", d, "質問ID TST-001-Q1 が2件")
q = copy.deepcopy(Q); q["type"] = "ranking"
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": "r", "questions": [q]}
expect("未知の質問形式はスキーマで検出", d, False)
d = copy.deepcopy(base); d["tasks"][0]["nextActions"] = [{"title": "確認", "assignee": "誰か"}]
expect("担当が不正なnextActionsをスキーマで検出", d, False)
d = copy.deepcopy(base); d["tasks"][0]["decision"] = {"needed": True, "reason": "r", "questions": [copy.deepcopy(Q)]}; d["tasks"][0]["title"] = "短い名前"
errors, warns, _ = validate(d, schema)
good = not errors and not [w for w in warns if w.startswith("文章:")]
print(("PASS" if good else "FAIL"), "正しい質問は警告なし", "" if good else warns); fails += 0 if good else 1

# task_update の操作
d = copy.deepcopy(base)
apply_ops(d, [
    {"op": "history", "id": "TST-001", "entry": {"date": "2027-01-02", "summary": "x", "start": "10:00", "end": "11:00", "room": "R", "timeSource": "conversation"}},
    {"op": "history", "id": "TST-001", "entry": {"date": "2027-01-02", "summary": "y", "start": "09:00", "end": "10:30", "room": "R", "timeSource": "conversation"}},
    {"op": "room", "id": "TST-001", "room": {"roomKey": "session_A", "role": "マネージャールーム", "main": True, "active": True}},
    {"op": "room", "id": "TST-001", "room": {"roomKey": "session_B", "role": "作業・実装ルーム", "main": True, "active": True}},
    {"op": "room", "id": "TST-001", "room": {"roomKey": "session_A", "active": False}},
    {"op": "add", "parent": "TST-001", "task": {"id": "auto:TST", "task": "c", "status": "未着手", "priority": "中"}},
])
h = d["tasks"][0]["checkHistory"]
rooms = d["tasks"][0]["rooms"]
checks = [
    ("history同日同ルームは1件", len(h) == 1),
    ("historyのstartは早い方・endは遅い方", h[0]["start"] == "09:00" and h[0]["end"] == "11:00"),
    ("roomは2件(過去ルームを消さない)", len(rooms) == 2),
    ("mainは1件だけ", [r["roomKey"] for r in rooms if r.get("main")] == ["session_B"]),
    ("過去ルームはactive=false", rooms[0]["active"] is False),
    ("auto採番は最大+1", d["tasks"][0]["subtasks"][-1]["id"] == "TST-003"),
]
for name, ok in checks:
    print(("PASS" if ok else "FAIL"), name)
    fails += 0 if ok else 1
expect("操作後のデータが検証を通る", d, True)
print("失敗", fails, "件")
sys.exit(1 if fails else 0)
