#!/usr/bin/env python3
"""data/tasks.json 共通更新スクリプト(PTD-190、2027-01-02)。

どのルームのAIも、tasks.jsonの書き換えはこのスクリプトで行う:
  pull(最新化)→ 操作を適用 → 検証(validate_tasks.py)→ commit → push。
  pushが拒否されたら(他のルームが先に更新した)、自分のコミットを取り消して読み直し、
  最大 --retries 回まで同じ操作をやり直す。失敗したら終了コード1で「未反映」と表示する。

操作はJSONファイル(またはstdin)で渡す。配列の各要素が1操作:
  {"op": "set",     "id": "PTD-190", "fields": {"status": "対応中", "nextAction": "..."}}
        "touch": false を付けると更新日時(updatedAt・updated)を変えない。中身の変わらない機械的な移行
        (例: 作業項目へのID付与)だけに使う。付けないと、一覧の「更新日時が新しい順」が崩れる(PTD-192)
  {"op": "add",     "parent": null | "PTD-001", "task": {"id": "auto:PTD", "task": "...", ...}}
        id に "auto:<接頭辞>" を書くと、pull後の最大番号+1を採番する(room-records 4.)
  {"op": "history", "id": "PTD-190", "entry": {"date": "2027-01-02", "summary": "...",
                     "start": "09:00", "end": "10:00", "room": "...", "timeSource": "conversation"}}
        同じ date×room の件があれば start(早い方)/end(遅い方)/summary を更新し、増やさない
  {"op": "room",    "id": "PTD-190", "room": {"roomKey": "session_...", "role": "作業・実装ルーム",
                     "main": true, "active": true}}
        同じ roomKey があれば更新。main=true にすると他のルームの main は false になる。
        過去のルームは削除せず active=false にする(引き継ぎで消さない)。
  {"op": "decision","id": "PTD-190", "decision": {"needed": true, "reason": "...",
                     "recommendation": "...", "since": "2027-01-02"}}

使い方:
  python3 scripts/task_update.py ops.json -m "コミットメッセージ" [--dry-run] [--no-push]
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TASKS = os.path.join(ROOT, "data", "tasks.json")
REL = "data/tasks.json"
sys.path.insert(0, os.path.join(ROOT, "scripts", "tasks"))
from validate_tasks import validate  # noqa: E402


def git(*args, check=True):
    r = subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True)
    if check and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失敗: {r.stderr.strip()}")
    return r


def walk(ts):
    for x in ts or []:
        yield x
        yield from walk(x.get("subtasks"))


def find(data, tid):
    for x in walk(data["tasks"]):
        if x.get("id") == tid:
            return x
    raise KeyError(f"IDが見つかりません: {tid}")


def next_id(data, prefix):
    nums = [int(m.group(1)) for x in walk(data["tasks"])
            if (m := re.fullmatch(re.escape(prefix) + r"-(\d+)", x.get("id") or ""))]
    return f"{prefix}-{(max(nums) + 1 if nums else 1):03d}"


def now_jst():
    return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))


def keep_user_done(old_items, new_items):
    """ユーザーが画面でチェックした作業(doneBy=ユーザー)は、AIの更新で未完了に戻さない(PTD-192、ルール35)。"""
    done = {a.get("id"): a for a in (old_items or []) if a.get("id") and a.get("doneBy") == "ユーザー" and a.get("status") == "done"}
    out, seen = [], set()
    for a in new_items or []:
        if a.get("id") in done:
            a = {**a, **{k: done[a["id"]][k] for k in ("status", "doneAt", "doneBy", "answer") if k in done[a["id"]]}}
        seen.add(a.get("id"))
        out.append(a)
    out += [a for i, a in done.items() if i not in seen]  # 消されたチェック済み項目も残す
    return out


def stamp(t):
    n = now_jst()
    t["updatedAt"] = n.strftime("%Y-%m-%dT%H:%M")
    t["updated"] = n.strftime("%Y-%m-%d")


def apply_ops(data, ops):
    log = []
    for op in ops:
        kind = op.get("op")
        if kind == "set":
            t = find(data, op["id"])
            fields = dict(op["fields"])
            if "nextActions" in fields:
                fields["nextActions"] = keep_user_done(t.get("nextActions"), fields["nextActions"])
            t.update(fields)
            if op.get("touch", True):
                stamp(t)
            log.append(f"set {op['id']} {sorted(op['fields'])}{'' if op.get('touch', True) else ' (touch:false)'}")
        elif kind == "add":
            task = dict(op["task"])
            if str(task.get("id", "")).startswith("auto:"):
                task["id"] = next_id(data, task["id"][5:])
            task.setdefault("issues", [])
            task.setdefault("checkHistory", [])
            if op.get("parent"):
                p = find(data, op["parent"])
                p["subtasks"] = (p.get("subtasks") or []) + [task]
            else:
                data["tasks"].append(task)
            stamp(task)
            log.append(f"add {task['id']}")
        elif kind == "history":
            t = find(data, op["id"])
            stamp(t)
            e = op["entry"]
            hist = t.setdefault("checkHistory", [])
            same = [c for c in hist if c.get("date") == e.get("date") and c.get("room") == e.get("room") and e.get("room")]
            if same:
                c = same[0]
                if e.get("start") and (not c.get("start") or e["start"] < c["start"]):
                    c["start"] = e["start"]
                if e.get("end") and (not c.get("end") or e["end"] > c["end"]):
                    c["end"] = e["end"]
                for k in ("summary", "timeSource", "spans", "minutes"):
                    if e.get(k):
                        c[k] = e[k]
                log.append(f"history更新 {op['id']} {e.get('date')}")
            else:
                hist.append(e)
                log.append(f"history追加 {op['id']} {e.get('date')}")
        elif kind == "room":
            t = find(data, op["id"])
            stamp(t)
            r = op["room"]
            rooms = t.setdefault("rooms", [])
            cur = next((x for x in rooms if x.get("roomKey") == r["roomKey"]), None)
            if cur is None:
                cur = {"roomKey": r["roomKey"]}
                rooms.append(cur)
            cur.update(r)
            if r.get("main"):
                for x in rooms:
                    if x is not cur:
                        x["main"] = False
            log.append(f"room {op['id']} {r['roomKey']}")
        elif kind == "decision":
            t = find(data, op["id"])
            stamp(t)
            t["decision"] = op["decision"]
            log.append(f"decision {op['id']} needed={op['decision'].get('needed')}")
        else:
            raise ValueError(f"未知の操作: {kind}")
    return log


def load_schema():
    return json.load(open(os.path.join(ROOT, "data", "tasks.schema.json"), encoding="utf-8"))


def write(data):
    with open(TASKS, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ops", help="操作のJSONファイル(- でstdin)")
    ap.add_argument("-m", "--message", required=True)
    ap.add_argument("--branch", default="main")
    ap.add_argument("--retries", type=int, default=3)
    ap.add_argument("--dry-run", action="store_true", help="適用・検証だけして書き込まない")
    ap.add_argument("--no-push", action="store_true", help="commitまで(テスト用)")
    args = ap.parse_args()
    ops = json.load(sys.stdin if args.ops == "-" else open(args.ops, encoding="utf-8"))

    if args.dry_run:
        data = json.load(open(TASKS, encoding="utf-8"))
        log = apply_ops(data, ops)
        errors, _, _ = validate(data, load_schema())
        print("\n".join(log))
        print("検証エラー:" if errors else "検証OK", *errors[:20], sep="\n")
        return 1 if errors else 0

    if git("status", "--porcelain", "--", REL).stdout.strip():
        print("未反映: data/tasks.json に未コミットの変更があります。先にcommitするか退避してください")
        return 1

    for attempt in range(1, args.retries + 2):
        git("pull", "--rebase", "origin", args.branch)
        data = json.load(open(TASKS, encoding="utf-8"))
        log = apply_ops(data, ops)
        errors, _, _ = validate(data, load_schema())
        if errors:
            print("未反映: 検証エラーのため書き込みません", *errors[:20], sep="\n")
            return 1
        write(data)
        git("add", REL)
        git("commit", "-m", args.message)
        if args.no_push:
            print("\n".join(log), "\ncommitしました(pushなし)")
            return 0
        r = git("push", "origin", f"HEAD:{args.branch}", check=False)
        if r.returncode == 0:
            sha = git("rev-parse", "--short", "HEAD").stdout.strip()
            print("\n".join(log))
            print(f"反映しました: {sha}(GitHub上のmainに反映済み)")
            return 0
        print(f"push拒否({attempt}回目): 読み直して再試行します")
        git("reset", "--hard", "HEAD~1")
        time.sleep(2 * attempt)
    print("未反映: 再試行しても反映できませんでした。ユーザーへ「未反映」と報告してください")
    return 1


if __name__ == "__main__":
    sys.exit(main())
