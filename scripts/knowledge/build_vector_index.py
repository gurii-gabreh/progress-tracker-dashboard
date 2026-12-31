#!/usr/bin/env python3
"""
data/vector-index.json を生成・更新するスクリプト。

CL-003(data/concept-log.json)で合意した方針の実装:
  - 既存の正本JSON(tasks.json[課題issues含む]・requirements.json[②〜⑦・過去事例との比較、2026-12-31追加]・
    concept-log.json・ai-list.json・
    ai-research-radarのresearch-log.json)には一切変更を加えない。
  - そこからチャンク(検索単位のテキスト断片)を抽出し、ローカルのオープン
    ソース埋め込みモデル(fastembed、sentence-transformers/paraphrase-
    multilingual-MiniLM-L12-v2)でベクトル化し、data/vector-index.jsonという
    別ファイルへ一方向で書き出す。
  - 外部AI企業のAPIキー・アカウント登録は一切不要(モデルはHugging Faceから
    一度だけダウンロードしてローカル実行するだけ)。2026-08-23、ユーザー指示
    によりGemini Embedding APIから切り替えた(外部AIベンダーへの依存自体を
    なくすため)。
  - 専用のベクトルDBは使わず、JSONファイル+検索時の総当たりコサイン類似度
    計算(scripts/knowledge/search_knowledge.py)で完結させる(無料で完結する
    ことを優先)。

再実行時は、内容が変わっていないチャンクの埋め込みを再利用し(コンテンツ
ハッシュで判定)、変化があった/新規のチャンクだけを埋め込み直す(モデル
推論の計算コストを抑えるため)。

実行方法:
  pip install fastembed
  python3 scripts/knowledge/build_vector_index.py
GitHub Actions(.github/workflows/build-vector-index.yml)から定期実行される想定。
"""
from __future__ import annotations

import hashlib
import json
import sys
import os

# 2026-12-31追加: Hugging FaceのXet経由のダウンロード先(cas-server.xethub.hf.co)はクラウドの
# Claude Codeセッションのネットワーク設定で許可されていないため、通常のダウンロード経路を使う
# (huggingface_hubの公式の環境変数。GitHub Actions上の動作には影響しない)。
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TASKS_JSON = REPO_ROOT / "data" / "tasks.json"
CONCEPT_LOG_JSON = REPO_ROOT / "data" / "concept-log.json"
REQUIREMENTS_JSON = REPO_ROOT / "data" / "requirements.json"
AI_LIST_JSON = REPO_ROOT / "data" / "ai-list.json"
OUTPUT_JSON = REPO_ROOT / "data" / "vector-index.json"

RESEARCH_LOG_URL = "https://raw.githubusercontent.com/gurii-gabreh/ai-research-radar/main/data/research-log.json"
SN_RESEARCH_ITEMS_URL = "https://raw.githubusercontent.com/gurii-gabreh/servicenow-sub-agent/main/data/research-items.json"

EMBED_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"


def load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def fetch_remote_json(url: str) -> dict:
    try:
        with urllib.request.urlopen(url, timeout=15) as res:
            return json.loads(res.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError) as e:
        print(f"警告: {url} の取得に失敗したためスキップします: {e}", file=sys.stderr)
        return {}


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def make_chunk(chunk_id: str, source: str, ref: str, text: str) -> dict | None:
    text = (text or "").strip()
    if not text:
        return None
    return {"id": chunk_id, "source": source, "ref": ref, "text": text, "hash": content_hash(text)}


def dedupe_chunk_ids(chunks: list[dict]) -> list[dict]:
    """同じidのチャンクが複数存在する場合(例: tasks.jsonに同じタスクIDが重複しているケース、
    2026-08-22時点でSSC-002が2件重複しているのを確認済み)、後発のものに#2・#3...を付けて
    idを一意にする。並び順は入力リストの順序に依存するため、抽出元(chunks_from_*)の走査順が
    実行のたびに変わらない限り安定する。"""
    seen: dict[str, int] = {}
    result = []
    for chunk in chunks:
        base_id = chunk["id"]
        seen[base_id] = seen.get(base_id, 0) + 1
        if seen[base_id] > 1:
            chunk = {**chunk, "id": f"{base_id}#{seen[base_id]}"}
        result.append(chunk)
    return result


