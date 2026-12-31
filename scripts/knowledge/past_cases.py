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

使い方:
  python3 scripts/knowledge/past_cases.py --repo study-app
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
            out.append({**it, "category": cat.get("label") or cat.get("key")})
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
    args = ap.parse_args()

    catalog = load("tech-stack-catalog.json")
    if args.list_tech:
        for s in catalog.get("systems") or []:
            print(f"{s.get('id')}: {s.get('name')}  キーワード={s.get('searchKeywords') or []}")
        return 0
    if not (args.repo or args.tech or args.keyword):
        ap.error("--repo・--tech・--keyword のどれか1つ以上を指定してください")

    issues = collect_issues(load("tasks.json").get("tasks") or [])
    reqs = load("requirements.json").get("requirements") or []
    specs = collect_spec_answers(reqs)
    reviews = collect_reviews(reqs)
    concepts = collect_concepts(load("concept-log.json"))
    pitfalls = (load("requirements.json").get("concerns") or {}).get("items") or []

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
        "keywordIssues": [i for i in issues if keywords and norm_repo(i["repo"]) not in target and hit(issue_text(i), keywords)],
        "keywordReviews": [r for r in reviews if keywords and norm_repo(r["repo"]) not in target and hit(json.dumps(r, ensure_ascii=False), keywords)],
        "keywordConcepts": [c for c in concepts if keywords and hit(" ".join(str(c.get(k) or "") for k in ("concept", "context", "note")), keywords)],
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


if __name__ == "__main__":
    sys.exit(main())
