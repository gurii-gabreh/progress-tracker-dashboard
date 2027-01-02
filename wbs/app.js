/* タスクWBS(PTD-190、2027-01-02)
 * 閲覧専用。正本は ../data/tasks.json、ルーム一覧は ../data/ai-config.json の ai.roomRegistry。
 * 画面で編集はしない(登録・更新はAIが scripts/task_update.py で行う)。
 * 過去事例への対策: ISS-054(キャッシュ)→no-store+?t=、ISS-095(「-」を日付と誤認)→isDate、
 * ISS-243/090(スマホ崩れ)→760px以下はカード表示、ガントの固定列は幅を狭くする。
 */
"use strict";

const DATA_URL = "../data/tasks.json";
const CONFIG_URL = "../data/ai-config.json";
const REFRESH_MS = 5 * 60 * 1000;      // 自動更新の間隔
const STALE_MS = 60 * 1000;            // 画面に戻ったとき、これより古ければ取り直す
const STATUSES = ["判断待ち", "対応中", "未着手", "保留", "完了", "中止"];
const ST_ICON = { "未着手": "⚪", "対応中": "🟡", "判断待ち": "🔴", "保留": "⏸", "完了": "✅", "中止": "⛔" };
const CATS = ["アプリ作成", "勉強", "ルーティン"];
const CAT_ICON = { "アプリ作成": "🛠", "勉強": "📚", "ルーティン": "🔁" };
const PRI_ORDER = { "高": 0, "中": 1, "低": 2, "-": 3 };
const ROLES = ["マネージャールーム", "作業・実装ルーム", "タスク相談ルーム", "その他"];
const MAX_ROOM_LINKS = 1; // 一覧で直接見せるルーム数(残りは「＋n」)

const S = {
  data: null, registry: [], roomByKey: new Map(), roomByName: new Map(),
  nodes: [], byId: new Map(), loadedAt: null, loading: false, error: null,
  view: "list",
  f: { q: "", status: "", priority: "", repo: "", cat: "", account: "", room: "", overdue: false, unlinked: false, showDone: false, quick: "" },
  collapsed: new Set(),   // 折りたたんだカテゴリ・グループ("c:" / "g:")
  expanded: new Set(),    // 展開した親タスク("t:")
  openRooms: new Set(),   // 「＋n」を開いたタスク
  gantt: { scale: "week", range: "3m" },
  roomF: { account: "", role: "" },
  modal: null,
};

