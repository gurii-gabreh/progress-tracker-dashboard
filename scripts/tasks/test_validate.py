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