# ---- チャンク抽出: data/tasks.json ----
def chunks_from_tasks(data: dict) -> list[dict]:
    chunks = []

    def walk(nodes):
        for node in nodes:
            repo = node.get("repo", "")
            task_id = node.get("id", "")
            title = node.get("task") or node.get("title") or ""
            detail = node.get("detail", "")
            note = node.get("note", "")
            parts = [p for p in [title, detail, note] if p]
            text = "\n".join(parts)
            chunk = make_chunk(
                chunk_id=f"tasks:{task_id or title[:40]}",
                source="tasks.json",
                ref=f"{repo}/{task_id}" if repo or task_id else title[:60],
                text=text,
            )
            if chunk:
                chunks.append(chunk)
            if node.get("subtasks"):
                walk(node["subtasks"])

    walk(data.get("tasks", []))
    return chunks


# ---- チャンク抽出: data/tasks.json の issues(課題管理表) ----
# 2026-12-31追加(PTD-182、過去事例照合の土台)。課題は1件ずつ別チャンクにする
# (埋め込みモデルは先頭128トークン程度しか見ないため、まとめると後ろの課題が検索に効かない)。
def chunks_from_task_issues(data: dict) -> list[dict]:
    chunks = []

    def walk(nodes, inherited_repo):
        for node in nodes:
            repo = node.get("repo") or inherited_repo or ""
            task_id = node.get("id", "")
            for idx, it in enumerate(node.get("issues") or []):
                if isinstance(it, str):
                    it = {"title": it, "content": it}
                issue_id = it.get("id") or f"{task_id}-{idx + 1}"
                parts = [f"[{repo}] {it.get('title', '')}", it.get("content", ""), it.get("resolution", "")]
                chunk = make_chunk(
                    chunk_id=f"issue:{issue_id}",
                    source="tasks.json issues",
                    ref=f"{repo}/{task_id}/{issue_id}",
                    text="\n".join(p for p in parts if p),
                )
                if chunk:
                    chunks.append(chunk)
            if node.get("subtasks"):
                walk(node["subtasks"], repo)

    walk(data.get("tasks", []), None)
    return chunks


# ---- チャンク抽出: data/requirements.json の②〜⑦と過去事例との比較 ----
# 2026-12-31追加(PTD-182)。回答1件ずつを別チャンクにする(理由は上と同じ)。
REQ_STAGES = ["basicDesign", "functionalRequirements", "detailedDesign", "designSpec", "test", "ops", "release"]


def chunks_from_requirements(data: dict) -> list[dict]:
    chunks = []
    for req in data.get("requirements", []):
        repo = req.get("repo", "")
        req_id = req.get("id", "")
        for stage in REQ_STAGES:
            for a in ((req.get(stage) or {}).get("answers") or []):
                chunk = make_chunk(
                    chunk_id=f"spec:{req_id}:{stage}:{a.get('n')}",
                    source="requirements.json",
                    ref=f"{repo}/{stage}#{a.get('n')}",
                    text=f"[{repo}] {a.get('question', '')}\n{a.get('answer', '')}",
                )
                if chunk:
                    chunks.append(chunk)
        for rv in req.get("pastCaseReviews") or []:
            parts = [f"[{repo}] {rv.get('proposal', '')}", rv.get("pastCaseSummary", ""), rv.get("countermeasure", ""), rv.get("postCheckResult", "")]
            chunk = make_chunk(
                chunk_id=f"review:{rv.get('id', '')}",
                source="requirements.json pastCaseReviews",
                ref=f"{repo}/{rv.get('id', '')}",
                text="\n".join(p for p in parts if p),
            )
            if chunk:
                chunks.append(chunk)
    return chunks


