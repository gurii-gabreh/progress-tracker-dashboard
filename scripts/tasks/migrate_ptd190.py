#!/usr/bin/env python3
"""PTD-190 一回限りの移行: Task-WBS(gurii-gabreh/Task-WBS)の data/tasks.json にしか無い情報を
progress-tracker-dashboard の data/tasks.json(正本)へ移す(2027-01-02、ユーザー了承済みの設計①②)。

- 既存タスク: 項目・IDは消さない。status を6種類にそろえ、元の値は statusLegacy に残す。
  wbsCategory="アプリ作成" を付ける。Task-WBS「各アプリ作成」の start/plannedEnd/actualEnd を schedule へ。
- 勉強(36件)・ルーティン(1件)をトップレベルのタスクとして追加する。
  勉強側の STU-001〜005 は study-app 側(PTD)と重複するため STU-037〜041 へ付け替え、
  勉強側の本文中の参照も置き換える(旧IDは legacyId に残す)。
- studyPolicy・actualsLog・各大分類/グループの説明は tasks.json の wbs へ。

使い方:
  python3 scripts/tasks/migrate_ptd190.py --wbs <Task-WBSのtasks.json> --wbs-commit <commit> [--write]
  --write を付けないと書き込まずに結果だけ表示する(dry-run)。
"""
import argparse
import collections
import copy
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PTD = os.path.join(ROOT, "data", "tasks.json")
TODAY = "2027-01-02"

STATUS_MAP = {  # ユーザー了承(01/02 02:58「推奨の対応表で寄せる」)
    "進行中": "対応中",
    "検討中": "判断待ち",
    "中止(統合済み)": "中止",
    "スキップ": "中止",
    "未対応": "未着手",  # Task-WBS側
}
VALID = {"未着手", "対応中", "判断待ち", "保留", "完了", "中止"}
STU_REMAP = {"STU-001": "STU-037", "STU-002": "STU-038", "STU-003": "STU-039",
             "STU-004": "STU-040", "STU-005": "STU-041"}  # ユーザー了承(01/02 02:58)
STU_RE = re.compile(r"STU-00[1-5](?!\d)")
PRIORITY_MAP = {1: "高", 2: "中", 3: "低"}


def walk(ts):
    for x in ts or []:
        yield x
        yield from walk(x.get("subtasks"))


def wwalk(ts):
    for x in ts or []:
        yield x
        yield from wwalk(x.get("children"))


def norm_status(s):
    if s in VALID:
        return s, None
    if s in STATUS_MAP:
        return STATUS_MAP[s], s
    raise SystemExit(f"対応表に無いstatus: {s!r}")


def remap_text(s, counter):
    if not isinstance(s, str):
        return s

    def rep(m):
        counter[m.group(0)] += 1
        return STU_REMAP[m.group(0)]
    return STU_RE.sub(rep, s)


def schedule_of(node):
    return {"start": node.get("start"), "plannedEnd": node.get("plannedEnd"),
            "actualEnd": node.get("actualEnd"), "source": "Task-WBS(2027-01-02移行)"}


