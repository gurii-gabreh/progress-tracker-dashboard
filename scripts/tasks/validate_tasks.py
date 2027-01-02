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
    for x, _ in all_:
        warnings.extend("文章: " + m for m in text_warnings(x))
    return errors, warnings, len(all_)


# ---- 文章の読みやすさの警告(PTD-191、2027-01-02) ----
# 登録を妨げないよう、すべて警告(終了コードに影響しない)。完了・中止のタスクは名前の長さだけ見る。
TITLE_MAX, SUMMARY_MAX = 30, 100
PACKED = re.compile(r"[①②③④⑤⑥⑦⑧⑨]")
CLOSED = {"完了", "中止"}


def _norm(s):
    return re.sub(r"\s+", "", str(s or ""))


def text_warnings(x):
    w, tid = [], x.get("id")
    name = x.get("title") or x.get("task") or ""
    if len(name) > TITLE_MAX:
        w.append(f"{tid}: タスク名が{len(name)}文字(目安{TITLE_MAX}文字以内。titleに短い名前を入れる)")
    if x.get("status") in CLOSED:
        return w
    cs = x.get("currentSummary") or ""
    if len(cs) > SUMMARY_MAX:
        w.append(f"{tid}: currentSummaryが{len(cs)}文字(目安{SUMMARY_MAX}文字以内)")
    d = x.get("decision") if isinstance(x.get("decision"), dict) else {}
    fields = {"title": x.get("title"), "goal": x.get("goal"), "currentSummary": cs,
              "nextAction": x.get("nextAction"), "decision.reason": d.get("reason")}
    seen = {}
    for k, v in fields.items():
        n = _norm(v)
        if len(n) >= 10:
            if n in seen:
                w.append(f"{tid}: {k} と {seen[n]} が同じ文章(1か所にまとめる)")
            seen.setdefault(n, k)
    for k in ("nextAction", "currentSummary", "decision.reason"):
        if len(PACKED.findall(str(fields.get(k) or ""))) >= 2:
            w.append(f"{tid}: {k} に①②…で複数の論点が詰め込まれている(decision.questions / nextActions に分ける)")
    qs = d.get("questions") or []
    qids = collections.Counter(q.get("id") for q in qs if isinstance(q, dict))
    for k, v in qids.items():
        if v > 1:
            w.append(f"{tid}: 質問ID {k} が{v}件")
    for q in qs:
        if not isinstance(q, dict):
            continue
        qid = q.get("id")
        if qid and not str(qid).startswith(f"{tid}-Q"):
            w.append(f"{tid}: 質問ID {qid} がタスクIDで始まっていない")
        opts = q.get("options") or []
        oids = [o.get("id") for o in opts if isinstance(o, dict)]
        for k, v in collections.Counter(oids).items():
            if v > 1:
                w.append(f"{tid}: {qid} の選択肢ID {k} が{v}件")
        if q.get("type") in ("single", "multi") and len(oids) < 2:
            w.append(f"{tid}: {qid} は選択式なのに選択肢が{len(oids)}件")
        rec = q.get("recommendation") or {}
        for oid in rec.get("optionIds") or []:
            if oid not in oids:
                w.append(f"{tid}: {qid} の推奨 {oid} が選択肢に無い")
        if rec.get("optionIds") and not (rec.get("reason") or "").strip():
            w.append(f"{tid}: {qid} の推奨に理由が無い")
        if len(PACKED.findall(str(q.get("question") or ""))) >= 2:
            w.append(f"{tid}: {qid} の質問に複数の論点が詰め込まれている")
    if d.get("needed") and not qs:
        w.append(f"{tid}: 判断待ちだが decision.questions が無い(質問ごとに分ける)")
    for a in x.get("nextActions") or []:
        if isinstance(a, dict) and len(PACKED.findall(str(a.get("title") or ""))) >= 2:
            w.append(f"{tid}: nextActions の1項目に複数の作業が詰め込まれている")
    return w


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    path = args[0] if args else os.path.join(ROOT, "data", "tasks.json")
    schema_path = os.path.join(ROOT, "data", "tasks.schema.json")
    try:
        data = json.load(open(path, encoding="utf-8"))
    except Exception as e:  # JSONとして読めない
        print(f"ERROR: JSONとして読めません: {e}")
        return 1
    schema = json.load(open(schema_path, encoding="utf-8")) if os.path.exists(schema_path) else None
    errors, warnings, n = validate(data, schema)
    show_all = "--all" in sys.argv
    text = [w for w in warnings if w.startswith("文章: ")]
    for w in warnings:
        if show_all or not w.startswith("文章: "):
            print("WARN:", w)
    if text and not show_all:
        kinds = collections.Counter(re.sub(r"[A-Z]+-\d+-Q\d+|\d+", "N", re.sub(r"^文章: [A-Z]+-\d+: ", "", w)).split("(")[0][:40] for w in text)
        print(f"WARN: 文章の読みやすさの警告 {len(text)}件(--all で全件表示)")
        for k, v in kinds.most_common(12):
            print(f"      {v:4d}件 {k}")
    for e in errors:
        print("ERROR:", e)
    print(f"tasks: {n}件 / エラー {len(errors)}件 / 警告 {len(warnings)}件")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