/* ---------- 小道具 ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function isDate(s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s); }
function parseD(s) { if (!isDate(s)) return null; const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function fmtD(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function shortD(s) { const d = parseD(s); return d ? `${d.getMonth() + 1}/${d.getDate()}` : ""; }
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function diffDays(a, b) { return Math.round((a - b) / 86400000); }
function today() { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
function hhmm(d) { return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
function roomUrl(key) { return `https://claude.ai/code/${encodeURIComponent(key)}`; }
function isClosed(st) { return st === "完了" || st === "中止"; }
function stBadge(st) { return `<span class="st st-${esc(st)}">${ST_ICON[st] || ""} ${esc(st)}</span>`; }
function priBadge(p) { return p && p !== "-" ? `<span class="pri pri-${esc(p)}">優先度:${esc(p)}</span>` : ""; }
function toast(msg) {
  const el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); el.textContent = msg;
  document.body.appendChild(el); setTimeout(() => el.remove(), 2200);
}
const TWISTY = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 1.5L7 5l-4 3.5"/></svg>`;

/* ---------- データ読み込み ---------- */
async function fetchJson(url) {
  const res = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} の取得に失敗しました(HTTP ${res.status})`);
  return res.json();
}

async function load({ quiet = false } = {}) {
  if (S.loading) return;
  S.loading = true;
  if (!quiet) setMeta("読み込み中…");
  try {
    const [data, cfg] = await Promise.all([fetchJson(DATA_URL), fetchJson(CONFIG_URL).catch(() => null)]);
    if (!data || !Array.isArray(data.tasks)) throw new Error("tasks.json の形式が想定と違います(tasks配列がありません)");
    S.data = data;
    S.registry = (cfg && cfg.ai && cfg.ai.roomRegistry && cfg.ai.roomRegistry.rooms) || [];
    S.registryMissing = !cfg;
    S.loadedAt = new Date();
    S.error = null;
    buildIndex();
    render();
    if (!S.modal) openFromHash();
    else if (S.modal.type === "task") renderTaskModalBody(S.modal.id);
  } catch (e) {
    S.error = e.message || String(e);
    render();
  } finally {
    S.loading = false;
    setMeta();
  }
}

function setMeta(text) {
  const el = $("#meta-text");
  if (text) { el.textContent = text; return; }
  if (!S.data) { el.textContent = S.error ? "取得失敗" : "読み込み中…"; return; }
  el.textContent = `データ更新: ${S.data.updatedAt || "不明"} ・ 取得 ${hhmm(S.loadedAt)}`;
}

/* ---------- 索引づくり ---------- */
function buildIndex() {
  S.roomByKey = new Map(S.registry.filter((r) => r.sessionId).map((r) => [r.sessionId, r]));
  S.roomByName = new Map(S.registry.filter((r) => r.name).map((r) => [r.name, r]));
  S.nodes = []; S.byId = new Map();
  const T = today();
  const walk = (list, parent, depth) => {
    (list || []).forEach((t, i) => {
      const repo = t.repo || (parent && parent.repo) || "";
      const cat = t.wbsCategory || (parent && parent.cat) || "アプリ作成";
      const group = cat === "アプリ作成" ? (repo || "(リポジトリ未設定)") : (t.wbsGroup || (parent && parent.group) || "その他");
      const n = { t, id: t.id, parent, depth, repo, cat, group, order: i, children: [] };
      S.nodes.push(n); S.byId.set(t.id, n);
      if (parent) parent.children.push(n);
      walk(t.subtasks, n, depth + 1);
    });
  };
  walk(S.data.tasks, null, 0);
  for (const n of S.nodes) {
    const sc = n.t.schedule || {};
    n.plannedEnd = isDate(sc.plannedEnd) ? sc.plannedEnd : null;
    n.start = isDate(sc.start) ? sc.start : null;
    n.actualEnd = isDate(sc.actualEnd) ? sc.actualEnd : null;
    n.overdue = !isClosed(n.t.status) && n.plannedEnd && parseD(n.plannedEnd) < T;
    n.delayDays = n.overdue ? diffDays(T, parseD(n.plannedEnd)) : null;
    n.decision = (n.t.decision && n.t.decision.needed) || n.t.status === "判断待ち";
    n.rooms = roomsOf(n.t);
    n.accounts = [...new Set(n.rooms.map((r) => r.account).filter(Boolean))];
  }
  // 子タスクからの集計(末端タスクの完了数。中止は分母から除く)
  const roll = (n) => {
    if (!n.children.length) {
      n.leaves = n.t.status === "中止" ? 0 : 1; n.doneLeaves = n.t.status === "完了" ? 1 : 0;
    } else {
      n.leaves = 0; n.doneLeaves = 0;
      n.children.forEach((c) => { roll(c); n.leaves += c.leaves; n.doneLeaves += c.doneLeaves; });
    }
    n.progress = n.children.length ? (n.leaves ? n.doneLeaves / n.leaves : null) : (n.t.status === "完了" ? 1 : null);
  };
  S.nodes.filter((n) => !n.parent).forEach(roll);
}

function roomsOf(t) {
  const out = [];
  for (const r of t.rooms || []) {
    const info = S.roomByKey.get(r.roomKey);
    out.push({
      key: r.roomKey, name: (info && info.name) || r.roomKey, role: r.role || (info && info.role) || "",
      account: (info && info.account) || "", main: !!r.main, active: r.active !== false && !!info, derived: false,
      lastAt: (info && (info.lastRecordedAt || info.createdAt)) || r.since || "",
    });
  }
  if (!out.length) {
    // rooms が未登録のときは、checkHistory に記録されたルーム名(実績)から引く。推測はしない。
    const seen = new Set();
    for (const c of [...(t.checkHistory || [])].reverse()) {
      if (!c || !c.room || seen.has(c.room)) continue;
      seen.add(c.room);
      const info = S.roomByName.get(c.room);
      out.push({
        key: info ? info.sessionId : "", name: c.room, role: (info && info.role) || "", account: (info && info.account) || "",
        main: false, active: !!info, derived: true, lastAt: c.date || "",
      });
    }
  }
  out.sort((a, b) => (b.main - a.main) || (b.active - a.active));
  return out;
}

/* ---------- 絞り込み ---------- */
function matches(n) {
  const f = S.f, t = n.t;
  const closed = isClosed(t.status);
  if (f.quick) {
    if (f.quick === "overdue" && !n.overdue) return false;
    if (f.quick === "判断待ち" && !n.decision) return false;
    if (!["overdue", "判断待ち"].includes(f.quick) && t.status !== f.quick) return false;
  } else if (!f.showDone && !f.status && closed) return false;
  if (f.status && t.status !== f.status) return false;
  if (f.priority && t.priority !== f.priority) return false;
  if (f.repo && n.repo !== f.repo) return false;
  if (f.cat && n.cat !== f.cat) return false;
  if (f.overdue && !n.overdue) return false;
  if (f.unlinked && n.rooms.length) return false;
  if (f.account && !(f.account === "__none" ? n.rooms.length && !n.accounts.length : n.accounts.includes(f.account))) return false;
  if (f.room && !n.rooms.some((r) => (r.key || r.name) === f.room)) return false;
  if (f.q) {
    const hay = [t.id, t.task, t.title, t.nextAction, t.detail, t.note, n.repo, n.group, t.legacyId].join("\n").toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
  }
  return true;
}
function filterActive() {
  const f = S.f;
  return !!(f.q || f.status || f.priority || f.repo || f.cat || f.account || f.room || f.overdue || f.unlinked || f.quick);
}
// 一致したノードと、その祖先(文脈として表示)を集める
function visibleSet() {
  const vis = new Set(), hit = new Set();
  for (const n of S.nodes) {
    if (!matches(n)) continue;
    hit.add(n);
    for (let p = n; p; p = p.parent) vis.add(p);
  }
  return { vis, hit };
}
function sortNodes(list) {
  return [...list].sort((a, b) => (STATUSES.indexOf(a.t.status) - STATUSES.indexOf(b.t.status)) || (a.order - b.order));
}

/* ---------- 共通部品 ---------- */
function roomLinks(n, { all = false } = {}) {
  if (!n.rooms.length) return `<span class="no-room">ルーム未紐づけ</span>`;
  const showAll = all || S.openRooms.has(n.id);
  const list = showAll ? n.rooms : n.rooms.slice(0, MAX_ROOM_LINKS);
  const links = list.map(roomLink).join("");
  const rest = n.rooms.length - list.length;
  const more = rest > 0 ? `<button type="button" class="room-more" data-more-rooms="${esc(n.id)}" aria-label="他${rest}件のルームを表示">＋${rest}</button>` : "";
  return links + more;
}
function roomLink(r) {
  const label = `${r.main ? "★" : ""}${r.name}`;
  const title = `${r.name}${r.account ? ` / ${r.account}` : ""}${r.role ? ` / ${r.role}` : ""}${r.derived ? "(対応履歴の記録から)" : ""}${r.active ? "" : "(過去のルーム)"}`;
  if (!r.key) return `<span class="room-link past" title="${esc(title)}">💬 ${esc(label)}${r.derived ? '<span class="derived-mark">(記録)</span>' : ""}</span>`;
  return `<a class="room-link${r.active ? "" : " past"}" href="${roomUrl(r.key)}" target="_blank" rel="noopener" title="${esc(title)} — Claudeで開く" data-room-link>💬 ${esc(label)} ↗${r.derived ? '<span class="derived-mark">(記録)</span>' : ""}</a>`;
}
function progHtml(n) {
  if (n.children.length) {
    if (n.progress == null) return `<span class="muted">—</span>`;
    const pct = Math.round(n.progress * 100);
    return `<div class="prog" title="子タスク ${n.doneLeaves}/${n.leaves} 完了"><div class="prog-bar"><span style="width:${pct}%"></span></div><span>${pct}%</span></div>`;
  }
  return n.t.status === "完了" ? `<div class="prog"><div class="prog-bar"><span style="width:100%"></span></div><span>100%</span></div>` : `<span class="muted">—</span>`;
}
function dueHtml(n) {
  if (!n.plannedEnd) return `<span class="muted">—</span>`;
  if (n.overdue) return `<span class="late" title="期限 ${esc(n.plannedEnd)}(${n.delayDays}日超過)">⚠ ${esc(shortD(n.plannedEnd))} +${n.delayDays}日</span>`;
  return `<span title="期限 ${esc(n.plannedEnd)}">${esc(shortD(n.plannedEnd))}</span>`;
}
function nextHtml(n) {
  const na = (n.t.nextAction || "").split("\n")[0];
  if (!na) return "";
  return `<div class="next-line" title="${esc(na)}"><b>次:</b> ${esc(na)}</div>`;
}

/* ---------- 描画の入口 ---------- */
function render() {
  document.querySelectorAll(".view-btn").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === S.view)));
  const banner = $("#banner");
  if (S.error && S.data) {
    banner.innerHTML = `<div class="banner error" role="alert">⚠ 最新データの取得に失敗しました(${esc(S.error)})。表示は ${hhmm(S.loadedAt)} に取得したデータです。<button type="button" class="icon-btn" data-action="reload">再試行</button></div>`;
  } else banner.innerHTML = S.registryMissing && S.data ? `<div class="banner info">ルーム一覧(ai-config.json)を取得できなかったため、ルーム名・アカウントは表示されません。</div>` : "";
  const view = $("#view");
  if (!S.data) {
    view.innerHTML = S.error
      ? `<div class="banner error" role="alert">⚠ タスクデータを取得できませんでした(${esc(S.error)})。0件ではなく、読み込みに失敗しています。<br><button type="button" class="btn-secondary" data-action="reload">再試行</button></div>`
      : `<div class="loading">読み込み中…</div>`;
    return;
  }
  const dc = S.nodes.filter((n) => n.decision && !isClosed(n.t.status)).length;
  const dcEl = $("#decision-count"); dcEl.hidden = !dc; dcEl.textContent = dc;
  ({ list: renderList, rooms: renderRooms, gantt: renderGantt, decisions: renderDecisions, admin: renderAdmin })[S.view](view);
}

/* ---------- 📋 タスク一覧 ---------- */
function renderList(view) {
  const all = S.nodes;
  const cnt = (fn) => all.filter(fn).length;
  const chips = [
    ["対応中", cnt((n) => n.t.status === "対応中")],
    ["判断待ち", cnt((n) => n.decision && !isClosed(n.t.status))],
    ["未着手", cnt((n) => n.t.status === "未着手")],
    ["overdue", cnt((n) => n.overdue), "遅延"],
    ["完了", cnt((n) => n.t.status === "完了")],
  ];
  const repos = [...new Set(all.map((n) => n.repo).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  const accounts = [...new Set(S.registry.map((r) => r.account).filter(Boolean))].sort();
  const roomOpts = roomOptionList();
  const f = S.f;
  const sel = (name, label, opts, val) => `<select data-f="${name}" aria-label="${label}"><option value="">${label}: すべて</option>${opts.map(([v, l]) => `<option value="${esc(v)}"${val === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;

  const nActive = ["status", "priority", "repo", "cat", "account", "room", "overdue", "unlinked", "showDone"].filter((k) => f[k]).length;
  const { vis, hit } = visibleSet();
  const auto = filterActive();
  let rows = "", cards = "";
  for (const cat of CATS) {
    const catNodes = S.nodes.filter((n) => n.cat === cat && vis.has(n));
    if (!catNodes.length) continue;
    const cKey = `c:${cat}`, cOpen = !S.collapsed.has(cKey);
    const catHit = catNodes.filter((n) => hit.has(n)).length;
    rows += `<tr class="row-cat"><td colspan="5"><div class="name-cell"><button type="button" class="twisty" data-toggle="${esc(cKey)}" aria-expanded="${cOpen}" aria-label="${esc(cat)}を開閉">${TWISTY}</button><span>${CAT_ICON[cat]} ${esc(cat)}<span class="group-meta">${catHit}件</span></span></div></td></tr>`;
    cards += `<div class="card-group cat"><button type="button" class="twisty" data-toggle="${esc(cKey)}" aria-expanded="${cOpen}" aria-label="${esc(cat)}を開閉">${TWISTY}</button>${CAT_ICON[cat]} ${esc(cat)} <span class="group-meta">${catHit}件</span></div>`;
    if (!cOpen) continue;
    const groups = [...new Set(catNodes.map((n) => n.group))].sort((a, b) => a.localeCompare(b, "ja"));
    for (const g of groups) {
      const top = sortNodes(catNodes.filter((n) => n.group === g && !n.parent));
      if (!top.length) continue;
      const gKey = `g:${cat}/${g}`, gOpen = !S.collapsed.has(gKey);
      const gAll = S.nodes.filter((n) => n.cat === cat && n.group === g);
      const gActive = gAll.filter((n) => !isClosed(n.t.status)).length;
      const gDone = gAll.filter((n) => n.t.status === "完了").length;
      const gMeta = `未完了${gActive}・完了${gDone}`;
      rows += `<tr class="row-group"><td colspan="5"><div class="name-cell"><button type="button" class="twisty" data-toggle="${esc(gKey)}" aria-expanded="${gOpen}" aria-label="${esc(g)}を開閉">${TWISTY}</button><span>${esc(g)}<span class="group-meta">${gMeta}</span></span></div></td></tr>`;
      cards += `<div class="card-group"><button type="button" class="twisty" data-toggle="${esc(gKey)}" aria-expanded="${gOpen}" aria-label="${esc(g)}を開閉">${TWISTY}</button>${esc(g)} <span class="group-meta">${gMeta}</span></div>`;
      if (!gOpen) continue;
      const emit = (n, depth) => {
        const kids = sortNodes(n.children.filter((c) => vis.has(c)));
        const tKey = `t:${n.id}`;
        const open = kids.length && (S.expanded.has(tKey) || (auto && !S.collapsed.has(tKey)));
        const tw = kids.length ? `<button type="button" class="twisty" data-toggle="${esc(tKey)}" aria-expanded="${!!open}" aria-label="子タスク${kids.length}件を開閉">${TWISTY}</button>` : `<span class="twisty-space"></span>`;
        const dim = hit.has(n) ? "" : ' style="opacity:.6"';
        const flag = n.t.decision && n.t.decision.needed ? `<span class="decision-flag">要判断</span>` : "";
        rows += `<tr class="row-task" tabindex="0" data-open="${esc(n.id)}"${dim}>
          <td><div class="name-cell" style="padding-left:${depth * 18}px">${tw}<div class="name-main"><div class="task-name"><span class="task-id">${esc(n.id)}</span>${esc(n.t.task || n.t.title)}${flag}</div>${nextHtml(n)}</div></div></td>
          <td>${stBadge(n.t.status)}<div>${priBadge(n.t.priority)}</div></td>
          <td><div class="rooms-cell">${roomLinks(n)}</div></td>
          <td>${dueHtml(n)}</td>
          <td>${progHtml(n)}</td></tr>`;
        cards += `<div class="card" tabindex="0" data-open="${esc(n.id)}"${dim} style="${depth ? `margin-left:${Math.min(depth, 3) * 14}px;` : ""}${hit.has(n) ? "" : "opacity:.6"}">
          <div class="card-top"><div class="card-title"><span class="task-id">${esc(n.id)}</span>${esc(n.t.task || n.t.title)}${flag}</div><span class="card-chev" aria-hidden="true">›</span></div>
          <div class="card-line">${stBadge(n.t.status)} ${priBadge(n.t.priority)} <span>📅 ${dueHtml(n)}</span></div>
          ${n.t.nextAction ? `<div class="card-next">次: ${esc((n.t.nextAction || "").split("\n")[0])}</div>` : ""}
          ${n.children.length ? progHtml(n) : ""}
          <div class="card-line rooms-cell">${roomLinks(n)}</div>
          ${kids.length ? `<button type="button" class="card-toggle" data-toggle="${esc(tKey)}" aria-expanded="${!!open}">${open ? "▼" : "▶"} 子タスク ${kids.length}件</button>` : ""}
        </div>`;
        if (open) kids.forEach((c) => emit(c, depth + 1));
      };
      top.forEach((n) => emit(n, 0));
    }
  }
  const hitCount = hit.size;
  view.innerHTML = `
    <div class="summary" role="group" aria-label="件数(押すと絞り込み)">
      ${chips.map(([k, v, label]) => `<button type="button" class="sum-chip${k === "overdue" ? " late" : ""}" data-quick="${k}" aria-pressed="${f.quick === k}">${k === "overdue" ? "⚠" : ST_ICON[k] || ""} ${label || k} <b>${v}</b></button>`).join("")}
    </div>
    <div class="filters">
      <input type="search" data-f="q" placeholder="🔍 キーワード(ID・タスク名・次にやること…)" value="${esc(f.q)}" aria-label="キーワード">
      <button type="button" class="icon-btn more-toggle" data-action="filters" aria-expanded="${!!S.filtersOpen}">絞り込み${nActive ? `(${nActive})` : ""} ${S.filtersOpen ? "▲" : "▼"}</button>
      <div class="filters-more${S.filtersOpen ? " open" : ""}">
      ${sel("status", "状態", STATUSES.map((s) => [s, `${ST_ICON[s]} ${s}`]), f.status)}
      ${sel("priority", "優先度", ["高", "中", "低"].map((p) => [p, p]), f.priority)}
      ${sel("cat", "カテゴリ", CATS.map((c) => [c, c]), f.cat)}
      ${sel("repo", "アプリ", repos.map((r) => [r, r]), f.repo)}
      ${sel("account", "アカウント", [...accounts.map((a) => [a, a]), ["__none", "アカウント未設定"]], f.account)}
      ${sel("room", "対応ルーム", roomOpts, f.room)}
      <label class="chk"><input type="checkbox" data-f="overdue"${f.overdue ? " checked" : ""}>期限超過</label>
      <label class="chk"><input type="checkbox" data-f="unlinked"${f.unlinked ? " checked" : ""}>ルーム未紐づけ</label>
      <label class="chk"><input type="checkbox" data-f="showDone"${f.showDone ? " checked" : ""}>完了・中止も表示</label>
      </div>
      ${filterActive() ? `<button type="button" class="icon-btn reset" data-action="reset">✕ 条件クリア</button>` : ""}
    </div>
    <p class="result-count">${hitCount}件${!f.showDone && !f.status && !f.quick ? "(完了・中止は非表示)" : ""}</p>
    ${hitCount ? `
    <table class="wbs-table">
      <colgroup><col><col class="c-status"><col class="c-room"><col class="c-due"><col class="c-prog"></colgroup>
      <thead><tr><th scope="col">タスク名</th><th scope="col">状態</th><th scope="col">Claude対応ルーム</th><th scope="col">期限</th><th scope="col">進捗</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="cards">${cards}</div>` : `<div class="empty">条件に合うタスクはありません。</div>`}`;
}
function roomOptionList() {
  const m = new Map();
  for (const n of S.nodes) for (const r of n.rooms) m.set(r.key || r.name, r.name);
  return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], "ja"));
}

/* ---------- 💬 ルーム別 ---------- */
function renderRooms(view) {
  const byRoom = new Map();
  for (const n of S.nodes) for (const r of n.rooms) {
    const k = r.key || `name:${r.name}`;
    if (!byRoom.has(k)) byRoom.set(k, { r, tasks: [] });
    byRoom.get(k).tasks.push(n);
  }
  // 登録済みのルーム(タスクが無くても表示)
  for (const info of S.registry) {
    if (!info.sessionId || byRoom.has(info.sessionId)) continue;
    byRoom.set(info.sessionId, { r: { key: info.sessionId, name: info.name, role: info.role || "", account: info.account || "", active: true, lastAt: info.lastRecordedAt || info.createdAt || "" }, tasks: [] });
  }
  const accounts = [...new Set([...byRoom.values()].map((x) => x.r.account).filter(Boolean))].sort();
  const RF = S.roomF;
  const pass = (x) => (!RF.account || (RF.account === "__none" ? !x.r.account : x.r.account === RF.account)) && (!RF.role || (RF.role === "__none" ? !x.r.role : x.r.role === RF.role));
  const list = [...byRoom.values()].filter(pass);
  const active = list.filter((x) => x.r.active).sort((a, b) => String(b.r.lastAt).localeCompare(String(a.r.lastAt)));
  const past = list.filter((x) => !x.r.active);
  const card = (x) => {
    const r = x.r;
    const open = x.tasks.filter((n) => !isClosed(n.t.status));
    const doing = open.filter((n) => n.t.status === "対応中").length;
    const dec = open.filter((n) => n.decision).length;
    const info = S.roomByKey.get(r.key);
    const tasks = sortNodes(x.tasks).slice(0, 50);
    return `<section class="room-card">
      <div class="room-head"><h3>💬 ${esc(r.name)}</h3>
        ${r.key ? `<a class="btn-primary open-room" href="${roomUrl(r.key)}" target="_blank" rel="noopener" data-room-link>Claudeで開く ↗</a>` : `<span class="muted">(ルームIDが記録されていません)</span>`}</div>
      <div class="room-meta"><span>👤 ${esc(r.account || "アカウント未設定")}</span><span>🏷 ${esc(r.role || "役割未設定")}</span>${r.lastAt ? `<span>🕒 最終更新 ${esc(r.lastAt)}</span>` : ""}${info && info.purpose ? `<span>🎯 ${esc(info.purpose)}</span>` : ""}</div>
      <div class="room-counts">${stBadge("対応中").replace("対応中</span>", `対応中 ${doing}件</span>`)} ${stBadge("判断待ち").replace("判断待ち</span>", `判断待ち ${dec}件</span>`)} <span class="muted" style="font-size:12px">紐づくタスク ${x.tasks.length}件</span></div>
      ${tasks.length ? `<details class="room-tasks"${open.length && open.length <= 8 ? " open" : ""}><summary>タスクと進捗(${x.tasks.length}件)</summary>
        ${tasks.map((n) => `<div class="mini-task" tabindex="0" data-open="${esc(n.id)}"><span class="task-id">${esc(n.id)}</span><span class="t">${esc(n.t.task || n.t.title)}</span>${stBadge(n.t.status)}</div>`).join("")}
      </details>` : `<div class="muted" style="margin-top:6px;font-size:13px">紐づいたタスクはまだありません。</div>`}
    </section>`;
  };
  const unlinked = sortNodes(S.nodes.filter((n) => !n.rooms.length && !isClosed(n.t.status)));
  view.innerHTML = `
    <div class="filters">
      <select data-rf="account" aria-label="アカウント"><option value="">アカウント: すべて</option>${accounts.map((a) => `<option${RF.account === a ? " selected" : ""}>${esc(a)}</option>`).join("")}<option value="__none"${RF.account === "__none" ? " selected" : ""}>アカウント未設定</option></select>
      <select data-rf="role" aria-label="役割"><option value="">役割: すべて</option>${ROLES.map((a) => `<option${RF.role === a ? " selected" : ""}>${esc(a)}</option>`).join("")}<option value="__none"${RF.role === "__none" ? " selected" : ""}>役割未設定</option></select>
      <span class="result-count" style="margin:0">使用中 ${active.length}件 ・ 過去 ${past.length}件</span>
    </div>
    ${active.map(card).join("") || `<div class="empty">条件に合う使用中のルームはありません。</div>`}
    <details class="sec" ${unlinked.length ? "" : ""}><summary>🔗 ルーム未紐づけの未完了タスク(${unlinked.length}件)</summary>
      <div class="room-card">${unlinked.map((n) => `<div class="mini-task" tabindex="0" data-open="${esc(n.id)}"><span class="task-id">${esc(n.id)}</span><span class="t">${esc(n.t.task || n.t.title)}</span>${stBadge(n.t.status)}</div>`).join("") || "ありません"}</div>
    </details>
    <details class="past-rooms"><summary>🗄 過去のルーム(${past.length}件)</summary>${past.map(card).join("") || `<div class="empty">ありません</div>`}</details>
    <p class="muted" style="font-size:12px">ルームの紐づけは、各タスクの rooms(AIが登録)を優先し、未登録なら対応履歴(checkHistory)に記録されたルーム名から表示しています(「(記録)」印)。推測での紐づけはしません。</p>`;
}

/* ---------- 🔴 判断待ち ---------- */
function renderDecisions(view) {
  const list = S.nodes.filter((n) => n.decision && !isClosed(n.t.status))
    .sort((a, b) => ((PRI_ORDER[a.t.priority] ?? 9) - (PRI_ORDER[b.t.priority] ?? 9)) || String((a.t.decision || {}).since || "").localeCompare(String((b.t.decision || {}).since || "")));
  view.innerHTML = `<p class="result-count">判断待ち ${list.length}件(優先度の高い順)</p>` + (list.map((n) => {
    const d = n.t.decision || {};
    const main = n.rooms.find((r) => r.key && r.active) || n.rooms.find((r) => r.key);
    return `<section class="decision-card">
      <div class="room-head"><h3><span class="task-id">${esc(n.id)}</span>${esc(n.t.task || n.t.title)}</h3></div>
      <div class="card-line">${stBadge(n.t.status)} ${priBadge(n.t.priority)} <span class="muted" style="font-size:12px">判断待ち開始: ${esc(d.since || "記録なし")}</span></div>
      <div class="reason"><b>判断内容・理由:</b> ${esc(d.reason || (n.t.status === "判断待ち" ? "(理由は未記録です。詳細の「次にやること」を確認してください)" : ""))}</div>
      ${d.recommendation ? `<div class="reco">🤖 AIの推奨案: ${esc(d.recommendation)}</div>` : ""}
      ${n.rooms.length ? `<div class="card-line rooms-cell">${roomLinks(n, { all: true })}</div>` : ""}
      <div class="actions">
        ${main ? `<a class="btn-primary" href="${roomUrl(main.key)}" target="_blank" rel="noopener" data-room-link>💬 ルームを開いて判断する ↗</a>` : `<span class="no-room">ルーム未紐づけ(マネージャールームで相談してください)</span>`}
        <button type="button" class="btn-secondary" data-open="${esc(n.id)}">詳細を見る</button>
      </div>
    </section>`;
  }).join("") || `<div class="empty">判断待ちのタスクはありません。</div>`);
}

/* ---------- 📅 ガント ---------- */
const PX = { day: 26, week: 9, month: 3 };
function renderGantt(view) {
  const T = today();
  const px = PX[S.gantt.scale];
  const { vis } = visibleSet();
  const nameW = window.matchMedia("(max-width: 760px)").matches ? 150 : 300;
  // 表示する行(WBS階層・折りたたみは一覧と共通)
  const rows = [];
  const span = (n) => {
    let s = n.start ? parseD(n.start) : null;
    let e = null;
    if (n.t.routine) { s = parseD(n.t.routine.start); e = parseD(n.t.routine.end) || T; }
    else if (n.plannedEnd || n.actualEnd) e = parseD(n.actualEnd && n.t.status === "完了" ? (n.actualEnd > (n.plannedEnd || "") ? n.actualEnd : n.plannedEnd) : n.plannedEnd);
    if (n.overdue) e = T;
    return { s, e };
  };
  const rollSpan = (list) => {
    let s = null, e = null;
    const visit = (n) => { const x = span(n); if (x.s && (!s || x.s < s)) s = x.s; if (x.e && (!e || x.e > e)) e = x.e; n.children.forEach(visit); };
    list.forEach(visit);
    return { s, e };
  };
  for (const cat of CATS) {
    const catNodes = S.nodes.filter((n) => n.cat === cat && vis.has(n));
    if (!catNodes.length) continue;
    const cKey = `c:${cat}`;
    rows.push({ kind: "cat", label: `${CAT_ICON[cat]} ${cat}`, key: cKey, ...rollSpan(catNodes.filter((n) => !n.parent)) });
    if (S.collapsed.has(cKey)) continue;
    for (const g of [...new Set(catNodes.map((n) => n.group))].sort((a, b) => a.localeCompare(b, "ja"))) {
      const top = sortNodes(catNodes.filter((n) => n.group === g && !n.parent));
      if (!top.length) continue;
      const gKey = `g:${cat}/${g}`;
      rows.push({ kind: "grp", label: g, key: gKey, ...rollSpan(top) });
      if (S.collapsed.has(gKey)) continue;
      const emit = (n, depth) => {
        const kids = sortNodes(n.children.filter((c) => vis.has(c)));
        const tKey = `t:${n.id}`;
        const open = kids.length && S.expanded.has(tKey);
        const x = kids.length ? rollSpan([n]) : span(n);
        rows.push({ kind: "task", n, depth, key: tKey, hasKids: !!kids.length, open, ...x });
        if (open) kids.forEach((c) => emit(c, depth + 1));
      };
      top.forEach((n) => emit(n, 0));
    }
  }
  // 表示期間
  let from, to;
  if (S.gantt.range === "all") {
    const all = rows.filter((r) => r.s);
    from = all.length ? new Date(Math.min(...all.map((r) => r.s))) : addDays(T, -30);
    to = all.length ? new Date(Math.max(...all.map((r) => (r.e || r.s)), T)) : addDays(T, 30);
  } else {
    const m = { "1m": 30, "3m": 91, "6m": 182 }[S.gantt.range];
    from = addDays(T, -m); to = addDays(T, m);
  }
  from = addDays(from, -3); to = addDays(to, 7);
  const days = diffDays(to, from) + 1;
  const W = days * px;
  const x = (d) => diffDays(d, from) * px;
  // 目盛り
  let ticks = "", weekends = "";
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    const first = d.getDate() === 1;
    if (S.gantt.scale === "day") {
      ticks += `<div class="g-tick${first ? " major" : ""}" style="left:${i * px}px;width:${px}px">${first ? `${d.getMonth() + 1}月<br>` : "<br>"}${d.getDate()}</div>`;
      if (d.getDay() === 0 || d.getDay() === 6) weekends += `<div class="g-weekend" style="left:${i * px}px;width:${px}px"></div>`;
    } else if (S.gantt.scale === "week") {
      if (d.getDay() === 1) ticks += `<div class="g-tick${d.getDate() <= 7 ? " major" : ""}" style="left:${i * px}px">${d.getDate() <= 7 ? `${d.getFullYear() % 100}/${d.getMonth() + 1}月` : ""}<br>${d.getMonth() + 1}/${d.getDate()}</div>`;
    } else if (first) ticks += `<div class="g-tick major" style="left:${i * px}px">${d.getFullYear()}<br>${d.getMonth() + 1}月</div>`;
  }
  const todayX = x(T);
  const clip = (d) => d < from ? from : d > to ? to : d;
  const bar = (r) => {
    if (r.kind !== "task") {
      if (!r.s || !r.e) return "";
      const s = clip(r.s), e = clip(r.e);
      return `<div class="g-bar rollup plan-対応中" style="left:${x(s)}px;width:${Math.max(px, x(e) - x(s) + px)}px" title="${esc(r.label)}(子タスクからの自動集計 ${fmtD(r.s)}〜${fmtD(r.e)})"></div>`;
    }
    const n = r.n, t = n.t;
    if (t.routine) {
      let h = "";
      for (const d of t.routine.completedDates || []) { const dd = parseD(d); if (dd && dd >= from && dd <= to) h += `<span class="g-routine" style="left:${x(dd) + px / 2}px" title="${esc(d)} 実施">◯</span>`; }
      return h || (r.s ? `<span class="muted" style="position:absolute;left:${Math.max(0, x(clip(r.s)))}px;top:7px;font-size:11px">実施記録なし</span>` : "");
    }
    if (r.hasKids) {
      if (!r.s || !r.e) return "";
      const s = clip(r.s), e = clip(r.e);
      return `<div class="g-bar rollup plan-${esc(t.status)}" data-open="${esc(n.id)}" style="left:${x(s)}px;width:${Math.max(px, x(e) - x(s) + px)}px" title="${esc(t.task)}(子タスクからの自動集計)"></div>`;
    }
    if (!n.start || !n.plannedEnd) return "";
    const s = parseD(n.start), pe = parseD(n.plannedEnd);
    let h = "";
    if (pe >= from && s <= to) h += `<div class="g-bar plan-${esc(t.status)}" data-open="${esc(n.id)}" style="left:${x(clip(s))}px;width:${Math.max(px, x(clip(pe)) - x(clip(s)) + px)}px" title="${esc(t.id)} ${esc(t.task)}\n${esc(n.start)}〜${esc(n.plannedEnd)}(${esc(t.status)})"></div>`;
    const slipEnd = n.overdue ? T : (t.status === "完了" && n.actualEnd && parseD(n.actualEnd) > pe ? parseD(n.actualEnd) : null);
    if (slipEnd && slipEnd > pe) {
      const ss = clip(addDays(pe, 1)), se = clip(slipEnd);
      h += `<div class="g-bar slip" data-open="${esc(n.id)}" style="left:${x(ss)}px;width:${Math.max(px, x(se) - x(ss) + px)}px" title="当初予定から${diffDays(slipEnd, pe)}日超過"></div>`;
    }
    if (t.status === "完了" && n.actualEnd) { const a = parseD(n.actualEnd); if (a >= from && a <= to) h += `<span class="g-done" style="left:${x(a) + px / 2}px" title="完了 ${esc(n.actualEnd)}">◯</span>`; }
    return h;
  };
  const rowHtml = rows.map((r) => {
    let name;
    if (r.kind === "task") {
      const tw = r.hasKids ? `<button type="button" class="twisty" data-toggle="${esc(r.key)}" aria-expanded="${!!r.open}" aria-label="子タスクを開閉">${TWISTY}</button>` : `<span class="twisty-space"></span>`;
      name = `<div class="g-name" style="width:${nameW}px;padding-left:${4 + r.depth * 12}px" data-open="${esc(r.n.id)}" tabindex="0" title="${esc(r.n.id)} ${esc(r.n.t.task)}">${tw}<span class="nm">${ST_ICON[r.n.t.status] || ""} ${esc(r.n.t.task || r.n.t.title)}</span></div>`;
    } else {
      const open = !S.collapsed.has(r.key);
      name = `<div class="g-name grp" style="width:${nameW}px;padding-left:${r.kind === "cat" ? 2 : 10}px"><button type="button" class="twisty" data-toggle="${esc(r.key)}" aria-expanded="${open}" aria-label="開閉">${TWISTY}</button><span class="nm">${esc(r.label)}</span></div>`;
    }
    return `<div class="g-row">${name}<div class="g-track" style="width:${W}px">${bar(r)}</div></div>`;
  }).join("");
  const seg = (key, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button type="button" data-g-${key}="${v}" aria-pressed="${S.gantt[key] === v}">${l}</button>`).join("")}</div>`;
  const log = (S.data.wbs && S.data.wbs.actualsLog) || null;
  view.innerHTML = `
    <div class="gantt-tools">
      <button type="button" class="btn-secondary" data-action="today">📍 今日へ</button>
      ${seg("scale", [["day", "日"], ["week", "週"], ["month", "月"]])}
      ${seg("range", [["1m", "±1か月"], ["3m", "±3か月"], ["6m", "±6か月"], ["all", "全期間"]])}
      <span class="result-count" style="margin:0">絞り込み条件は📋タスク一覧と共通です(${rows.filter((r) => r.kind === "task").length}行)</span>
    </div>
    <div class="gantt-wrap" id="gantt-wrap">
      <div class="gantt" style="width:${nameW + W}px">
        <div class="g-head"><div class="g-corner" style="width:${nameW}px">タスク(WBS)</div><div class="g-scale" style="width:${W}px">${ticks}</div></div>
        <div style="position:relative">
          <div style="position:absolute;left:${nameW}px;top:0;bottom:0;width:${W}px;pointer-events:none">${weekends}<div class="g-today" style="left:${todayX + px / 2}px" title="今日"></div></div>
          ${rowHtml || `<div class="empty">表示できる日程のあるタスクがありません。</div>`}
        </div>
      </div>
    </div>
    <div class="g-legend">
      <span><i style="background:var(--todo-fg);opacity:.45"></i>未着手の予定</span><span><i style="background:var(--doing-fg)"></i>対応中の予定</span>
      <span><i style="background:var(--done-fg)"></i>完了</span><span><i style="background:repeating-linear-gradient(45deg,var(--late-fg),var(--late-fg) 3px,transparent 3px,transparent 5px)"></i>当初予定からの超過</span>
      <span>◯ 実際の完了日・ルーティン実施日</span><span><i style="background:var(--today);width:3px"></i>今日</span><span>細いバー: 子タスクからの自動集計</span>
    </div>
    ${log && (log.entries || []).length ? `<details class="actuals"><summary class="section-title">⏱ 実績時間ログ(${log.entries.length}件)</summary>
      <p class="muted" style="font-size:12px">${esc(log.caveat || "")}</p>
      <table><thead><tr><th>日付</th><th>時間帯</th><th>分</th><th>内容</th></tr></thead><tbody>
      ${log.entries.map((e) => `<tr><td>${esc(e.date)}</td><td>${esc(e.timeRange || "")}</td><td>${esc(e.durationMinutes ?? "")}</td><td>${esc(e.summary || "")}</td></tr>`).join("")}
      </tbody></table></details>` : ""}`;
  requestAnimationFrame(() => scrollGanttToToday(nameW, todayX, false));
}
function scrollGanttToToday(nameW, todayX, smooth) {
  const w = $("#gantt-wrap"); if (!w) return;
  if (nameW == null) { const c = $(".g-corner"); nameW = c ? c.offsetWidth : 0; const t = $(".g-today"); todayX = t ? parseFloat(t.style.left) : 0; }
  w.scrollTo({ left: Math.max(0, todayX - (w.clientWidth - nameW) / 3), behavior: smooth ? "smooth" : "auto" });
}

/* ---------- ⚙️ 管理メニュー ---------- */
function renderAdmin(view) {
  const d = S.data, wbs = d.wbs || {};
  view.innerHTML = `<div class="admin-grid">
    <section class="admin-card"><h3>📋 依頼文テンプレート</h3><p>ルームを開くときに最初に貼る文面です(コピーして使います)。</p>
      <div class="btns"><button type="button" class="btn-secondary" data-tpl="task">🗨 タスク相談ルーム</button><button type="button" class="btn-secondary" data-tpl="manager">🧭 マネージャールーム</button><button type="button" class="btn-secondary" data-tpl="new">🆕 新規相談</button></div></section>
    <section class="admin-card"><h3>🗺 オーケストレーション構成</h3><p>複数アカウントでマネージャールーム→作業ルームへ振り分ける構成と、各ルームへの依頼文です。</p>
      <div class="btns"><button type="button" class="btn-secondary" data-admin="orch">構成と依頼文を見る</button></div></section>
    <section class="admin-card"><h3>⚙ Routine設定</h3><p>定期処理(Routine)の実行回数・時刻の変更依頼文を作ります。ここでは自動反映されません(Claudeのチャットに貼ると変更されます)。</p>
      <div class="btns"><button type="button" class="btn-secondary" data-admin="routine">依頼文を作る</button></div></section>
    <section class="admin-card"><h3>🔄 データ・同期</h3>
      <p>正本: <a href="../data/tasks.json" target="_blank" rel="noopener">data/tasks.json</a>(データ更新 ${esc(d.updatedAt || "不明")}・${S.nodes.length}件)<br>
      形の決まり: <a href="../data/tasks.schema.json" target="_blank" rel="noopener">tasks.schema.json</a>。AIが更新するとGitHub Actionsで自動検証されます。<br>
      この画面は ${REFRESH_MS / 60000}分ごと・画面に戻ったときに自動で読み直します(🔄で今すぐ)。</p>
      <div class="btns"><button type="button" class="btn-secondary" data-action="reload">🔄 今すぐ読み直す</button></div></section>
    <section class="admin-card"><h3>🗄 移行元・廃止した機能</h3><p>
      Task-WBS(<a href="https://github.com/gurii-gabreh/Task-WBS" target="_blank" rel="noopener">gurii-gabreh/Task-WBS</a>)は${esc((wbs.migratedFrom || {}).at || "2027-01-02")}に統合済みで、読み取り専用の記録として残しています。<br>
      「Web→スプレッドシート反映」「Claude→Web反映」「追加指示・コメント送信」「手動のタスク追加・並べ替え」は、スプレッドシート廃止(2026-11-22)でGAS連携が止まっていたため、PTD-190で廃止しました。登録・更新はClaudeとの会話からAIが行います。</p></section>
    <section class="admin-card help"><h3>❓ 使い方・凡例</h3><div class="btns"><button type="button" class="btn-secondary" data-action="help">表示する</button></div></section>
  </div>`;
}

/* ---------- モーダル(共通) ---------- */
let lastFocus = null;
function openModal({ type, id, title, html, foot = "", label }) {
  closeModal({ fromPop: true, keepHash: true });
  lastFocus = document.activeElement;
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal-backdrop" data-backdrop>
    <div class="modal${type === "text" ? " text-modal" : ""}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
      <div class="modal-head" data-drag><div class="modal-handle" aria-hidden="true"></div><div id="modal-head-content">${title}</div>
        <button type="button" class="modal-close" data-close aria-label="閉じる">×</button></div>
      <div class="modal-body" id="modal-body">${html}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ""}
    </div></div>`;
  S.modal = { type, id };
  document.documentElement.classList.add("modal-open"); document.body.classList.add("modal-open");
  const m = $(".modal", root);
  m.focus();
  setupSwipe(m);
}
function closeModal({ fromPop = false, keepHash = false } = {}) {
  if (!S.modal) return;
  const wasTask = S.modal.type === "task";
  S.modal = null;
  $("#modal-root").innerHTML = "";
  document.documentElement.classList.remove("modal-open"); document.body.classList.remove("modal-open");
  if (!keepHash && wasTask && !fromPop) {
    if (history.state && history.state.wbsModal) history.back();
    else history.replaceState(null, "", location.pathname + location.search);
  }
  if (!keepHash && lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
}
function setupSwipe(m) {
  // スマホ: 下スワイプで閉じる。本文がスクロール途中のときはスクロールを優先(競合防止)。
  let y0 = null, dy = 0, dragging = false;
  const body = $(".modal-body", m);
  m.addEventListener("touchstart", (e) => {
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    const fromHead = e.target.closest("[data-drag]") && !e.target.closest("button");
    if (!fromHead && body.scrollTop > 0) return;
    y0 = e.touches[0].clientY; dy = 0; dragging = false; m._fromHead = !!fromHead;
  }, { passive: true });
  m.addEventListener("touchmove", (e) => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (!dragging) {
      if (dy > 8 && (m._fromHead || body.scrollTop <= 0)) dragging = true;
      else if (dy < -4) { y0 = null; return; }
    }
    if (dragging) { e.preventDefault(); m.style.transition = "none"; m.style.transform = `translateY(${Math.max(0, dy)}px)`; }
  }, { passive: false });
  m.addEventListener("touchend", () => {
    if (y0 == null) return;
    m.style.transition = ""; y0 = null;
    if (dragging && dy > 110) closeModal(); else m.style.transform = "";
    dragging = false;
  });
}

