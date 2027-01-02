#!/usr/bin/env python3
"""data/tasks.json の整合性チェック(PTD-190、2027-01-02)。

JSON Schema(data/tasks.schema.json)で書ける検証に加えて、次を確かめる:
  - ID重複(トップレベル+全subtasks)
  - 同じタスク×日付×ルームのcheckHistoryの重複
  - roomsのroomKey重複・mainが2件以上
  - decision.needed=true なのに reason が空
  - checkHistoryの start<=end

使い方:
  python3 scripts/tasks/validate_tasks.py [data/tasks.json]
終了コード: 0=問題なし、1=エラーあり(警告だけなら0)
"""
import collections
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def walk(ts, path=()):
    for x in ts or []:
        yield x, path
        yield from walk(x.get("subtasks"), path + (x.get("id"),))


def validate(data, schema=None):
    errors, warnings = [], []

    if schema is not None:
        try:
            import jsonschema
            v = jsonschema.Draft202012Validator(schema)
            for e in sorted(v.iter_errors(data), key=lambda e: list(e.absolute_path)):
                loc = "/".join(str(p) for p in e.absolute_path)
                errors.append(f"schema: {loc}: {e.message[:200]}")
        except ImportError:
            warnings.append("jsonschemaが入っていないためスキーマ検証を飛ばしました(pip install jsonschema)")

    tasks = data.get("tasks") or []
    all_ = list(walk(tasks))
    ids = [x.get("id") for x, _ in all_]
    for k, v in collections.Counter(ids).items():
        if v > 1:
            errors.append(f"ID重複: {k} が{v}件")

    keys = collections.Counter()
    for x, _ in all_:
        tid = x.get("id")
        for c in x.get("checkHistory") or []:
            if not isinstance(c, dict):
                errors.append(f"{tid}: checkHistoryに辞書でない要素")
                continue
            if c.get("room"):
                keys[(tid, c.get("date"), c.get("room"))] += 1
            s, e = c.get("start"), c.get("end")
            if s and e and s > e:
                errors.append(f"{tid}: checkHistory {c.get('date')} start {s} > end {e}")
        rooms = x.get("rooms") or []
        rk = collections.Counter(r.get("roomKey") for r in rooms)
        for k, v in rk.items():
            if v > 1:
                errors.append(f"{tid}: rooms に同じroomKeyが{v}件 ({k})")
        if sum(1 for r in rooms if r.get("main")) > 1:
            errors.append(f"{tid}: rooms のmainが2件以上")
        d = x.get("decision")
        if isinstance(d, dict) and d.get("needed") and not (d.get("reason") or "").strip():
            errors.append(f"{tid}: decision.needed=true なのに reason が空")
        u = x.get("updated")
        if u not in (None, "") and not DATE.match(str(u)):
            warnings.append(f"{tid}: updated が日付形式ではない ({u!r})")
    for k, v in keys.items():
        if v > 1:
            errors.append(f"checkHistory重複(タスク×日付×ルーム): {k} が{v}件")
    return errors, warnings, len(all_)


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "data", "tasks.json")
    schema_path = os.path.join(ROOT, "data", "tasks.schema.json")
    try:
        data = json.load(open(path, encoding="utf-8"))
    except Exception as e:  # JSONとして読めない
        print(f"ERROR: JSONとして読めません: {e}")
        return 1
    schema = json.load(open(schema_path, encoding="utf-8")) if os.path.exists(schema_path) else None
    errors, warnings, n = validate(data, schema)
    for w in warnings:
        print("WARN:", w)
    for e in errors:
        print("ERROR:", e)
    print(f"tasks: {n}件 / エラー {len(errors)}件 / 警告 {len(warnings)}件")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