def migrate(ptd, wbs, wbs_commit):
    out = copy.deepcopy(ptd)
    report = collections.OrderedDict()
    roots = {r["title"]: r for r in wbs["roots"]}
    study, apps, routine = roots["勉強"], roots["各アプリ作成"], roots["ルーティン作業"]

    # 1. 既存タスク
    app_nodes = {x["taskId"]: x for x in wwalk([apps]) if x.get("taskId")}
    changed = collections.Counter()
    sched = 0
    for x in walk(out["tasks"]):
        new, legacy = norm_status(x.get("status"))
        if legacy:
            x["status"] = new
            x["statusLegacy"] = legacy
            changed[f"{legacy}→{new}"] += 1
        x.setdefault("wbsCategory", "アプリ作成")
        n = app_nodes.get(x["id"])
        if n and "schedule" not in x:
            x["schedule"] = schedule_of(n)
            sched += 1
    report["status変更"] = dict(changed)
    report["schedule付与(既存)"] = sched

    # 1b. 判断事項: nextActionが「ユーザー確認待ち」で始まるもの(ユーザー了承01/02 10:12
    #     「decisionへ移す・状態は変えない」)。理由=nextActionの文そのまま、開始日は記録が無いためnull。
    dec = []
    for x in walk(out["tasks"]):
        na = x.get("nextAction") or ""
        if re.match(r"^(検討中: )?ユーザー確認待ち", na) and "decision" not in x:
            x["decision"] = {"needed": True, "reason": na, "recommendation": "", "since": None}
            dec.append(x["id"])
    report["decision付与"] = dec

    existing = {x["id"] for x in walk(out["tasks"])}
    repl = collections.Counter()

    # 2. 勉強
    added = []
    groups = []
    for g in study.get("children") or []:
        groups.append({"name": g["title"], "subtitle": remap_text(g.get("subtitle", ""), repl),
                       "summary": remap_text(g.get("summary", ""), repl)})
        for n in wwalk(g.get("children")):
            if not n.get("taskId"):
                continue
            old = n["taskId"]
            nid = STU_REMAP.get(old, old)
            if nid in existing:
                raise SystemExit(f"付け替え後も重複: {nid}")
            st, legacy = norm_status(n.get("status") or "未対応")
            t = {
                "repo": "勉強", "id": nid, "task": n["title"],
                "priority": PRIORITY_MAP.get(n.get("priority"), "中"),
                "status": st,
                "updated": TODAY,
                "note": (f"Task-WBS「勉強 > {g['title']}」から移行(2027-01-02、PTD-190)。"
                         f"元ID: {old}" + (f"(study-appのタスクとIDが重複していたため{nid}へ付け替え。ユーザー了承01/02)" if old != nid else "")
                         + "。優先度はTask-WBS側が全件2だったため「中」とした。"),
                "detail": remap_text(n.get("summary", ""), repl),
                "subtitle": remap_text(n.get("subtitle", ""), repl),
                "wbsCategory": "勉強", "wbsGroup": g["title"],
                "legacyId": f"Task-WBS:{old}",
                "schedule": schedule_of(n),
                "issues": [], "checkHistory": [],
            }
            if legacy:
                t["statusLegacy"] = legacy
            added.append(t)
            existing.add(nid)
    # 3. ルーティン
    rgroups = []
    for g in routine.get("children") or []:
        rgroups.append({"name": g["title"], "subtitle": g.get("subtitle", ""), "summary": g.get("summary", "")})
        for n in wwalk(g.get("children")):
            if not n.get("taskId"):
                continue
            if n["taskId"] in existing:
                raise SystemExit(f"重複: {n['taskId']}")
            added.append({
                "repo": "ルーティン", "id": n["taskId"], "task": n["title"],
                "priority": PRIORITY_MAP.get(n.get("priority"), "中"),
                "status": "対応中", "updated": TODAY,
                "note": (f"Task-WBS「ルーティン作業 > {g['title']}」から移行(2027-01-02、PTD-190)。"
                         "Task-WBS側にstatusが無い(毎日の習慣で完了状態を持たない)ため、終了日が無い=継続中として「対応中」とした。"),
                "detail": n.get("summary", "") or "毎日の実施有無をroutine.completedDatesに記録する習慣タスク。",
                "wbsCategory": "ルーティン", "wbsGroup": g["title"],
                "legacyId": f"Task-WBS:{n['taskId']}",
                "routine": {"start": n.get("start"), "end": n.get("end"),
                            "completedDates": n.get("completedDates") or []},
                "issues": [], "checkHistory": [],
            })
            existing.add(n["taskId"])
    out["tasks"].extend(added)
    report["追加"] = collections.Counter(t["wbsCategory"] for t in added)
    report["追加ID"] = [t["id"] for t in added]

    # 4. wbs付帯情報
    sp = copy.deepcopy(wbs.get("studyPolicy") or {})
    for k, v in list(sp.items()):
        sp[k] = remap_text(v, repl)
    out["wbs"] = {
        "description": "WBS表示用の付帯情報。Task-WBS(gurii-gabreh/Task-WBS)から2027-01-02に移行(PTD-190)。以後の正本はこのファイル。",
        "migratedFrom": {"repo": "gurii-gabreh/Task-WBS", "path": "data/tasks.json", "commit": wbs_commit, "at": TODAY,
                         "stuRemap": STU_REMAP},
        "roots": [
            {"category": "アプリ作成", "subtitle": apps.get("subtitle", ""), "summary": apps.get("summary", ""), "groups": []},
            {"category": "勉強", "subtitle": remap_text(study.get("subtitle", ""), repl),
             "summary": remap_text(study.get("summary", ""), repl), "groups": groups},
            {"category": "ルーティン", "subtitle": routine.get("subtitle", ""), "summary": routine.get("summary", ""),
             "groups": rgroups},
        ],
        "studyPolicy": sp,
        "actualsLog": copy.deepcopy(wbs.get("actualsLog") or {}),
    }
    out["updatedAt"] = TODAY
    report["本文中のSTU参照置換"] = dict(repl)
    return out, report