/* ---------- タスク詳細モーダル ---------- */
function openTask(id, { push = true } = {}) {
  const n = S.byId.get(id);
  if (!n) { toast(`タスク ${id} は見つかりませんでした`); return; }
  if (push) history.pushState({ wbsModal: id }, "", `#task=${encodeURIComponent(id)}`);
  openModal({ type: "task", id, title: "", html: "" });
  renderTaskModalBody(id);
}
function renderTaskModalBody(id) {
  const n = S.byId.get(id); if (!n) return;
  const t = n.t;
  const ancestors = [];
  for (let p = n.parent; p; p = p.parent) ancestors.unshift(`${p.id} ${p.t.task}`);
  const crumbs = [CAT_ICON[n.cat] + " " + n.cat, n.group, ...ancestors];
  $("#modal-head-content").innerHTML = `
    <div class="modal-crumb">${crumbs.map(esc).join(" › ")}</div>
    <h2 class="modal-title" id="modal-title"><span class="task-id">${esc(t.id)}</span>${esc(t.task || t.title)}</h2>
    <div class="modal-badges">${stBadge(t.status)} ${priBadge(t.priority)} ${n.overdue ? `<span class="late">⚠ 期限から${n.delayDays}日超過</span>` : ""}</div>
    ${n.children.length || t.status === "完了" ? progHtml(n) : ""}`;
  const sec = (title, body, cls = "") => body ? `<section class="m-sec"><h3>${title}</h3><div class="${cls}">${body}</div></section>` : "";
  const txt = (s) => s ? `<div class="body">${esc(s)}</div>` : "";
  const d = t.decision;
  const decisionHtml = d && d.needed ? `<div class="m-decision"><div class="body"><b>判断内容・理由:</b> ${esc(d.reason || "未記録")}</div>${d.recommendation ? `<div class="body" style="margin-top:4px"><b>🤖 AIの推奨案:</b> ${esc(d.recommendation)}</div>` : ""}<div class="muted" style="font-size:12px;margin-top:4px">判断待ち開始: ${esc(d.since || "記録なし")}</div></div>` : "";
  const roomsHtml = n.rooms.length ? `<div class="m-rooms">${n.rooms.map((r) => `<div class="m-room">${roomLink(r)}${r.key ? `<a class="btn-secondary resume-btn" href="${roomUrl(r.key)}" target="_blank" rel="noopener" data-resume="${esc(n.id)}" title="再開用の一文をコピーしてからルームを開きます">▶ このルームで再開</a>` : ""}<span class="muted">${esc(r.account || "アカウント未設定")} ・ ${esc(r.role || "役割未設定")} ・ ${r.active ? "使用中" : "過去"}${r.main ? " ・ メイン" : ""}${r.lastAt ? ` ・ 最終 ${esc(r.lastAt)}` : ""}</span></div>`).join("")}</div>` : `<span class="no-room">ルーム未紐づけ</span>`;
  const sc = t.schedule || {};
  const dates = [["開始予定", sc.start], ["終了予定", sc.plannedEnd], ["実際の完了日", sc.actualEnd]].filter(([, v]) => isDate(v));
  let delay = "";
  if (n.overdue) delay = `<span class="late">期限から${n.delayDays}日超過</span>`;
  else if (t.status === "完了" && isDate(sc.actualEnd) && isDate(sc.plannedEnd)) { const dd = diffDays(parseD(sc.actualEnd), parseD(sc.plannedEnd)); delay = dd > 0 ? `予定より${dd}日遅れて完了` : dd < 0 ? `予定より${-dd}日早く完了` : "予定どおり完了"; }
  const datesHtml = dates.length ? `<div class="m-dates">${dates.map(([k, v]) => `<div><span>${k}</span>${esc(v)}</div>`).join("")}${delay ? `<div><span>遅延状況</span>${delay}</div>` : ""}</div>` : "";
  const kids = sortNodes(n.children);
  const kidsHtml = kids.length ? `<div class="m-children">${kids.map((c) => `<div class="mini-task" tabindex="0" data-open="${esc(c.id)}"><span class="task-id">${esc(c.id)}</span><span class="t">${esc(c.t.task || c.t.title)}</span>${stBadge(c.t.status)}</div>`).join("")}</div>` : "";
  const hist = [...(t.checkHistory || [])].filter((c) => c && typeof c === "object").reverse();
  const histHtml = hist.length ? hist.map((c) => `<div class="hist-item"><div class="d">${esc(c.date || "")}${c.start && c.end ? ` ${esc(c.start)}〜${esc(c.end)}` : ""}${c.room ? ` ・ 💬 ${esc(c.room)}` : ""}</div><div class="s">${esc(c.summary || c.result || "")}</div></div>`).join("") : "";
  const issues = (t.issues || []).filter((i) => i && typeof i === "object");
  const issuesHtml = issues.length ? issues.map((i) => `<div class="hist-item"><div class="d">${esc(i.id || "")} ・ ${esc(i.status || "")}</div><div class="s"><b>${esc(i.title || "")}</b>\n${esc(i.content || "")}${i.resolution ? `\n対応: ${esc(i.resolution)}` : ""}</div></div>`).join("") : "";
  const links = [];
  if (n.repo && !["勉強", "ルーティン", "相談事項"].includes(n.repo) && /^[A-Za-z0-9._-]+$/.test(n.repo)) links.push(`<a href="https://github.com/gurii-gabreh/${esc(n.repo)}" target="_blank" rel="noopener">📦 ${esc(n.repo)}(GitHub)</a>`);
  const out = t.output;
  if (out) String(out).split(/\s+/).filter((u) => /^https?:\/\//.test(u)).forEach((u) => links.push(`<a href="${esc(u)}" target="_blank" rel="noopener">🔗 ${esc(u.length > 60 ? u.slice(0, 60) + "…" : u)}</a>`));
  (t.relatedTasks || []).forEach((r) => { if (r && S.byId.has(r.id)) links.push(`<a href="#task=${esc(r.id)}" data-open="${esc(r.id)}">↔ ${esc(r.id)} ${esc(S.byId.get(r.id).t.task)}</a>`); });
  const outText = out && !/^https?:\/\//.test(String(out).trim()) ? `<div class="body muted" style="margin-top:4px">成果物: ${esc(out)}</div>` : "";
  $("#modal-body").innerHTML = `
    ${sec("▶ 次にやること", t.nextAction ? `<div class="body">${esc(t.nextAction)}</div>` : "", "m-key")}
    ${sec("🔴 ユーザーへの確認事項", decisionHtml)}
    ${sec("💬 対応ルーム", roomsHtml)}
    ${sec("📅 日程", datesHtml)}
    ${sec("📝 概要", [t.goal ? `<div class="body"><b>目的:</b> ${esc(t.goal)}</div>` : "", t.subtitle ? txt(t.subtitle) : "", txt(t.detail), t.content ? `<div class="body" style="margin-top:6px">${esc(Array.isArray(t.content) ? t.content.map((c) => `・${typeof c === "string" ? c : JSON.stringify(c)}`).join("\n") : typeof t.content === "string" ? t.content : JSON.stringify(t.content))}</div>` : ""].join(""))}
    ${sec(`🧩 子タスク(${kids.length}件)`, kidsHtml)}
    ${histHtml ? `<details class="sec"><summary>📋 対応履歴(${hist.length}件)</summary>${histHtml}</details>` : ""}
    ${t.note ? `<details class="sec"><summary>🗒 経緯・備考</summary><div class="body">${esc(t.note)}</div></details>` : ""}
    ${issuesHtml ? `<details class="sec"><summary>⚠ 課題(${issues.length}件)</summary>${issuesHtml}</details>` : ""}
    ${links.length || outText ? sec("🔗 関連リポジトリ・資料", `<div style="display:flex;flex-direction:column;gap:4px">${links.join("")}</div>${outText}`) : ""}
    <p class="muted" style="font-size:12px;margin-top:14px">最終更新: ${esc(t.updated && isDate(t.updated) ? t.updated : "記録なし")}${t.legacyId ? ` ・ 旧ID ${esc(t.legacyId)}` : ""} ・ <a href="#task=${esc(t.id)}" data-copy-link="${esc(t.id)}">このタスクのリンクをコピー</a></p>`;
}

function resumeText(id) {
  const n = S.byId.get(id); if (!n) return "";
  const t = n.t, d = t.decision;
  return [
    `タスクID ${t.id}「${t.task || t.title}」の続きをこのルームで進めます。`,
    `現在の状態: ${t.status}`,
    t.nextAction ? `次にやること: ${t.nextAction}` : "",
    d && d.needed ? `判断待ち: ${d.reason || ""}` : "",
    "まず gurii-gabreh/progress-tracker-dashboard の data/tasks.json でこのタスクの最新の状態を確認し、claude-core-rules.md ルール35に従って作業開始時に状態を更新してください。",
  ].filter(Boolean).join("\n");
}
function textModal(title, text, { editable = true, note = "" } = {}) {
  openModal({
    type: "text", title: `<h2 class="modal-title" id="modal-title">${esc(title)}</h2>`,
    html: `${note ? `<p class="muted" style="font-size:13px">${note}</p>` : ""}<label class="sr-only" for="tpl-text">${esc(title)}</label><textarea id="tpl-text"${editable ? "" : " readonly"}>${esc(text)}</textarea>`,
    foot: `<button type="button" class="btn-primary" data-copy-text>コピー</button>`,
  });
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {
    const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
    ta.remove(); return ok;
  }
}
function helpModal() {
  openModal({
    type: "help", title: `<h2 class="modal-title" id="modal-title">❓ 使い方・凡例</h2>`,
    html: `<div class="help"><dl>
      <dt>この画面について</dt><dd>タスクの閲覧専用です。登録・更新・完了は、Claudeとの会話の中でAIが data/tasks.json に行います(手動の登録・編集はありません)。</dd>
      <dt>状態(6種類)</dt><dd>${STATUSES.map(stBadge).join(" ")}</dd>
      <dt>要判断</dt><dd>ユーザーの判断が必要なタスク。🔴判断待ちにまとめて表示し、ルームを開いてそのまま指示を出せます。</dd>
      <dt>期限・遅延</dt><dd>期限=終了予定日。⚠ +n日=期限を過ぎて未完了。ガントの斜線=当初予定からの超過、◯=実際の完了日。</dd>
      <dt>Claude対応ルーム</dt><dd>💬ルーム名↗ を押すとClaudeのそのルームが開きます(タスク詳細は開きません)。★=メインのルーム、薄い色=過去のルーム、(記録)=対応履歴に記録されたルーム名から表示、＋n=ほかのルーム。</dd>
      <dt>進捗</dt><dd>子タスクのうち完了した割合(中止は除く)。子タスクの無いタスクは完了で100%、それ以外は「—」。</dd>
      <dt>タスクのリンク</dt><dd>…/wbs/#task=タスクID で、そのタスクの詳細を直接開けます。</dd>
      <dt>データの更新</dt><dd>${REFRESH_MS / 60000}分ごと・画面に戻ったときに自動で読み直します。取得に失敗したときは赤い表示が出て、前回のデータを表示し続けます。</dd>
    </dl></div>`,
  });
}
function orchModal() {
  openModal({
    type: "orch", title: `<h2 class="modal-title" id="modal-title">🗺 オーケストレーション構成</h2>`,
    html: `<div class="help"><p>👤 ユーザー → 🧭 マネージャールーム(相談を受け、タスクを整理して振り分ける)→ 🛠 作業ルーム(実装し、結果を記録する)。複数アカウントのときは、アカウントごとにマネージャールーム→作業ルームを持ち、負荷に応じて振り分けます。</p>
      <div class="btns" style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="btn-secondary" data-tpl="orch-manager">🧭 マネージャールームへの依頼文</button><button type="button" class="btn-secondary" data-tpl="orch-worker">🛠 作業ルームへの依頼文</button></div></div>`,
  });
}
function routineModal() {
  openModal({
    type: "routine", title: `<h2 class="modal-title" id="modal-title">⚙ Routine設定の変更依頼文</h2>`,
    html: `<div class="help"><p class="muted">ここでは自動反映されません。作った依頼文をClaude Codeのチャットに貼ると、Routineのスケジュールが変更されます。</p>
      <div class="filters" style="flex-direction:column;align-items:stretch">
        <label>1日の実行回数 <select id="rt-freq"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
        <label>実行時刻(JST、カンマ区切り) <input type="search" id="rt-times" placeholder="例: 9:00,12:00"></label>
        <label>曜日 <select id="rt-days"><option>平日(月〜金)</option><option>毎日</option></select></label>
        <div id="rt-err" class="late" role="alert"></div>
      </div></div>`,
    foot: `<button type="button" class="btn-primary" data-admin="routine-make">依頼文を作成</button>`,
  });
}
const TPL = {
  task: ["🗨 タスク相談ルーム 依頼文", () => buildTaskRoomPromptText()],
  manager: ["🧭 マネージャールーム 依頼文", () => buildManagerRoomPromptText()],
  new: ["🆕 新規相談 依頼文", () => buildNewConsultationPromptText()],
  "orch-manager": ["🧭 マネージャールームへの依頼文", () => buildOrchManagerRoomPromptText()],
  "orch-worker": ["🛠 作業ルームへの依頼文", () => buildOrchWorkerRoomPromptText()],
};

/* ---------- URL(#task=ID)・戻る ---------- */
function hashTask() { const m = location.hash.match(/^#task=([^&]+)/); return m ? decodeURIComponent(m[1]) : null; }
function openFromHash() {
  const id = hashTask();
  if (id && S.byId.has(id)) openTask(id, { push: false });
  else if (id && S.data) toast(`タスク ${id} は見つかりませんでした`);
}
window.addEventListener("popstate", () => {
  const id = hashTask();
  if (id && S.byId.has(id)) { if (!S.modal || S.modal.id !== id) openTask(id, { push: false }); }
  else if (S.modal && S.modal.type === "task") closeModal({ fromPop: true });
});

/* ---------- 操作(イベント委譲) ---------- */
document.addEventListener("click", async (e) => {
  const el = e.target;
  const rs = el.closest("[data-resume]");
  if (rs) { // 突発的アイディア(ユーザー了承01/02): 再開用の一文をコピーしてからルームを開く(リンクの既定動作で新しいタブ)
    copyText(resumeText(rs.dataset.resume)).then((ok) => toast(ok ? "再開用の一文をコピーしました。ルームに貼って送信してください" : "コピーできませんでした"));
    return;
  }
  if (el.closest("[data-room-link]")) return; // ルームリンク: Claudeを開くだけ(モーダルは開かない)
  const more = el.closest("[data-more-rooms]");
  if (more) { e.stopPropagation(); S.openRooms.add(more.dataset.moreRooms); render(); return; }
  const tog = el.closest("[data-toggle]");
  if (tog) {
    const k = tog.dataset.toggle;
    if (k.startsWith("t:")) {
      const auto = filterActive();
      const open = tog.getAttribute("aria-expanded") === "true";
      if (open) { S.expanded.delete(k); if (auto) S.collapsed.add(k); } else { S.expanded.add(k); S.collapsed.delete(k); }
    } else if (S.collapsed.has(k)) S.collapsed.delete(k); else S.collapsed.add(k);
    render(); return;
  }
  if (el.closest("[data-close]") || (el.matches("[data-backdrop]"))) { closeModal(); return; }
  const cl = el.closest("[data-copy-link]");
  if (cl) { e.preventDefault(); const url = location.href.split("#")[0] + "#task=" + encodeURIComponent(cl.dataset.copyLink); toast(await copyText(url) ? "リンクをコピーしました" : "コピーできませんでした"); return; }
  if (el.closest("[data-copy-text]")) { const ta = $("#tpl-text"); toast(await copyText(ta.value) ? "コピーしました ✓" : "コピーできませんでした(手動で選択してください)"); return; }
  const op = el.closest("[data-open]");
  if (op) { e.preventDefault(); openTask(op.dataset.open); return; }
  const q = el.closest("[data-quick]");
  if (q) { S.f.quick = S.f.quick === q.dataset.quick ? "" : q.dataset.quick; render(); return; }
  const v = el.closest(".view-btn");
  if (v) { setView(v.dataset.view); return; }
  const g = el.closest("[data-g-scale],[data-g-range]");
  if (g) { if (g.dataset.gScale) S.gantt.scale = g.dataset.gScale; if (g.dataset.gRange) S.gantt.range = g.dataset.gRange; render(); return; }
  const tp = el.closest("[data-tpl]");
  if (tp) { const [title, fn] = TPL[tp.dataset.tpl]; textModal(title, fn(), { note: "必要な箇所(例: {タスクID})を書き換えてから、コピーしてルームに貼ってください。" }); return; }
  const ad = el.closest("[data-admin]");
  if (ad) {
    if (ad.dataset.admin === "orch") orchModal();
    else if (ad.dataset.admin === "routine") routineModal();
    else if (ad.dataset.admin === "routine-make") {
      const freq = $("#rt-freq").value, days = $("#rt-days").value;
      const times = $("#rt-times").value.split(",").map((s) => s.trim()).filter(Boolean);
      if (times.length !== Number(freq)) { $("#rt-err").textContent = `実行回数(${freq}回)と時刻の数(${times.length}個)を一致させてください`; return; }
      textModal("Routine設定変更 依頼文", ["【Routine設定変更】", `実行頻度: 1日${freq}回`, `実行曜日: ${days}`, `実行時刻(JST): ${times.join(", ")}`, "", "上記の内容でRoutineのスケジュール(cron_expression)を変更してください。"].join("\n"));
    }
    return;
  }
  const act = el.closest("[data-action]");
  if (act) {
    const a = act.dataset.action;
    if (a === "reload") load();
    else if (a === "reset") { S.f = { ...S.f, q: "", status: "", priority: "", repo: "", cat: "", account: "", room: "", overdue: false, unlinked: false, quick: "" }; render(); }
    else if (a === "today") scrollGanttToToday(null, null, true);
    else if (a === "help") helpModal();
    else if (a === "filters") { S.filtersOpen = !S.filtersOpen; render(); }
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && S.modal) { e.preventDefault(); closeModal(); return; }
  if (e.key === "Tab" && S.modal) { // フォーカスをモーダル内に留める
    const m = $(".modal"); if (!m) return;
    const f = [...m.querySelectorAll('a[href],button:not([disabled]),textarea,input,select,summary,[tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === m)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    return;
  }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-open][tabindex]")) { e.preventDefault(); openTask(e.target.dataset.open); }
});
let qTimer = null;
document.addEventListener("input", (e) => {
  const k = e.target.dataset.f;
  if (k === "q") {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      S.f.q = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const inp = $('[data-f="q"]'); if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (err) { /* noop */ } }
    }, 200);
  }
});
document.addEventListener("change", (e) => {
  const k = e.target.dataset.f, rk = e.target.dataset.rf;
  if (k && k !== "q") { S.f[k] = e.target.type === "checkbox" ? e.target.checked : e.target.value; render(); }
  if (rk) { S.roomF[rk] = e.target.value; render(); }
});
$("#reload-btn").addEventListener("click", () => load());
$("#help-btn").addEventListener("click", helpModal);

function setView(v) {
  if (!["list", "rooms", "gantt", "decisions", "admin"].includes(v)) v = "list";
  S.view = v;
  try { sessionStorage.setItem("wbs-view", v); } catch (e) { /* noop */ }
  render();
  window.scrollTo(0, 0);
}

/* ---------- 自動更新 ---------- */
setInterval(() => { if (document.visibilityState === "visible") load({ quiet: true }); }, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (!S.loadedAt || Date.now() - S.loadedAt.getTime() > STALE_MS)) load({ quiet: true });
});
window.addEventListener("resize", (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => { if (S.view === "gantt") render(); }, 250); }; })());

try { const v = sessionStorage.getItem("wbs-view"); if (v) S.view = v; } catch (e) { /* noop */ }
load();