# ---- チャンク抽出: data/concept-log.json ----
def chunks_from_concept_log(data: dict) -> list[dict]:
    chunks = []
    for category in data.get("categories", []):
        for item in category.get("items", []):
            item_id = item.get("id", "")
            parts = [item.get("concept", ""), item.get("context", ""), item.get("note", "")]
            text = "\n".join(p for p in parts if p)
            chunk = make_chunk(
                chunk_id=f"concept-log:{item_id}",
                source="concept-log.json",
                ref=item_id,
                text=text,
            )
            if chunk:
                chunks.append(chunk)
    return chunks


# ---- チャンク抽出: data/ai-list.json ----
def chunks_from_ai_list(data: dict) -> list[dict]:
    chunks = []
    for i, item in enumerate(data.get("items", [])):
        text = "\n".join(f"{k}: {v}" for k, v in item.items() if v)
        chunk = make_chunk(
            chunk_id=f"ai-list:{i}",
            source="ai-list.json",
            ref=str(item.get("appName") or item.get("title") or item.get("name") or i),
            text=text,
        )
        if chunk:
            chunks.append(chunk)
    return chunks


# ---- チャンク抽出: ai-research-radarのresearch-log.json(リモート取得) ----
def chunks_from_research_log(data: dict) -> list[dict]:
    chunks = []
    for i, item in enumerate(data.get("items", [])):
        parts = [item.get("タイトル", ""), item.get("概要", ""), item.get("カテゴリ", "")]
        text = "\n".join(p for p in parts if p)
        chunk = make_chunk(
            chunk_id=f"research-log:{i}",
            source="research-log.json (ai-research-radar)",
            ref=item.get("ソースURL", "") or str(i),
            text=text,
        )
        if chunk:
            chunks.append(chunk)
    return chunks


# ---- チャンク抽出: servicenow-sub-agentのresearch-items.json(リモート取得) ----
def chunks_from_sn_research_items(data: dict) -> list[dict]:
    """PTD-058: ServiceNowが自動収集した生データは英語の断片が大量(2026-09-02時点で
    2,000件超)にあり、そのまま全件をチャンク化すると索引がノイズだらけになる。
    Claudeが日本語要約(summaryJa等)を付与済み=curated:trueの項目だけをナレッジ化する
    (curated:falseの生データは対象外。要約が進むにつれてチャンクも自然に増えていく)。

    2026-12-31追記(ユーザー指示「他の人の失敗談をもとに、AIの実装時も失敗した情報を考慮して
    実装してもらいたい」): 例外として、カテゴリ11(開発の失敗談・よくあるエラー)だけは
    curated:falseの生データ(タイトル+rawSummary)も対象にする。実装前の手順書(verify-first・
    *-kickoff・loop-design-check)から、作るものに似た他人の失敗をこの検索で引けるようにするため。
    カテゴリ11は失敗談専用の情報源(dev.to debugging/postmortem・Qiita・Zenn postmortem)なので、
    全件入れてもノイズになりにくい。sourceを分けて、未検証の生データであることを検索結果に出す。"""
    chunks = []
    categories = data.get("categories", {})
    for item in data.get("items", []):
        is_failure_story = str(item.get("category", "")) == "11"
        if not item.get("curated") and not is_failure_story:
            continue
        sys_id = item.get("sysId", "")
        if item.get("curated"):
            parts = [
                item.get("title", ""),
                categories.get(str(item.get("category", "")), ""),
                item.get("summaryJa", ""),
                "\n".join(item.get("pointsJa", []) or []),
                item.get("applicableTechJa", ""),
            ]
            source = "research-items.json (servicenow-sub-agent)"
        else:
            parts = [
                item.get("title", ""),
                categories.get("11", ""),
                (item.get("rawSummary", "") or "")[:1500],
            ]
            source = "research-items.json (servicenow-sub-agent・失敗談/未要約の生データ)"
        text = "\n".join(p for p in parts if p)
        chunk = make_chunk(
            chunk_id=f"sn-research-items:{sys_id}",
            source=source,
            ref=item.get("sourceUrl", "") or sys_id,
            text=text,
        )
        if chunk:
            chunks.append(chunk)
    return chunks


