#!/usr/bin/env python3
"""タスクの文章整理(PTD-191、2027-01-02)の反映スクリプト。

書き直し案(proposals)を data/tasks.json に反映する。AIが作った案をそのまま信じず、次を機械で確かめる:
  - 変える項目の元の値は legacy に残す(復元できる。同じ項目を2回変えても最初の元の値を残す)
  - status・id・親子関係・checkHistory・note・detail は変えない(案に含まれていたらエラー)
  - 元の文章にあった数値(例: 74分・382分・0:37)が、整理後の文章か元から残る項目に残っているか(消えたら警告)
  - 根拠(basis)の無い推奨案は入れない(エラー)
  - 反映後に validate_tasks.py の検証を通す

案の形式(JSON、キー=タスクID):
  {"MJ-006": {"title": "...", "goal": "...", "currentSummary": "...", "blockers": ["..."],
              "nextAction": "短い1行", "nextActions": [{"title": "...", "assignee": "AI", "room": "..."}],
              "decision": {"reason": "短い要約", "questions": [...]}, "needsReview": "意味が曖昧な点(任意)"}}

使い方:
  python3 scripts/tasks/restructure_ptd191.py proposals.json [--write] [--tasks data/tasks.json]
  --write なしは確認だけ(差分の件数と警告を出す)。
"""
import argparse
import copy
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
from validate_tasks import validate  # noqa: E402

ALLOWED = {"title", "goal", "currentSummary", "blockers", "nextAction", "nextActions", "decision", "needsReview"}
FORBIDDEN = {"id", "status", "subtasks", "checkHistory", "note", "detail", "task", "priority", "schedule", "rooms", "issues"}
NUM = re.compile(r"\d+(?:[.:/]\d+)*")
TODAY = "2027-01-02"


def walk(ts):
    for x in ts or []:
        yield x
        yield from walk(x.get("subtasks"))


def texts(v):
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    return json.dumps(v, ensure_ascii=False)


def apply(data, proposals):
    errors, warnings, changed = [], [], []
    by = {x["id"]: x for x in walk(data["tasks"])}
    for tid, p in proposals.items():
        t = by.get(tid)
        if t is None:
            errors.append(f"{tid}: tasks.jsonにありません")
            continue
        bad = set(p) & FORBIDDEN
        if bad:
            errors.append(f"{tid}: 変えてはいけない項目が案に含まれている {sorted(bad)}")
            continue
        unknown = set(p) - ALLOWED
        if unknown:
            errors.append(f"{tid}: 想定外の項目 {sorted(unknown)}")
            continue
        before_all = " ".join(texts(t.get(k)) for k in ("task", "title", "goal", "nextAction", "currentSummary")) + " " + texts((t.get("decision") or {}).get("reason"))
        legacy = t.get("legacy") if isinstance(t.get("legacy"), dict) else {}
        new_legacy = dict(legacy)
        for k, v in p.items():
            if k == "needsReview":
                continue
            if k == "decision":
                d = copy.deepcopy(t.get("decision") or {"needed": False})
                if "reason" in v and v["reason"] != d.get("reason"):
                    new_legacy.setdefault("decision.reason", d.get("reason"))
                    d["reason"] = v["reason"]
                if "questions" in v:
                    for q in v["questions"]:
                        rec = q.get("recommendation")
                        if rec and rec.get("optionIds") and not (rec.get("basis") or "").strip():
                            errors.append(f"{tid}: {q.get('id')} の推奨案に根拠(basis)が無い(根拠の無い推奨は入れない)")
                        q.setdefault("status", "pending")
                        q.setdefault("revision", 1)
                    d["questions"] = v["questions"]
                t["decision"] = d
                continue
            if t.get(k) != v:
                if k in t and t.get(k) not in (None, "", []):
                    new_legacy.setdefault(k, t.get(k))
                t[k] = v
        if p.get("needsReview"):
            t["needsReview"] = p["needsReview"]
        if new_legacy != legacy:
            new_legacy.setdefault("savedAt", TODAY)
            new_legacy.setdefault("by", "PTD-191")
            t["legacy"] = new_legacy
        # 数値が消えていないか(整理後の文章+元から残る項目+legacy以外で探す)
        after_all = " ".join(texts(t.get(k)) for k in ("task", "title", "goal", "currentSummary", "blockers", "nextAction", "nextActions", "decision", "detail", "note"))
        lost = sorted({n for n in NUM.findall(before_all) if n not in after_all}, key=len, reverse=True)
        if lost:
            warnings.append(f"{tid}: 元の文章の数値が整理後に見当たらない {lost[:8]}(legacyには残っています)")
        changed.append(tid)
    return errors, warnings, changed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("proposals")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--tasks", default=os.path.join(ROOT, "data", "tasks.json"))
    a = ap.parse_args()
    data = json.load(open(a.tasks, encoding="utf-8"))
    proposals = json.load(open(a.proposals, encoding="utf-8"))
    errors, warnings, changed = apply(data, proposals)
    schema = json.load(open(os.path.join(ROOT, "data", "tasks.schema.json"), encoding="utf-8"))
    verr, _, _ = validate(data, schema)
    errors += verr
    for w in warnings:
        print("WARN:", w)
    for e in errors:
        print("ERROR:", e)
    print(f"案 {len(proposals)}件 / 反映対象 {len(changed)}件 / エラー {len(errors)}件 / 警告 {len(warnings)}件")
    if errors:
        return 1
    if a.write:
        with open(a.tasks, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
        print("書き込みました:", a.tasks)
    return 0


if __name__ == "__main__":
    sys.exit(main())
