#!/usr/bin/env python3
"""画面のチェック・回答の記録(data/user-actions.json)を tasks.json へ反映する(PTD-192)。

流れ: 画面の「💾 更新」→ GAS が data/user-actions.json に記録を足す → GitHub Actions
(apply-user-actions.yml)がこのスクリプトを動かし、tasks.json の nextActions に反映する。

ユーザー指示(01/02・01/03): チェックした作業は完了として扱う。ユーザーの作業が全部済み、
未回答の質問も無ければ「判断待ち」を「対応中」に戻す(「完了」には自動でしない)。
ユーザー自身のチェック・回答は、AIだけがタスクを書き換える決まり(ルール35)の例外。

使い方: python3 scripts/tasks/apply_user_actions.py [--dry-run]
反映済みの記録は applied=true にして残す(消さない)。壊れた記録は error を書いて残す。
"""
import argparse
import datetime
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TASKS = os.path.join(ROOT, "data", "tasks.json")
ACTIONS = os.path.join(ROOT, "data", "user-actions.json")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from validate_tasks import validate  # noqa: E402

TID = re.compile(r"^[A-Z]+-\d{3,}$")
AID = re.compile(r"^[A-Z]+-\d{3,}-A\d+$")
AT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")


def walk(ts):
    for x in ts:
        yield x
        yield from walk(x.get("subtasks") or [])


def now_jst():
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime("%Y-%m-%dT%H:%M")


def check_event(e, by):
    if not TID.match(str(e.get("taskId", ""))):
        return "taskIdの形式が違う"
    if e["taskId"] not in by:
        return f"タスク{e['taskId']}が見つからない"
    if not AID.match(str(e.get("actionId", ""))) or not e["actionId"].startswith(e["taskId"] + "-"):
        return "actionIdの形式が違う"
    if e.get("status") not in ("done", "pending"):
        return "statusはdoneかpending"
    if not AT.match(str(e.get("at", ""))):
        return "atの形式が違う"
    ans = e.get("answer")
    if ans is not None and (not isinstance(ans, str) or len(ans) > 2000):
        return "answerは2000文字以内の文字列"
    t = by[e["taskId"]]
    if not any(a.get("id") == e["actionId"] for a in t.get("nextActions") or []):
        return f"作業項目{e['actionId']}が見つからない"
    return None


def settle(t):
    """ユーザーの作業が全部済んだら、ユーザー確認待ちを解消する。完了にはしない。"""
    acts = t.get("nextActions") or []
    user = [a for a in acts if a.get("assignee") == "ユーザー"]
    if not user or any(a.get("status") != "done" for a in user):
        return False
    dec = t.get("decision") or {}
    if any(q.get("status", "pending") == "pending" for q in dec.get("questions") or []):
        return False
    changed = False
    if t.get("status") == "判断待ち":
        t["status"] = "対応中"
        changed = True
    if dec.get("needed"):
        dec["needed"] = False
        dec["reason"] = (dec.get("reason") or "") + "(ユーザーの作業が画面ですべて完了)"
        changed = True
    ai = next((a for a in acts if a.get("assignee") == "AI" and a.get("status") != "done"), None)
    if changed or str(t.get("nextAction", "")).startswith("ユーザー確認待ち"):
        t["nextAction"] = f"AIの作業: {ai['title']}" if ai else "ユーザーの作業はすべて完了。AIが結果を確認する"
        changed = True
    return changed


def apply(tasks_data, actions_data):
    by = {t["id"]: t for t in walk(tasks_data["tasks"])}
    log, touched = [], set()
    for e in actions_data.get("events", []):
        if e.get("applied"):
            continue
        err = check_event(e, by)
        e["applied"] = True
        e["appliedAt"] = now_jst()
        if err:
            e["error"] = err
            log.append(f"× {e.get('id')}: {err}")
            continue
        t = by[e["taskId"]]
        a = next(a for a in t["nextActions"] if a.get("id") == e["actionId"])
        if e["status"] == "done":
            a.update(status="done", doneAt=e["at"], doneBy="ユーザー")
        else:
            a.update(status="pending", doneAt=None, doneBy=None)
        if e.get("answer") is not None:
            a["answer"] = e["answer"]
        t["updatedAt"] = max(t.get("updatedAt") or "", e["at"])
        t["updated"] = t["updatedAt"][:10]
        touched.add(t["id"])
        log.append(f"○ {e['id']}: {e['actionId']} → {e['status']}")
    for tid in sorted(touched):
        if settle(by[tid]):
            log.append(f"  {tid}: ユーザー確認待ちを解消(状態={by[tid]['status']})")
    return log


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--tasks", default=TASKS)
    ap.add_argument("--actions", default=ACTIONS)
    args = ap.parse_args()
    td = json.load(open(args.tasks, encoding="utf-8"))
    ad = json.load(open(args.actions, encoding="utf-8"))
    log = apply(td, ad)
    print("\n".join(log) or "反映する記録はありません")
    if not log:
        return 0
    schema = json.load(open(os.path.join(ROOT, "data", "tasks.schema.json"), encoding="utf-8"))
    errs, _warns = validate(td, schema)
    if errs:
        print("検証エラーのため書き込みません:\n" + "\n".join(errs[:20]))
        return 1
    if args.dry_run:
        return 0
    for path, data in ((args.tasks, td), (args.actions, ad)):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
