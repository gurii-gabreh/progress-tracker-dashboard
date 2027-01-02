#!/usr/bin/env python3
"""apply_user_actions.py と task_update.py の「ユーザーのチェックを戻さない」の自己テスト(PTD-192)。"""
import copy
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from apply_user_actions import apply  # noqa: E402
from task_update import keep_user_done  # noqa: E402

BASE = {"tasks": [{
    "id": "AIL-001", "task": "親", "status": "判断待ち",
    "nextAction": "ユーザー確認待ち: 2件",
    "decision": {"needed": True, "reason": "2件の確認"},
    "nextActions": [
        {"id": "AIL-001-A1", "title": "表示を確認する", "assignee": "ユーザー", "status": "pending"},
        {"id": "AIL-001-A2", "title": "載せるアプリを指定する", "assignee": "ユーザー", "status": "pending", "answerType": "text"},
        {"id": "AIL-001-A3", "title": "作品集に載せる", "assignee": "AI", "status": "pending"},
    ],
    "subtasks": [{"id": "AIL-016", "task": "子", "status": "対応中"}],
}]}
fails = 0


def check(name, cond):
    global fails
    print(("PASS " if cond else "FAIL ") + name)
    fails += 0 if cond else 1


def ev(i, aid, st, at="2027-01-03T02:00", **kw):
    return {"id": f"UA-{i}", "at": at, "taskId": aid.rsplit("-A", 1)[0], "actionId": aid, "status": st, **kw}


# 1) 1件だけ完了 → 項目は完了、状態は判断待ちのまま
d = copy.deepcopy(BASE); a = {"events": [ev(1, "AIL-001-A1", "done")]}
apply(d, a); t = d["tasks"][0]
check("1件チェックで項目が完了・doneByユーザー・doneAt", t["nextActions"][0]["status"] == "done" and t["nextActions"][0]["doneBy"] == "ユーザー" and t["nextActions"][0]["doneAt"] == "2027-01-03T02:00")
check("1件だけでは判断待ちのまま", t["status"] == "判断待ち" and t["decision"]["needed"])
check("記録は反映済みになり残る", a["events"][0]["applied"] and len(a["events"]) == 1)
check("更新日時が入る", t["updatedAt"] == "2027-01-03T02:00" and t["updated"] == "2027-01-03")

# 2) 全部完了+回答 → 対応中に戻り、次はAIの作業。完了にはしない
a["events"].append(ev(2, "AIL-001-A2", "done", at="2027-01-03T02:05", answer="あとで見るメモ"))
apply(d, a); t = d["tasks"][0]
check("回答が記録される", t["nextActions"][1]["answer"] == "あとで見るメモ")
check("全部済んだら対応中・decision解消", t["status"] == "対応中" and t["decision"]["needed"] is False)
check("次にやることがAIの作業になる", t["nextAction"] == "AIの作業: 作品集に載せる")
check("自動で完了にはしない", t["status"] != "完了")

# 3) 未回答の質問があれば状態は変えない
d = copy.deepcopy(BASE); d["tasks"][0]["decision"]["questions"] = [{"id": "AIL-001-Q1", "status": "pending"}]
apply(d, {"events": [ev(1, "AIL-001-A1", "done"), ev(2, "AIL-001-A2", "done")]})
check("未回答の質問があれば判断待ちのまま", d["tasks"][0]["status"] == "判断待ち")

# 4) チェックを外す → 未完了に戻る
d = copy.deepcopy(BASE)
apply(d, {"events": [ev(1, "AIL-001-A1", "done"), ev(2, "AIL-001-A1", "pending", at="2027-01-03T02:10")]})
x = d["tasks"][0]["nextActions"][0]
check("チェックを外すと未完了に戻る", x["status"] == "pending" and x["doneAt"] is None and x["doneBy"] is None)

# 5) 壊れた記録・存在しない項目はerrorを書いて残し、tasksは変えない
d = copy.deepcopy(BASE)
a = {"events": [ev(1, "AIL-001-A9", "done"), {"id": "UA-2", "taskId": "<script>", "actionId": "x", "status": "done", "at": "x"},
                ev(3, "AIL-001-A1", "finish")]}
apply(d, a)
check("存在しない作業項目はerror", "見つからない" in a["events"][0].get("error", ""))
check("不正なtaskIdはerror", "形式" in a["events"][1].get("error", ""))
check("不正なstatusはerror", "status" in a["events"][2].get("error", ""))
check("壊れた記録ではtasksが変わらない", d == BASE)

# 6) 反映済みの記録は二重に反映しない
d = copy.deepcopy(BASE)
a = {"events": [dict(ev(1, "AIL-001-A1", "done"), applied=True)]}
check("反映済みは読み飛ばす", apply(d, a) == [] and d == BASE)

# 7) AIの更新(task_update.py set)がユーザーのチェックを戻さない
old = [{"id": "AIL-001-A1", "title": "表示を確認する", "assignee": "ユーザー", "status": "done", "doneBy": "ユーザー", "doneAt": "2027-01-03T02:00"}]
new = keep_user_done(old, [{"id": "AIL-001-A1", "title": "表示を確認する", "assignee": "ユーザー", "status": "pending"}])
check("AIがpendingで上書きしても完了のまま", new[0]["status"] == "done" and new[0]["doneBy"] == "ユーザー")
new = keep_user_done(old, [{"id": "AIL-001-A5", "title": "別の作業", "assignee": "AI"}])
check("AIが項目を消してもチェック済みは残る", any(a["id"] == "AIL-001-A1" and a["status"] == "done" for a in new))

print(f"{'NG' if fails else 'OK'}: 失敗 {fails}件")
sys.exit(1 if fails else 0)