_embed_model_instance = None


def _get_embed_model():
    """fastembedのモデルは初回呼び出し時に1回だけロードする(以降は使い回す)。"""
    global _embed_model_instance
    if _embed_model_instance is None:
        from fastembed import TextEmbedding
        _embed_model_instance = TextEmbedding(model_name=EMBED_MODEL)
    return _embed_model_instance


def embed_text(text: str) -> list[float]:
    model = _get_embed_model()
    vec = next(model.embed([text[:8000]]))  # 過大なチャンクを安全側に切り詰める
    return round_vector(vec.tolist())


# 2026-12-31追加(PTD-182、ユーザー選択「数値を丸めて小さく」)。小数点以下5桁に丸めて
# vector-index.jsonのサイズを抑える(課題・仕様書の追加で約10MB→約24MBになる見込みだったため)。
EMBED_DECIMALS = 5


def round_vector(vec: list[float]) -> list[float]:
    return [round(float(x), EMBED_DECIMALS) for x in vec]


def main() -> int:
    all_chunks = []
    all_chunks += chunks_from_tasks(load_json(TASKS_JSON))
    all_chunks += chunks_from_task_issues(load_json(TASKS_JSON))
    all_chunks += chunks_from_requirements(load_json(REQUIREMENTS_JSON))
    all_chunks += chunks_from_concept_log(load_json(CONCEPT_LOG_JSON))
    all_chunks += chunks_from_ai_list(load_json(AI_LIST_JSON))
    all_chunks += chunks_from_research_log(fetch_remote_json(RESEARCH_LOG_URL))
    all_chunks += chunks_from_sn_research_items(fetch_remote_json(SN_RESEARCH_ITEMS_URL))
    all_chunks = dedupe_chunk_ids(all_chunks)

    existing = load_json(OUTPUT_JSON)
    existing_by_id = {c["id"]: c for c in existing.get("chunks", [])}

    result_chunks = []
    embedded_count = 0
    reused_count = 0
    for chunk in all_chunks:
        prior = existing_by_id.get(chunk["id"])
        if prior and prior.get("hash") == chunk["hash"] and prior.get("embedding"):
            # 内容が変わっていないので、既存の埋め込みをそのまま再利用する(API呼び出し節約)
            chunk["embedding"] = round_vector(prior["embedding"])  # 既存分も丸める(2026-12-31)
            reused_count += 1
        else:
            try:
                chunk["embedding"] = embed_text(chunk["text"])
                embedded_count += 1
            except Exception as e:  # noqa: BLE001 - 1件の失敗で全体を止めない
                print(f"警告: チャンク {chunk['id']} の埋め込みに失敗: {e}", file=sys.stderr)
                continue
        result_chunks.append(chunk)

    output = {
        "description": "既存の正本JSON(tasks.json[タスク本体と課題issues]・requirements.json[②〜⑦と過去事例との比較]・concept-log.json・ai-list.json・ai-research-radarのresearch-log.json・servicenow-sub-agentのresearch-items.json[日本語要約済みcurated:true、およびカテゴリ11(開発の失敗談)は未要約の生データも])から抽出したチャンクを、ローカルの埋め込みモデル(fastembed、sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2)でベクトル化したもの。scripts/knowledge/build_vector_index.pyによる自動生成。正本側は一切変更しない一方向の派生データ。検索はscripts/knowledge/search_knowledge.py(コサイン類似度の総当たり)で行う。外部AI企業のAPIキーは不要。",
        "model": EMBED_MODEL,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "chunkCount": len(result_chunks),
        "chunks": result_chunks,
    }
    OUTPUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT_JSON.open("w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"完了: 総チャンク数={len(result_chunks)} (新規/更新埋め込み={embedded_count}, 再利用={reused_count})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