def verify(before, after):
    """既存データが消えていないことを機械確認する"""
    b = {x["id"]: x for x in walk(before["tasks"])}
    a = {x["id"]: x for x in walk(after["tasks"])}
    problems = []
    for tid, x in b.items():
        y = a.get(tid)
        if y is None:
            problems.append(f"消えたID: {tid}")
            continue
        for k, v in x.items():
            if k == "status":
                if y.get("statusLegacy", y["status"]) != v:
                    problems.append(f"{tid}: status元値が一致しない")
            elif k == "subtasks":
                if [s["id"] for s in (v or [])] != [s["id"] for s in (y.get(k) or [])]:
                    problems.append(f"{tid}: subtasksの並びが違う")
            elif y.get(k) != v:
                problems.append(f"{tid}: {k} が変わった")
    hb = sum(len(x.get("checkHistory") or []) for x in b.values())
    ha = sum(len(a[t].get("checkHistory") or []) for t in b)
    if hb != ha:
        problems.append(f"checkHistory件数 {hb}→{ha}")
    top_b = [x["id"] for x in before["tasks"]]
    top_a = [x["id"] for x in after["tasks"]][:len(top_b)]
    if top_b != top_a:
        problems.append("既存トップレベルの並びが変わった")
    for k in before:
        if k not in ("tasks", "updatedAt") and before[k] != after.get(k):
            problems.append(f"トップレベル {k} が変わった")
    return problems, {"既存件数": len(b), "移行後件数": len(a), "checkHistory(既存)": f"{hb}→{ha}"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wbs", required=True)
    ap.add_argument("--wbs-commit", required=True)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    ptd = json.load(open(PTD, encoding="utf-8"))
    wbs = json.load(open(args.wbs, encoding="utf-8"))
    after, report = migrate(ptd, wbs, args.wbs_commit)
    problems, counts = verify(ptd, after)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from validate_tasks import validate
    schema = json.load(open(os.path.join(ROOT, "data", "tasks.schema.json"), encoding="utf-8"))
    errors, warnings, _ = validate(after, schema)
    print(json.dumps({"report": report, "counts": counts, "problems": problems,
                      "validateErrors": errors, "validateWarnings": len(warnings)}, ensure_ascii=False, indent=1, default=dict))
    if problems or errors:
        print("問題があるため書き込みません")
        return 1
    if args.write:
        with open(PTD, "w", encoding="utf-8") as f:
            json.dump(after, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("書き込みました:", PTD)
    return 0


if __name__ == "__main__":
    sys.exit(main())
