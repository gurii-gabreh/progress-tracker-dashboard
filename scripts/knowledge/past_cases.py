#!/usr/bin/env python3
"""
過去事例照合(past-case-review スキル)のための検索スクリプト。

2026-12-31、PTD-182(ユーザー指示「開発するときに過去の事例と比較するフェーズを作り、
その時の問題点を考慮しているかを考察できるようにしたい」)で作成。

なぜ別スクリプトか:
  scripts/knowledge/search_knowledge.py(意味検索)は、検索のたびに埋め込みモデル(fastembed)を
  Hugging Faceから読み込む。クラウドの作業ルームではその配信サーバーへ接続できず使えないことが
  2026-12-31に分かったため、外部モデルを使わず必ず動くキーワード+絞り込み検索をここで用意する。

検索対象(正本は一切変更しない。読み取りのみ):
  - data/tasks.json の各タスクの issues(課題管理表。subtasks は親の repo を継承)
  - data/requirements.json の ②基本設計〜⑦リリースの回答と pastCaseReviews(過去事例との比較)、
    concerns(陥りやすい問題 CN-xxx、新規アプリ構想で照合している一覧)
  - data/concept-log.json(横断の教訓)
  - data/tech-stack-catalog.json(技術ごとの懸念箇所・使っているアプリ)
  - 各アプリの data/error-log.json(--error-logs 指定時のみ、raw.githubusercontent.com から取得)

2段階で読む(2026-12-31追加、ユーザー指示「データ構造を必要な分だけ読む仕様に変えたい」。
検索結果をClaudeが読む量=クレジットを抑えるため):
  1段目(既定): ID・アプリ・状態・カテゴリ・題名だけの短い一覧と、分野・型ごとの件数
  2段目: --show ISS-049,CL-016 のように、関係ありそうなIDだけ全文を表示
  絞り込み: --domain(分野=concept-logの分類) --type(失敗の型) --status(未対応,保留 等) --limit
  カテゴリの定義は data/requirements.json の issueCategories。--full で従来の詳しい一覧

使い方:
  python3 scripts/knowledge/past_cases.py --repo study-app
  python3 scripts/knowledge/past_cases.py --type deploy --status 未対応,保留
  python3 scripts/knowledge/past_cases.py --show ISS-049,CL-016,CN-004
  python3 scripts/knowledge/past_cases.py --repo mirai-journal --tech gas --keyword 同期 --keyword 上書き
  python3 scripts/knowledge/past_cases.py --keyword 再デプロイ --json
  python3 scripts/knowledge/past_cases.py --list-tech
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA = REPO_ROOT / "data"
STAGES = [
    ("basicDesign", "②基本設計"),
    ("functionalRequirements", "③機能要件"),
    ("detailedDesign", "④詳細設計"),
    ("designSpec", "デザイン設計"),
    ("test", "⑤テスト"),
    ("ops", "⑥運用・保守"),
    ("release", "⑦リリース・移行"),
]
# GitHub上の名前と、tasks.json/requirements.json上の表記が違うもの(小文字で比較した上での別名)
REPO_ALIASES = {
    "task-wbs": "study-schedule",
    "prompt-manager": "prompt-manager",
}
ERROR_LOG_URL = "https://raw.githubusercontent.com/gurii-gabreh/{repo}/main/data/error-log.json"


def norm_repo(name: str | None) -> str:
    n = (name or "").strip().lower()
    return REPO_ALIASES.get(n, n)


def load(name: str) -> dict:
    p = DATA / name
    if not p.exists():
        return {}
    with p.open(encoding="utf-8") as f:
        return json.load(f)


def hit(text: str, keywords: list[str]) -> bool:
    t = (text or "").lower()
    return any(k.lower() in t for k in keywords)


def short(text: str, n: int = 140) -> str:
    s = " ".join((text or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


def collect_issues(tasks: list) -> list[dict]:
    out = []

    def walk(nodes, inherited):
        for node in nodes or []:
            repo = node.get("repo") or inherited
            for it in node.get("issues") or []:
                if isinstance(it, str):
                    it = {"title": it, "content": it}
                out.append({**it, "repo": repo, "taskId": node.get("id")})
            walk(node.get("subtasks"), repo)

    walk(tasks, None)
    return out


def issue_text(it: dict) -> str:
    return " ".join(str(it.get(k) or "") for k in ("title", "content", "resolution"))


def collect_spec_answers(reqs: list) -> list[dict]:
    out = []
    for r in reqs:
        for key, label in STAGES:
            for a in ((r.get(key) or {}).get("answers") or []):
                out.append({"repo": r.get("repo"), "reqId": r.get("id"), "stage": label, "n": a.get("n"),
                            "question": a.get("question", ""), "answer": a.get("answer", "")})
    return out


def collect_reviews(reqs: list) -> list[dict]:
    out = []
    for r in reqs:
        for rv in r.get("pastCaseReviews") or []:
            out.append({**rv, "repo": r.get("repo")})
    return out


def collect_concepts(cl: dict) -> list[dict]:
    out = []
    for cat in cl.get("categories") or []:
        for it in cat.get("items") or []:
            out.append({**it, "category": cat.get("label") or cat.get("key"), "categoryKey": cat.get("key")})
    return out


def find_techs(catalog: dict, queries: list[str]) -> list[dict]:
    found = []
    for s in catalog.get("systems") or []:
        names = [s.get("id", ""), s.get("name", "")] + list(s.get("searchKeywords") or [])
        if any(q.lower() in n.lower() for q in queries for n in names):
            found.append(s)
    return found


def fetch_error_log(repo: str) -> list[dict] | None:
    try:
        with urllib.request.urlopen(ERROR_LOG_URL.format(repo=repo), timeout=15) as res:
            data = json.loads(res.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError):
        return None
    if isinstance(data, list):
        return data
    return data.get("errors") or data.get("entries") or data.get("items") or []


def main() -> int:
    ap = argparse.ArgumentParser(description="過去事例照合の検索(外部モデル不要)")
    ap.add_argument("--repo", action="append", default=[], help="対象アプリ(複数可)。そのアプリの全課題・過去の比較を出す")
    ap.add_argument("--tech", action="append", default=[], help="技術(tech-stack-catalogのid・名前の一部、例: gas, pages, cloudflare)")
    ap.add_argument("--keyword", action="append", default=[], help="キーワード(複数可、どれか1つを含めば該当)")
    ap.add_argument("--error-logs", action="store_true", help="対象アプリのdata/error-log.jsonもGitHubから取得して表示")
    ap.add_argument("--json", action="store_true", help="JSONで出力")
    ap.add_argument("--list-tech", action="store_true", help="tech-stack-catalogの技術一覧を表示")
    ap.add_argument("--domain", default="", help="分野で絞る(カンマ区切り、例: server,db)。課題とconcept-logに効く")
    ap.add_argument("--type", default="", help="失敗の型で絞る(カンマ区切り、例: deploy,doc-drift)。課題に効く")
    ap.add_argument("--status", default="", help="課題の状態で絞る(カンマ区切り、例: 未対応,保留)")
    ap.add_argument("--limit", type=int, default=30, help="1つの見出しに出す最大件数(既定30)")
    ap.add_argument("--show", default="", help="全文を表示するID(カンマ区切り、ISS-/CL-/CN-/PCR-/技術id)")
    ap.add_argument("--full", action="store_true", help="従来の詳しい一覧(対応内容つき)で出す")
    ap.add_argument("--list-categories", action="store_true", help="カテゴリ(分野・型)の一覧を表示")
    args = ap.parse_args()

    catalog = load("tech-stack-catalog.json")
    if args.list_tech:
        for s in catalog.get("systems") or []:
            print(f"{s.get('id')}: {s.get('name')}  キーワード={s.get('searchKeywords') or []}")
        return 0
    reqdoc = load("requirements.json")
    cats = reqdoc.get("issueCategories") or {}
    if args.list_categories:
        for axis in ("domains", "types"):
            print(f"## {axis}")
            for k, v in (cats.get(axis) or {}).items():
                print(f"- {k}: {v}")
        return 0
    if args.show:
        return show_details([x.strip() for x in args.show.split(",") if x.strip()], catalog)
    split = lambda v: [x.strip() for x in v.split(",") if x.strip()]
    f_dom, f_typ, f_sta = split(args.domain), split(args.type), split(args.status)
    if not (args.repo or args.tech or args.keyword or f_dom or f_typ):
        ap.error("--repo・--tech・--keyword・--domain・--type のどれか1つ以上を指定してください")

    issues = collect_issues(load("tasks.json").get("tasks") or [])
    reqs = reqdoc.get("requirements") or []
    specs = collect_spec_answers(reqs)
    reviews = collect_reviews(reqs)
    concepts = collect_concepts(load("concept-log.json"))
    pitfalls = (reqdoc.get("concerns") or {}).get("items") or []

    def issue_ok(i: dict) -> bool:
        if f_dom and not set(f_dom) & set(i.get("domains") or []):
            return False
        if f_typ and not set(f_typ) & set(i.get("types") or []):
            return False
        if f_sta and (i.get("status") or "未対応") not in f_sta:
            return False
        return True

    issues = [i for i in issues if issue_ok(i)]
    if f_dom:
        concepts = [c for c in concepts if c.get("categoryKey") in f_dom]

    target = {norm_repo(r) for r in args.repo}
    techs = find_techs(catalog, args.tech) if args.tech else []
    keywords = list(args.keyword)
    tech_repos = set()
    for s in techs:
        keywords += list(s.get("searchKeywords") or [])
        tech_repos |= {norm_repo(u.get("repo")) for u in s.get("usedIn") or []}

    result = {
        "query": {"repo": args.repo, "tech": [s.get("id") for s in techs], "keywords": keywords},
        "repoIssues": [i for i in issues if norm_repo(i["repo"]) in target],
        "repoReviews": [r for r in reviews if norm_repo(r["repo"]) in target],
        "techConcerns": [{"id": s.get("id"), "name": s.get("name"), "concerns": s.get("concerns"),
                          "usedIn": [u.get("repo") for u in s.get("usedIn") or []]} for s in techs],
        "keywordIssues": [i for i in issues if norm_repo(i["repo"]) not in target and (
            (keywords and hit(issue_text(i), keywords)) or (not keywords and not target and (f_dom or f_typ)))],
        "keywordReviews": [r for r in reviews if keywords and norm_repo(r["repo"]) not in target and hit(json.dumps(r, ensure_ascii=False), keywords)],
        "keywordConcepts": [c for c in concepts if (keywords and hit(" ".join(str(c.get(k) or "") for k in ("concept", "context", "note")), keywords))
                            or (not keywords and f_dom)],
        "keywordPitfalls": [c for c in pitfalls if keywords and hit(json.dumps(c, ensure_ascii=False), keywords)],
        "keywordSpecs": [s for s in specs if keywords and hit(s["answer"], keywords)],
        "errorLogs": {},
    }
    if args.error_logs:
        for r in args.repo:
            result["errorLogs"][r] = fetch_error_log(r)

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    order = {"未対応": 0, "対応中": 1, "保留": 2, "解決済み": 3}
    if not args.full:
        return print_compact(result, args, techs, keywords, order)

    def print_issues(title: str, items: list[dict]) -> None:
        print(f"\n## {title}({len(items)}件)")
        for i in sorted(items, key=lambda x: (order.get(x.get("status"), 9), x.get("repo") or "", x.get("id") or "")):
            print(f"- {i.get('id') or '(ID無し)'} [{i.get('repo')}/{i.get('taskId')}] [{i.get('status') or '未対応'}] {short(i.get('title'), 80)}")
            if i.get("resolution"):
                print(f"    対応: {short(i.get('resolution'))}")

    def print_reviews(title: str, items: list[dict]) -> None:
        print(f"\n## {title}({len(items)}件)")
        for r in items:
            print(f"- {r.get('id')} [{r.get('repo')}/{r.get('taskId')}] {r.get('reviewedAt')} 案: {short(r.get('proposal'), 60)} / 過去事例: {r.get('pastCaseId')} / 判定: {r.get('risk')} / 実装後: {r.get('postCheckResult') or '未照合'}")

    print(f"検索条件: アプリ={args.repo or '指定なし'} 技術={[s.get('id') for s in techs] or '指定なし'} キーワード={keywords or '指定なし'}")
    if args.repo:
        print_issues("対象アプリの課題(全件)", result["repoIssues"])
        print_reviews("対象アプリの過去事例との比較", result["repoReviews"])
    for t in result["techConcerns"]:
        print(f"\n## 技術の懸念: {t['name']}(使っているアプリ: {', '.join(t['usedIn'])})\n- {t['concerns']}")
    if keywords:
        print_issues("他アプリの課題(キーワード一致)", result["keywordIssues"])
        print_reviews("他アプリの過去事例との比較(キーワード一致)", result["keywordReviews"])
        print(f"\n## 教訓 concept-log(キーワード一致)({len(result['keywordConcepts'])}件)")
        for c in result["keywordConcepts"]:
            print(f"- {c.get('id')} [{c.get('category')}] {short(c.get('concept'), 80)}")
        print(f"\n## 陥りやすい問題 concerns(キーワード一致)({len(result['keywordPitfalls'])}件)")
        for c in result["keywordPitfalls"]:
            print(f"- {c.get('id')} {short(c.get('trend'), 100)}")
        print(f"\n## 開発仕様書②〜⑦(キーワード一致)({len(result['keywordSpecs'])}件)")
        for s in result["keywordSpecs"][:40]:
            print(f"- [{s['repo']}] {s['stage']} #{s['n']} {short(s['answer'], 100)}")
        if len(result["keywordSpecs"]) > 40:
            print(f"  …ほか{len(result['keywordSpecs']) - 40}件(--json で全件)")
    for r, logs in result["errorLogs"].items():
        if logs is None:
            print(f"\n## error-log({r}): 取得できませんでした(ファイルが無いか、通信できない)")
        else:
            print(f"\n## error-log({r})({len(logs)}件)")
            for e in logs[-20:]:
                print(f"- {short(json.dumps(e, ensure_ascii=False), 160)}")
    return 0


def cat_label(i: dict) -> str:
    d = "/".join(i.get("domains") or []) or "-"
    t = "/".join(i.get("types") or []) or "未分類"
    return f"{d}|{t}"


def print_compact(result: dict, args, techs: list, keywords: list, order: dict) -> int:
    """1段目: 短い一覧だけを出す(全文は --show で読む)。"""
    from collections import Counter
    lim = args.limit

    def breakdown(items: list[dict]) -> str:
        dc = Counter(d for i in items for d in (i.get("domains") or ["-"]))
        tc = Counter(t for i in items for t in (i.get("types") or ["未分類"]))
        return ("分野: " + " ".join(f"{k}{v}" for k, v in dc.most_common()) +
                " / 型: " + " ".join(f"{k}{v}" for k, v in tc.most_common()))

    def issues_block(title: str, items: list[dict]) -> None:
        print(f"\n## {title}({len(items)}件)")
        if not items:
            return
        print(f"  {breakdown(items)}")
        for i in sorted(items, key=lambda x: (order.get(x.get("status"), 9), x.get("repo") or "", x.get("id") or ""))[:lim]:
            print(f"- {i.get('id') or '(ID無し)'} [{i.get('repo')}] [{i.get('status') or '未対応'}] [{cat_label(i)}] {short(i.get('title'), 60)}")
        if len(items) > lim:
            print(f"  …ほか{len(items) - lim}件(--domain/--type/--status で絞るか --limit で増やす)")

    print(f"検索条件: アプリ={args.repo or '-'} 技術={[s.get('id') for s in techs] or '-'} キーワード={keywords or '-'} "
          f"分野={args.domain or '-'} 型={args.type or '-'} 状態={args.status or '-'}")
    print("※ 1段目(一覧)です。関係ありそうなものだけ --show ID,ID で全文を読んでください。")
    if args.repo:
        issues_block("対象アプリの課題", result["repoIssues"])
        rv = result["repoReviews"]
        print(f"\n## 対象アプリの過去事例との比較({len(rv)}件)")
        for r in rv[:lim]:
            print(f"- {r.get('id')} [{r.get('status')}] 案: {short(r.get('proposal'), 40)} / 過去事例: {r.get('pastCaseId')}")
    for t in result["techConcerns"]:
        print(f"\n## 技術の懸念: {t['id']}(使っているアプリ{len(t['usedIn'])}件) {short(t['concerns'], 120)}  → 全文: --show {t['id']}")
    issues_block("他アプリの課題", result["keywordIssues"])
    if keywords:
        rv = result["keywordReviews"]
        if rv:
            print(f"\n## 他アプリの過去事例との比較({len(rv)}件)")
            for r in rv[:lim]:
                print(f"- {r.get('id')} [{r.get('repo')}] 案: {short(r.get('proposal'), 40)}")
    if keywords or args.domain:
        cs = result["keywordConcepts"]
        print(f"\n## 教訓 concept-log({len(cs)}件)")
        for c in cs[:lim]:
            print(f"- {c.get('id')} [{c.get('categoryKey')}] {short(c.get('concept'), 50)}")
        if len(cs) > lim:
            print(f"  …ほか{len(cs) - lim}件")
    if keywords:
        ps = result["keywordPitfalls"]
        print(f"\n## 陥りやすい問題 concerns({len(ps)}件)")
        for c in ps:
            print(f"- {c.get('id')} {short(c.get('trend'), 50)}")
        sp = result["keywordSpecs"]
        apps = Counter(s["repo"] for s in sp)
        print(f"\n## 開発仕様書②〜⑦のキーワード一致: {len(sp)}件(アプリ別: " + " ".join(f"{k}{v}" for k, v in apps.most_common(8)) + ")")
        print("  ※ 仕様書は件数だけ。必要なら --full か、該当アプリのrequirements.jsonを項目指定で読む")
    for r, logs in result["errorLogs"].items():
        if logs is None:
            print(f"\n## error-log({r}): 取得できませんでした")
        else:
            print(f"\n## error-log({r})({len(logs)}件、新しい5件)")
            for e in logs[-5:]:
                print(f"- {short(json.dumps(e, ensure_ascii=False), 100)}")
    return 0


def show_details(ids: list[str], catalog: dict) -> int:
    """2段目: 指定IDの全文を表示する。"""
    reqdoc = load("requirements.json")
    issues = {i.get("id"): i for i in collect_issues(load("tasks.json").get("tasks") or []) if i.get("id")}
    concepts = {c.get("id"): c for c in collect_concepts(load("concept-log.json"))}
    pitfalls = {c.get("id"): c for c in (reqdoc.get("concerns") or {}).get("items") or []}
    reviews = {r.get("id"): r for r in collect_reviews(reqdoc.get("requirements") or [])}
    techs = {s.get("id"): s for s in catalog.get("systems") or []}
    for key in ids:
        print(f"\n===== {key} =====")
        if key in issues:
            i = issues[key]
            print(f"アプリ: {i.get('repo')} / タスク: {i.get('taskId')} / 状態: {i.get('status')} / 分類: {cat_label(i)} / 起票: {i.get('createdAt')}")
            print(f"題名: {i.get('title')}\n内容: {i.get('content')}\n対応: {i.get('resolution') or '(記録なし)'}")
        elif key in concepts:
            c = concepts[key]
            print(f"[{c.get('category')}] {c.get('date')}\n{c.get('concept')}\n背景: {c.get('context')}\n内容: {c.get('note')}")
        elif key in pitfalls:
            print(json.dumps(pitfalls[key], ensure_ascii=False, indent=1))
        elif key in reviews:
            print(json.dumps(reviews[key], ensure_ascii=False, indent=1))
        elif key in techs:
            s = techs[key]
            print(f"{s.get('name')}\n懸念: {s.get('concerns')}\n条件: {s.get('conditions')}\n使っているアプリ: {[u.get('repo') for u in s.get('usedIn') or []]}")
        else:
            print("見つかりませんでした(ISS-/CL-/CN-/PCR-/技術idを指定)")
    return 0


if __name__ == "__main__":
    import signal
    if hasattr(signal, "SIGPIPE"):
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # | head 等で途中まで読んだときにエラーを出さない
    sys.exit(main())
