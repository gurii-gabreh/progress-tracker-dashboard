/* タスクWBS(PTD-190、2027-01-02)
 * 閲覧専用。正本は ../data/tasks.json、ルーム一覧は ../data/ai-config.json の ai.roomRegistry。
 * 画面で編集はしない(登録・更新はAIが scripts/task_update.py で行う)。
 * 過去事例への対策: ISS-054(キャッシュ)→no-store+?t=、ISS-095(「-」を日付と誤認)→isDate、
 * ISS-243/090(スマホ崩れ)→760px以下はカード表示、ガントの固定列は幅を狭くする。
 */
"use strict";

const DATA_URL = "../data/tasks.json";
const CONFIG_URL = "../data/ai-config.json";
// 画面のチェック・回答の記録(PTD-192)。保存直後の状態を出すため、GitHub APIから直接読む(公開ページは反映に1〜2分かかる)
const UA_API = "https://api.github.com/repos/gurii-gabreh/progress-tracker-dashboard/contents/data/user-actions.json?ref=main";
const UA_URL = "../data/user-actions.json";
const PASS_KEY = "wbs-pass-v1", DEVICE_KEY = "wbs-device-v1", PEND_KEY = "wbs-pending-v1";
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
    const [data, cfg, ua] = await Promise.all([fetchJson(DATA_URL), fetchJson(CONFIG_URL).catch(() => null), loadUserActions()]);
    if (!data || !Array.isArray(data.tasks)) throw new Error("tasks.json の形式が想定と違います(tasks配列がありません)");
    S.data = data;
    S.registry = (cfg && cfg.ai && cfg.ai.roomRegistry && cfg.ai.roomRegistry.rooms) || [];
    // 閉じたルームも履歴として名前・役割を出す(PTD-192、ユーザー指示「過去の対応ルームも履歴として保持」)
    S.pastRooms = ((cfg && cfg.ai && cfg.ai.roomRegistry && cfg.ai.roomRegistry.pastRooms) || []).map((r) => ({ ...r, _past: true }));
    S.registryMissing = !cfg;
    S.gasUrl = (cfg && cfg.ai && cfg.ai.wbsUpdate && cfg.ai.wbsUpdate.gasUrl) || "";
    S.uaEvents = ua ? (ua.events || []) : (S.uaEvents || []);
    S.uaFailed = !ua;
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
  S.roomByKey = new Map([...(S.pastRooms || []), ...S.registry].filter((r) => r.sessionId).map((r) => [r.sessionId, r]));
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
  overlayUserActions();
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
    n.touched = touchedOf(n.t);
  }
  const lat = (n) => { n.latest = n.children.reduce((m, c) => { const v = lat(c); return v > m ? v : m; }, n.touched); return n.latest; };
  S.nodes.filter((n) => !n.parent).forEach(lat);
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
      account: (info && info.account) || "", main: !!r.main, active: r.active !== false && !!info && !info._past, derived: false,
      lastAt: (info && (info.closedAt || info.lastRecordedAt || info.createdAt)) || r.since || "", source: r.source || "",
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
    const hay = [t.id, t.task, t.title, t.goal, t.currentSummary, t.nextAction, t.detail, t.note, n.repo, n.group, t.legacyId].join("\n").toLowerCase();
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
// 並び順(PTD-192、ユーザー指示01/03「親タスクも丸ごと、更新日時が最新のものを丸ごと移動」):
// 親タスクは「自分と子孫のうち最も新しい更新」で並べ、子タスクも同じ規則で並べる。親子のまとまりは崩さない。
function sortNodes(list) {
  return [...list].sort((a, b) => (b.latest || "").localeCompare(a.latest || "") || (a.order - b.order));
}
// 更新日時(JST)。updatedAt(日時)が無ければ updated(日付)・作業履歴の日付から取る。時刻は推測で足さない
function touchedOf(t) {
  const c = [t.updatedAt, t.updated].filter((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v));
  for (const h of t.checkHistory || []) if (h && isDate(h.date)) c.push(h.end && /^\d\d:\d\d$/.test(h.end) && h.end !== "24:00" ? `${h.date}T${h.end}` : h.date);
  return c.sort().pop() || "";
}
function fmtTouched(s) {
  if (!s) return "";
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  return m ? `${+m[2]}/${+m[3]}${m[4] ? ` ${m[4]}:${m[5]}` : ""}` : "";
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
  const na = nextLine(n.t);
  if (!na) return "";
  return `<div class="next-line" title="${esc(na)}"><b>次:</b> ${esc(na)}</div>`;
}

/* ---------- 描画の入口 ---------- */
function render() {
  document.querySelectorAll(".view-btn").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === S.view)));
  const banner = $("#banner");
  if (S.error && S.data) {
    banner.innerHTML = `<div class="banner error" role="alert">⚠ 最新データの取得に失敗しました(${esc(S.error)})。表示は ${hhmm(S.loadedAt)} に取得したデータです。<button type="button" class="icon-btn" data-action="reload">再試行</button></div>`;
  } else if (S.data && Object.keys(pendAll()).length) {
    const ids = [...new Set(Object.values(pendAll()).map((x) => x.taskId))];
    banner.innerHTML = `<div class="banner info" role="status">● 未保存のチェックが${Object.keys(pendAll()).length}件あります(${ids.map((i) => `<button type="button" class="linkish" data-open="${esc(i)}">${esc(i)}</button>`).join("・")})。タスクを開いて「💾 更新」を押すと保存されます。</div>`;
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
    const gLatest = (g) => catNodes.filter((n) => n.group === g && !n.parent).reduce((m, n) => (n.latest > m ? n.latest : m), "");
    const groups = [...new Set(catNodes.map((n) => n.group))].sort((a, b) => gLatest(b).localeCompare(gLatest(a)) || a.localeCompare(b, "ja"));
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
          <td><div class="name-cell" style="padding-left:${depth * 18}px">${tw}<div class="name-main"><div class="task-name"><span class="task-id">${esc(n.id)}</span>${esc(nameOf(n.t))}${flag}</div>${nextHtml(n)}</div></div></td>
          <td>${stBadge(n.t.status)}<div>${priBadge(n.t.priority)}</div>${n.latest ? `<div class="upd">更新 ${esc(fmtTouched(n.latest))}</div>` : ""}</td>
          <td><div class="rooms-cell">${roomLinks(n)}</div></td>
          <td>${dueHtml(n)}</td>
          <td>${progHtml(n)}</td></tr>`;
        cards += `<div class="card" tabindex="0" data-open="${esc(n.id)}"${dim} style="${depth ? `margin-left:${Math.min(depth, 3) * 14}px;` : ""}${hit.has(n) ? "" : "opacity:.6"}">
          <div class="card-top"><div class="card-title"><span class="task-id">${esc(n.id)}</span>${esc(nameOf(n.t))}${flag}</div><span class="card-chev" aria-hidden="true">›</span></div>
          <div class="card-line">${stBadge(n.t.status)} ${priBadge(n.t.priority)} <span>📅 ${dueHtml(n)}</span>${n.latest ? `<span class="upd">🕒 更新 ${esc(fmtTouched(n.latest))}</span>` : ""}</div>
          ${nextLine(n.t) ? `<div class="card-next">次: ${esc(nextLine(n.t))}</div>` : ""}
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
        ${tasks.map((n) => `<div class="mini-task" tabindex="0" data-open="${esc(n.id)}"><span class="task-id">${esc(n.id)}</span><span class="t">${esc(nameOf(n.t))}</span>${stBadge(n.t.status)}</div>`).join("")}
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
      <div class="room-card">${unlinked.map((n) => `<div class="mini-task" tabindex="0" data-open="${esc(n.id)}"><span class="task-id">${esc(n.id)}</span><span class="t">${esc(nameOf(n.t))}</span>${stBadge(n.t.status)}</div>`).join("") || "ありません"}</div>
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
      <div class="room-head"><h3><span class="task-id">${esc(n.id)}</span>${esc(nameOf(n.t))}</h3></div>
      <div class="card-line">${stBadge(n.t.status)} ${priBadge(n.t.priority)} <span class="muted" style="font-size:12px">判断待ち開始: ${esc(d.since || "記録なし")}</span></div>
      ${n.t.currentSummary ? `<p class="dc-sum">📌 ${esc(n.t.currentSummary)}</p>` : ""}
      ${(() => { // PTD-191: 質問ごとに整理済みなら見出しだけを並べる。未整理は元の文章を箇条にして出す
        const qs = activeQuestions(n.t).filter((q) => q.status !== "answered");
        if (qs.length) return `<div class="dc-qs"><b>🔴 判断が必要 ${qs.length}件</b><ol>${qs.map((q) => `<li>${esc(q.title || q.question)}${q.recommendation && (q.recommendation.optionIds || []).length ? ` <span class="q-rec-tag">AI推奨あり</span>` : ""}</li>`).join("")}</ol></div>`;
        return `<div class="reason">${textBlock(d.reason || (n.t.status === "判断待ち" ? "(理由は未記録です。詳細の「次にやること」を確認してください)" : ""))}</div>${d.recommendation ? `<div class="reco">💡 AIの推奨: ${esc(d.recommendation)}</div>` : ""}`;
      })()}
      ${n.rooms.length ? `<div class="card-line rooms-cell">${roomLinks(n, { all: true })}</div>` : ""}
      <div class="actions">
        ${main ? `<a class="btn-primary" href="${roomUrl(main.key)}" target="_blank" rel="noopener" data-room-link>💬 ルームを開いて判断する ↗</a>` : `<span class="no-room">ルーム未紐づけ(マネージャールームで相談してください)</span>`}
        <button type="button" class="btn-secondary" data-open="${esc(n.id)}">${activeQuestions(n.t).some((q) => q.status !== "answered") ? "詳細を見て回答する" : "詳細を見る"}</button>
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
      return `<div class="g-bar rollup plan-${esc(t.status)}" data-open="${esc(n.id)}" style="left:${x(s)}px;width:${Math.max(px, x(e) - x(s) + px)}px" title="${esc(nameOf(t))}(子タスクからの自動集計)"></div>`;
    }
    if (!n.start || !n.plannedEnd) return "";
    const s = parseD(n.start), pe = parseD(n.plannedEnd);
    let h = "";
    if (pe >= from && s <= to) h += `<div class="g-bar plan-${esc(t.status)}" data-open="${esc(n.id)}" style="left:${x(clip(s))}px;width:${Math.max(px, x(clip(pe)) - x(clip(s)) + px)}px" title="${esc(t.id)} ${esc(nameOf(t))}\n${esc(n.start)}〜${esc(n.plannedEnd)}(${esc(t.status)})"></div>`;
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
      name = `<div class="g-name" style="width:${nameW}px;padding-left:${4 + r.depth * 12}px" data-open="${esc(r.n.id)}" tabindex="0" title="${esc(r.n.id)} ${esc(nameOf(r.n.t))}">${tw}<span class="nm">${ST_ICON[r.n.t.status] || ""} ${esc(nameOf(r.n.t))}</span></div>`;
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
    <section class="admin-card"><h3>🔑 この端末の更新設定</h3>
      <p>「🙋 あなたの作業」のチェック・回答を保存するための合言葉です。端末ごとに1回だけ登録します(この端末のブラウザにだけ保存され、リポジトリには書きません)。${S.gasUrl ? "" : "<br><b>更新用のGASがまだ設定されていません。</b>設定されるまでは、チェックは「未保存」のまま端末に残ります。"}</p>
      <label class="set-row">合言葉 <input type="password" id="set-pass" autocomplete="off" value="" placeholder="${getPass() ? "登録済み(変更するときだけ入力)" : "合言葉を入力"}"></label>
      <label class="set-row">端末の名前(任意) <input type="text" id="set-device" maxlength="40" value="${esc((() => { try { return localStorage.getItem(DEVICE_KEY) || ""; } catch (e) { return ""; } })())}" placeholder="例: iPhone / 自宅PC"></label>
      <div class="btns"><button type="button" class="btn-primary" data-pass="save">登録して接続テスト</button><button type="button" class="btn-secondary" data-pass="forget">この端末から消す</button></div>
      <p class="muted" id="set-msg" role="status" aria-live="polite"></p></section>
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
  for (let p = n.parent; p; p = p.parent) ancestors.unshift(`${p.id} ${nameOf(p.t)}`);
  const crumbs = [CAT_ICON[n.cat] + " " + n.cat, n.group, ...ancestors];
  $("#modal-head-content").innerHTML = `
    <div class="modal-crumb">${crumbs.map(esc).join(" › ")}</div>
    <div class="modal-tid">${esc(t.id)}${n.repo && n.repo !== n.cat ? ` ・ ${esc(n.repo)}` : ""}</div>
    <h2 class="modal-title" id="modal-title">${esc(nameOf(t))}</h2>
    <div class="modal-badges">${stBadge(t.status)} ${priBadge(t.priority)} ${n.overdue ? `<span class="late">⚠ 期限から${n.delayDays}日超過</span>` : ""}</div>
    ${n.children.length || t.status === "完了" ? progHtml(n) : ""}`;
  $("#modal-body").innerHTML = taskBodyHtml(n);
  updateAnswerProgress(id);
}

// ---- タスク詳細の本文(PTD-191、2027-01-02) ----
// 重要情報(目的→状況→判断→次にやること→ルーム)を上に、詳細は折りたたむ。同じ文章は1か所だけに出す。
const PACK_RE = /(?=[①②③④⑤⑥⑦⑧⑨])/;
function packedItems(s) {
  // 旧形式の文章で ①②… が2つ以上あるときだけ箇条に分ける(整理前のデータの読みやすさのため)
  const str = String(s || "").trim();
  const parts = str.split(PACK_RE).map((x) => x.trim()).filter(Boolean);
  return (str.match(/[①②③④⑤⑥⑦⑧⑨]/g) || []).length >= 2 ? parts : null;
}
function textBlock(s) {
  const items = packedItems(s);
  if (items) return `<ul class="m-list">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  return `<p class="m-p">${esc(s)}</p>`;
}
const normTxt = (s) => String(s || "").replace(/\s+/g, "");
function activeQuestions(t) {
  const d = t.decision || {};
  return (Array.isArray(d.questions) ? d.questions : []).filter((q) => q && typeof q === "object" && q.status !== "withdrawn");
}
function qOptions(q) {
  if (Array.isArray(q.options) && q.options.length) return q.options;
  if (q.type === "yesno") return [{ id: "YES", label: "はい" }, { id: "NO", label: "いいえ" }];
  return [];
}
// 回答の下書き(端末内だけ。tasks.jsonは書き換えない)。質問IDと版(revision)で区別し、版が変わった質問の古い回答は使わない。
const ANS_KEY = "wbs-answers-v1";
function ansStore() { try { return JSON.parse(localStorage.getItem(ANS_KEY) || "{}"); } catch (e) { return {}; } }
function ansSave(st) { try { localStorage.setItem(ANS_KEY, JSON.stringify(st)); } catch (e) { /* 保存できない環境では画面上だけ */ } S.ansMem = st; }
function ansKey(q) { return `${q.id}@${q.revision || 1}`; }
function ansGet(q) { const st = S.ansMem || ansStore(); return st[ansKey(q)] || { sel: [], other: "", hold: false }; }
function ansSet(q, a) { const st = { ...(S.ansMem || ansStore()) }; st[ansKey(q)] = a; ansSave(st); }
function isAnswered(q, a) { return a.hold || a.sel.length > 0 || !!(a.other || "").trim(); }

function questionHtml(t, q, i) {
  const a = ansGet(q), opts = qOptions(q), multi = q.type === "multi";
  const num = "❶❷❸❹❺❻❼❽❾❿"[i] || `${i + 1}.`;
  const rec = q.recommendation && (q.recommendation.optionIds || []).length ? q.recommendation : null;
  const recLabel = rec ? rec.optionIds.map((oid) => { const o = opts.find((x) => x.id === oid); return o ? o.label : oid; }).join("・") : "";
  const ref = q.reference ? (Array.isArray(q.reference) ? `<ul class="m-list">${q.reference.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : `<p class="m-p">${esc(q.reference)}</p>`) : "";
  const answered = q.status === "answered";
  const optBtn = (o) => `<button type="button" class="q-opt" data-q="${esc(q.id)}" data-opt="${esc(o.id)}" aria-pressed="${a.sel.includes(o.id)}"${answered ? " disabled" : ""}>
      <span class="mk ${multi ? "sq" : ""}" aria-hidden="true"></span><span class="q-opt-l">${esc(o.label)}${o.description ? `<span class="q-opt-d">${esc(o.description)}</span>` : ""}</span>
      ${o.current ? `<span class="q-now">今の設定</span>` : ""}${rec && rec.optionIds.includes(o.id) ? `<span class="q-rec-tag">AI推奨</span>` : ""}</button>`;
  return `<section class="q-card" data-qcard="${esc(q.id)}">
    <div class="q-head"><span class="q-num" aria-hidden="true">${num}</span><span class="q-title">${esc(q.title || "")}</span></div>
    <p class="q-text">${esc(q.question || "")}${multi ? `<span class="q-hint">(複数選択可)</span>` : ""}</p>
    ${q.reason ? `<p class="q-why">理由: ${esc(q.reason)}</p>` : ""}
    ${answered ? `<p class="q-done">✅ 回答済み: ${esc(q.answer || "")}</p>` : `
    ${opts.length ? `<div class="q-opts" role="${multi ? "group" : "radiogroup"}" aria-label="${esc(q.title || "")}">${opts.map(optBtn).join("")}</div>` : ""}
    <div class="q-extra">
      <button type="button" class="q-chip" data-q="${esc(q.id)}" data-hold aria-pressed="${a.hold}">保留</button>
      ${opts.length ? `<button type="button" class="q-chip" data-q="${esc(q.id)}" data-other-toggle aria-pressed="${!!a.otherOpen || !!a.other}">その他(自由記述)</button>` : ""}
    </div>
    <textarea class="q-free" data-q="${esc(q.id)}" data-free placeholder="${opts.length ? "その他の回答を書く" : "回答を書く"}" ${opts.length && !(a.otherOpen || a.other) ? "hidden" : ""}>${esc(a.other || "")}</textarea>`}
    ${ref ? `<div class="q-ref"><span class="q-ref-h">参考</span>${ref}</div>` : ""}
    <div class="q-rec">💡 AIの推奨: ${rec ? `<b>${esc(recLabel)}</b>${rec.reason ? `<details class="q-rec-d"><summary>推奨理由を見る</summary><p class="m-p">${esc(rec.reason)}</p>${rec.basis ? `<p class="m-p muted">根拠: ${esc(rec.basis)}</p>` : ""}</details>` : ""}` : `<span class="muted">記録なし</span>`}</div>
  </section>`;
}
function mainRoom(n) { return n.rooms.find((r) => r.main && r.key) || n.rooms.find((r) => r.active && r.key) || n.rooms.find((r) => r.key) || null; }
function answerText(id) {
  const n = S.byId.get(id); if (!n) return "";
  const t = n.t, qs = activeQuestions(t).filter((q) => q.status !== "answered");
  const memo = (S.ansMemo || {})[id] || "";
  const lines = [`タスク ${t.id}「${nameOf(t)}」の確認事項について回答します。`, ""];
  qs.forEach((q, i) => {
    const a = ansGet(q), opts = qOptions(q);
    lines.push(`【${i + 1}. ${q.title || ""}】(${q.id} 版${q.revision || 1})`);
    if (a.hold) lines.push("保留します。");
    else if (!isAnswered(q, a)) lines.push("未回答");
    else {
      a.sel.forEach((oid) => { const o = opts.find((x) => x.id === oid); lines.push(`${oid}: ${o ? o.label : "(選択肢が見つかりません)"}`); });
      if ((a.other || "").trim()) lines.push(`${a.sel.length ? "補足" : "回答"}: ${a.other.trim()}`);
    }
    lines.push("");
  });
  if (memo.trim()) lines.push(`追加コメント: ${memo.trim()}`, "");
  lines.push(`この回答をもとに作業を進め、tasks.jsonの${t.id}の decision.questions に回答(answer・status)と対応内容を記録してください。未回答・保留の質問は残してください。`);
  return lines.join("\n");
}
function updateAnswerProgress(id) {
  const n = S.byId.get(id); if (!n) return;
  const qs = activeQuestions(n.t).filter((q) => q.status !== "answered");
  const done = qs.filter((q) => isAnswered(q, ansGet(q))).length;
  document.querySelectorAll("[data-ans-count]").forEach((el) => { el.textContent = `回答済み ${done} / ${qs.length}`; });
  const bar = document.querySelector("[data-ans-bar]"); if (bar) bar.style.width = qs.length ? `${Math.round(done / qs.length * 100)}%` : "0";
}

function findQuestion(qid) {
  const tid = String(qid).replace(/-Q\d+$/, ""); const n = S.byId.get(tid); if (!n) return null;
  return activeQuestions(n.t).find((q) => q.id === qid) || null;
}
function rerenderTaskBody() {
  const id = S.modal && S.modal.id; if (!id) return;
  const body = $("#modal-body"); const top = body ? body.scrollTop : 0;
  renderTaskModalBody(id); if (body) body.scrollTop = top;
}


async function passAction(kind) {
  const msg = $("#set-msg");
  if (kind === "forget") { try { localStorage.removeItem(PASS_KEY); } catch (e) { /* 無し */ } msg.textContent = "この端末から合言葉を消しました"; render(); return; }
  const v = $("#set-pass").value, dev = $("#set-device").value.trim();
  try { if (v) localStorage.setItem(PASS_KEY, v); localStorage.setItem(DEVICE_KEY, dev); } catch (e) { msg.textContent = "この端末では保存できません(プライベートブラウズ等)"; return; }
  msg.textContent = "接続テスト中…";
  try { const j = await callGas({ action: "ping" }); msg.textContent = `✅ 接続できました(GAS ${j.version})`; }
  catch (e) { msg.textContent = `⚠ ${e.message}`; }
}

/* ---------- 画面のチェック・回答の保存(PTD-192) ----------
 * チェックはまず「未保存」として端末にため、「💾 更新」でGASへ送る。GASが data/user-actions.json に記録し、
 * GitHub Actions が tasks.json へ反映する。保存に失敗したら「未保存」のまま残す(完了したように見せない)。 */
async function loadUserActions() {
  try {
    // GitHub APIが応答しないときに画面全体が止まらないよう、5秒で公開ページのコピーへ切り替える
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 5000);
    const r = await fetch(UA_API, { headers: { Accept: "application/vnd.github.raw+json" }, cache: "no-store", signal: ac.signal }).finally(() => clearTimeout(timer));
    if (r.ok) return await r.json();
  } catch (e) { /* 公開ページのコピーへ */ }
  try { return await fetchJson(UA_URL); } catch (e) { return null; }
}
function overlayUserActions() {
  // まだtasks.jsonへ反映されていない記録(applied=false)を重ねる。反映済みはtasks.jsonが正しい
  const evs = [...(S.uaEvents || []), ...(S.uaLocal || [])].filter((e) => e && !e.applied);
  const seen = new Set();
  for (const e of evs) {
    if (seen.has(e.id)) continue; seen.add(e.id);
    const n = S.byId.get(e.taskId); if (!n) continue;
    const a = (n.t.nextActions || []).find((x) => x && x.id === e.actionId); if (!a) continue;
    Object.assign(a, e.status === "done" ? { status: "done", doneAt: e.at, doneBy: "ユーザー" } : { status: "pending", doneAt: null, doneBy: null });
    if (e.answer != null) a.answer = e.answer;
    a._pendingApply = true;
    if ((e.at || "") > (n.t.updatedAt || "")) n.t.updatedAt = e.at;
  }
}
function pendStore() { try { return JSON.parse(localStorage.getItem(PEND_KEY) || "{}"); } catch (e) { return {}; } }
function pendSave(p) { try { localStorage.setItem(PEND_KEY, JSON.stringify(p)); } catch (e) { /* 画面上だけ */ } S.pendMem = p; }
function pendAll() { return S.pendMem || pendStore(); }
function pendFor(taskId) { return Object.values(pendAll()).filter((x) => x.taskId === taskId); }
function effAction(a) { const p = a.id && pendAll()[a.id]; return p ? { ...a, status: p.status, answer: p.answer != null ? p.answer : a.answer, _unsaved: true } : a; }
function setPending(taskId, a, patch) {
  const p = { ...pendAll() };
  const cur = p[a.id] || { taskId, actionId: a.id, status: a.status === "done" ? "done" : "pending", answer: a.answer == null ? null : a.answer };
  const next = { ...cur, ...patch };
  // サーバーの状態と同じに戻ったら未保存から外す
  if (next.status === (a.status === "done" ? "done" : "pending") && (next.answer || "") === (a.answer || "")) delete p[a.id]; else p[a.id] = next;
  pendSave(p);
}
function getPass() { try { return localStorage.getItem(PASS_KEY) || ""; } catch (e) { return ""; } }
async function callGas(payload) {
  if (!S.gasUrl) throw new Error("更新用のGASがまだ設定されていません(設定後に使えます。チェックは未保存のまま残ります)");
  const pass = getPass();
  if (!pass) throw new Error("この端末に合言葉が登録されていません(⚙️管理 → 🔑 この端末の更新設定)");
  let r;
  try {
    r = await fetch(S.gasUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...payload, pass }) });
  } catch (e) { throw new Error("通信できませんでした(電波・GASのURLを確認してください)"); }
  let j = null; try { j = await r.json(); } catch (e) { /* 下で扱う */ }
  if (!r.ok || !j) throw new Error(`GASから正しい応答がありませんでした(HTTP ${r.status})`);
  if (!j.ok) throw new Error(j.error || "保存に失敗しました");
  return j;
}
async function saveChanges(taskId) {
  const list = pendFor(taskId);
  if (!list.length || (S.saving && S.saving.state === "saving")) return;
  S.saving = { taskId, state: "saving" }; rerenderTaskBody();
  try {
    let device = ""; try { device = localStorage.getItem(DEVICE_KEY) || ""; } catch (e) { /* 無し */ }
    const j = await callGas({ action: "save", device, changes: list.map(({ taskId: t, actionId, status, answer }) => ({ taskId: t, actionId, status, answer })) });
    S.uaLocal = [...(S.uaLocal || []), ...(j.events || [])];
    const p = { ...pendAll() }; list.forEach((x) => delete p[x.actionId]); pendSave(p);
    S.saving = { taskId, state: "done", msg: `✅ ${j.saved}件を保存しました(${j.at})。tasks.jsonへの反映は1〜2分で自動で行われます。` };
    buildIndex(); render();
  } catch (e) {
    S.saving = { taskId, state: "error", msg: `⚠ 保存できませんでした: ${e.message}(チェックは「未保存」のまま残っています)` };
  }
  rerenderTaskBody();
}
function todoItemHtml(t, a0, checkable) {
  const a = effAction(a0), done = a.status === "done";
  const state = a._unsaved ? `<span class="todo-st unsaved">● 未保存</span>` : done ? `<span class="todo-st done">✅ 完了${a.doneAt ? ` ${esc(fmtTouched(a.doneAt))}` : ""}${a0._pendingApply ? "(反映待ち)" : ""}</span>` : `<span class="todo-st">未対応</span>`;
  const id = esc(a0.id || "");
  let ans = "";
  if (checkable && (a.answerType === "text" || a.answerType === "choice")) {
    const opts = Array.isArray(a.options) ? a.options : [];
    ans = a.answerType === "choice" && opts.length
      ? `<div class="todo-ans" role="radiogroup" aria-label="回答">${opts.map((o) => `<button type="button" class="q-chip" role="radio" aria-checked="${a.answer === o}" data-todo-ans="${id}" data-val="${esc(o)}">${esc(o)}</button>`).join("")}</div>`
      : `<textarea class="todo-text" data-todo-text="${id}" rows="2" placeholder="回答を書いてください(例: 載せるアプリの名前)">${esc(a.answer || "")}</textarea>`;
  } else if (a.answer) ans = `<div class="muted todo-answer">回答: ${esc(a.answer)}</div>`;
  const box = checkable
    ? `<input type="checkbox" class="todo-cb" data-todo="${id}" data-task="${esc(t.id)}" ${done ? "checked" : ""} aria-label="${esc(a.title)}を完了にする">`
    : `<span class="todo-dot" aria-hidden="true">${done ? "☑" : "・"}</span>`;
  return `<li class="todo${done ? " is-done" : ""}"><label class="todo-row">${box}<span class="todo-title">${esc(a.title)}</span></label>${state}${a.room ? `<span class="who">${esc(a.room)}</span>` : ""}${ans}</li>`;
}
function refreshSaveBar(taskId) {
  const el = document.querySelector(`[data-savebar="${CSS.escape(taskId)}"]`); const n = S.byId.get(taskId);
  if (el && n) el.outerHTML = saveBarHtml(n.t);
}
function saveBarHtml(t) {
  const n = pendFor(t.id).length, st = S.saving && S.saving.taskId === t.id ? S.saving : null;
  const msg = st ? `<div class="save-msg ${st.state}" role="status" aria-live="polite">${st.state === "saving" ? "⏳ 保存中…" : esc(st.msg || "")}</div>` : "";
  if (!n && !msg) return `<div class="save-bar" data-savebar="${esc(t.id)}" hidden></div>`;
  return `<div class="save-bar" data-savebar="${esc(t.id)}">${n ? `<button type="button" class="btn-primary q-btn" data-save-task="${esc(t.id)}" ${st && st.state === "saving" ? "disabled" : ""}>💾 更新(未保存 ${n}件)</button>` : ""}${msg}</div>`;
}
const UNVERIFIED_TPL = (t, topic) => `【経緯の確認依頼】タスク ${t.id}「${nameOf(t)}」について、次の点が記録(tasks.json・コミット)から確認できませんでした。\n確認したい点: ${topic}\n当時の会話や作業から確かめ、分かった内容を tasks.json の timeline(これまでの経緯)・progressTable(現在の状況)へ反映してください。分からない場合は、推測せず「分からない」と答えてください。`;
function fallbackRoom() { const r = S.registry.find((x) => x.role === "マネージャールーム" && x.sessionId); return r ? { key: r.sessionId, name: r.name } : null; }
function allRoomsOf(n) {
  // このタスク自身のルームと、子孫タスクのルーム(区別して表示)。親にだけあれば子でも「親タスクのルーム」として見せる
  const own = n.rooms;
  const kids = [];
  const walkK = (m) => m.children.forEach((c) => { if (c.rooms.length) kids.push({ n: c, rooms: c.rooms }); walkK(c); });
  walkK(n);
  let inherited = null;
  if (!own.length) for (let p = n.parent; p; p = p.parent) if (p.rooms.length) { inherited = { n: p, rooms: p.rooms }; break; }
  return { own, kids, inherited };
}

function taskBodyHtml(n) {
  const t = n.t, d = t.decision && typeof t.decision === "object" ? t.decision : {};
  const sec = (title, body, cls = "") => body ? `<section class="m-sec ${cls}"><h3>${title}</h3>${body}</section>` : "";
  const fold = (title, count, body, open = false) => body ? `<details class="m-fold"${open ? " open" : ""}><summary>${title}${count !== "" ? `<span class="c">${esc(String(count))}</span>` : ""}</summary><div class="m-fold-b">${body}</div></details>` : "";
  const seen = new Set(); // 同じ文章は1か所だけ
  const once = (s) => { const k = normTxt(s); if (!k || seen.has(k)) return false; seen.add(k); return true; };
  once(nameOf(t));

  // 目的・概要
  const goal = t.goal && once(t.goal) ? t.goal : "";
  const overview = t.title && t.task && normTxt(t.task) !== normTxt(t.title) && !goal && once(t.task) ? t.task : "";
  const goalHtml = goal ? sec("🎯 当初の目的", `<p class="m-p">${esc(goal)}</p>`) : overview ? sec("📝 概要", `<p class="m-p">${esc(overview)}</p>`) : "";

  // これまでの経緯(上部に常時表示、PTD-192)
  const room0 = mainRoom(n) || (allRoomsOf(n).inherited && allRoomsOf(n).inherited.rooms.find((r) => r.key)) || fallbackRoom();
  const unv = (topic, prompt, key) => { const rk = key || (room0 && room0.key) || ""; return `<button type="button" class="unverified" data-unverified="${esc(t.id)}" data-room="${esc(rk)}" data-prompt="${esc(prompt || UNVERIFIED_TPL(t, topic))}" title="確認用の文をコピーして、担当のClaudeルームを開きます">❓ 経緯未確認: ${esc(topic)} ↗</button>`; };
  const tl = (Array.isArray(t.timeline) ? t.timeline : []).filter((x) => x && x.text);
  const unvList = (Array.isArray(t.unverified) ? t.unverified : []).filter((x) => x && x.topic);
  const tlHtml = tl.length || unvList.length ? sec("🕘 これまでの経緯", `${tl.length ? `<ol class="m-story">${tl.map((x) => `<li>${x.date ? `<span class="d">${esc(shortD(x.date) || x.date)}</span>` : ""}<span>${esc(x.text)}</span></li>`).join("")}</ol>` : ""}${unvList.length ? `<div class="unv-list">${unvList.map((u) => unv(u.topic, u.prompt, u.roomKey)).join("")}</div>` : ""}<p class="muted q-note">詳しい履歴は下の「📋 作業履歴」「🗒 経緯・ご指示の原文」にあります。</p>`) : "";
  const ptab = (Array.isArray(t.progressTable) ? t.progressTable : []).filter((x) => x && x.item);
  const stCls = (s) => ({ "完了": "done", "対応中": "doing", "ユーザー確認待ち": "wait", "ユーザー判断待ち": "wait", "未着手": "todo", "保留": "hold", "経緯未確認": "unv" })[s] || "todo";
  const ptabHtml = ptab.length ? `<table class="m-ptab"><thead><tr><th>対応内容</th><th>状況</th></tr></thead><tbody>${ptab.map((x) => `<tr><td>${esc(x.item)}${x.note ? `<div class="muted">${esc(x.note)}</div>` : ""}</td><td><span class="ps ps-${stCls(x.state)}">${x.state === "完了" ? "✅" : x.state.includes("待ち") ? "⏳" : x.state === "経緯未確認" ? "❓" : "・"} ${esc(x.state)}</span></td></tr>`).join("")}</tbody></table>` : "";
  const crit = (Array.isArray(t.doneCriteria) ? t.doneCriteria : []).filter(Boolean);
  const critHtml = crit.length ? sec("🏁 完了条件", `<ul class="m-list">${crit.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`) : "";

  // 現在の状況・問題点
  const cs = t.currentSummary && once(t.currentSummary) ? t.currentSummary : "";
  const blockers = (Array.isArray(t.blockers) ? t.blockers : []).filter(Boolean);
  const review = typeof t.needsReview === "string" && t.needsReview.trim() ? `<div class="m-review">⚠ 要確認: ${esc(t.needsReview)}</div>` : "";
  const statusHtml = cs || blockers.length || review || ptabHtml ? sec("📌 現在の状況", `${cs ? `<p class="m-p">${esc(cs)}</p>` : ""}${ptabHtml}${blockers.length ? `<div class="m-sub">⚠ 問題点(止まっている原因)</div><ul class="m-list">${blockers.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}${review}`) : "";

  // 判断事項
  const qs = activeQuestions(t), openQs = qs.filter((q) => q.status !== "answered");
  let decHtml = "";
  const room = mainRoom(n);
  const roomBtn = room ? `<a class="btn-secondary q-btn" href="${roomUrl(room.key)}" target="_blank" rel="noopener" data-room-link title="${esc(room.name)}">💬 Claudeルームを開いて回答</a><span class="muted q-note">回答先: ${esc(room.name)}</span>` : `<span class="no-room">ルーム未紐づけ(回答文をコピーして、担当のルームに貼ってください)</span>`;
  if (qs.length) {
    decHtml = `<section class="m-dec" aria-label="あなたの判断が必要です">
      <div class="m-dec-head">🔴 あなたの判断が必要です<span class="m-dec-cnt" data-ans-count></span></div>
      ${qs.map((q, i) => questionHtml(t, q, i)).join("")}
      ${openQs.length ? `<div class="q-memo"><label for="q-memo">✍ 追加コメント(任意)</label><textarea id="q-memo" data-memo="${esc(t.id)}" placeholder="自由に書けます">${esc((S.ansMemo || {})[t.id] || "")}</textarea></div>
      <div class="q-prog"><span data-ans-count></span><div class="q-bar"><i data-ans-bar></i></div></div>
      <div class="q-actions"><button type="button" class="btn-primary q-btn" data-copy-answer="${esc(t.id)}">📋 回答内容をコピー</button>${roomBtn}</div>
      <p class="muted q-note">選んだ内容はこの端末にだけ一時保存されます。回答の反映は、Claudeのルームに貼って行います(この画面からtasks.jsonは書き換えません)。</p>` : ""}
    </section>`;
    qs.forEach((q) => { once(q.question); });
    once(d.reason);
  } else if (d.needed) {
    once(d.reason);
    decHtml = `<section class="m-dec"><div class="m-dec-head">🔴 あなたの判断が必要です</div>
      <div class="m-dec-legacy">${textBlock(d.reason || "内容が記録されていません")}${d.recommendation ? `<p class="m-p"><b>💡 AIの推奨:</b> ${esc(d.recommendation)}</p>` : `<p class="m-p muted">💡 AIの推奨: 記録なし</p>`}
      <p class="muted q-note">※ このタスクの判断事項は、まだ質問ごとに整理されていません。</p></div>
      <div class="q-actions">${roomBtn}</div></section>`;
  }

  // 次にやること(ユーザー/AIを分ける)
  const all = (Array.isArray(t.nextActions) ? t.nextActions : []).filter((a) => a && a.title);
  const userAll = all.filter((a) => a.assignee === "ユーザー"), aiAll = all.filter((a) => a.assignee !== "ユーザー");
  const doneN = (arr) => arr.filter((a) => effAction(a).status === "done").length;
  const closed = isClosed(t.status);
  let nextHtml = "";
  if (userAll.length) {
    const canCheck = (a) => !!a.id && !closed;
    nextHtml += sec(`🙋 あなたの作業<span class="todo-count">${doneN(userAll)}/${userAll.length}件</span>`,
      `<ul class="m-todo check">${userAll.map((a) => todoItemHtml(t, a, canCheck(a))).join("")}</ul>${saveBarHtml(t)}${userAll.some((a) => !a.id) ? `<p class="muted q-note">※ IDの無い古い作業項目はチェックできません。</p>` : ""}`);
  }
  const aiOpen = aiAll.filter((a) => a.status !== "done");
  if (aiAll.length) nextHtml += sec(`📌 AI側の残作業<span class="todo-count">${doneN(aiAll)}/${aiAll.length}件</span>`, `<ul class="m-todo">${[...aiOpen, ...aiAll.filter((a) => a.status === "done")].map((a) => todoItemHtml(t, a, false)).join("")}</ul>`);
  if (!all.length && t.nextAction && once(t.nextAction)) nextHtml += sec("▶ 次にやること", textBlock(t.nextAction));

  // 対応ルーム
  const roomRow = (r) => `<div class="m-room">${roomLink(r)}${r.key ? `<a class="btn-secondary resume-btn" href="${roomUrl(r.key)}" target="_blank" rel="noopener" data-resume="${esc(n.id)}" title="再開用の一文をコピーしてからルームを開きます">▶ このルームで再開</a>` : ""}<span class="muted">${esc(r.account || "アカウント未設定")} ・ ${esc(r.role || "役割未設定")} ・ ${r.active ? "使用中" : "過去のルーム"}${r.main ? " ・ メイン" : ""}${r.lastAt ? ` ・ 最終 ${esc(r.lastAt)}` : ""}${r.source ? ` ・ 根拠: ${esc(r.source)}` : ""}</span></div>`;
  const AR = allRoomsOf(n);
  let roomsHtml = "";
  if (AR.own.length) roomsHtml += `<div class="m-sub">このタスクのルーム</div><div class="m-rooms">${AR.own.map(roomRow).join("")}</div>`;
  if (AR.inherited) roomsHtml += `<div class="m-sub">親タスク(${esc(AR.inherited.n.id)} ${esc(nameOf(AR.inherited.n.t))})のルーム</div><div class="m-rooms">${AR.inherited.rooms.map(roomRow).join("")}</div>`;
  if (AR.kids.length) { // 同じルームは1回だけ出し、そのルームで対応した子タスクを並べる
    const byRoom = new Map();
    AR.kids.forEach((k) => k.rooms.forEach((r) => { const key = r.key || r.name; if (!byRoom.has(key)) byRoom.set(key, { r, kids: [] }); byRoom.get(key).kids.push(k.n); }));
    const ownKeys = new Set(AR.own.map((r) => r.key || r.name));
    roomsHtml += `<div class="m-sub">子タスクのルーム</div><div class="m-rooms">${[...byRoom.values()].map(({ r, kids }) => `<div class="m-kidroom">${roomRow(r)}<div class="kid-list">${ownKeys.has(r.key || r.name) ? `<span class="muted">このタスクと同じルーム ・ </span>` : ""}${kids.map((c) => `<button type="button" class="linkish" data-open="${esc(c.id)}" title="${esc(nameOf(c.t))}">${esc(c.id)}</button>`).join(" ")}<span class="muted">(${kids.length}件)</span></div></div>`).join("")}</div>`;
  }
  if (!roomsHtml) roomsHtml = `<span class="no-room">ルーム未紐づけ(記録からルームを特定できませんでした)</span>`;

  // 詳細(折りたたみ)
  const kids = sortNodes(n.children);
  const parentLine = n.parent ? `<div class="mini-task" tabindex="0" data-open="${esc(n.parent.id)}"><span class="task-id">親 ${esc(n.parent.id)}</span><span class="t">${esc(nameOf(n.parent.t))}</span>${stBadge(n.parent.t.status)}</div>` : "";
  const kidsLines = kids.map((c) => `<div class="mini-task" tabindex="0" data-open="${esc(c.id)}"><span class="task-id">${esc(c.id)}</span><span class="t">${esc(nameOf(c.t))}</span>${stBadge(c.t.status)}</div>`).join("");
  const rel = (t.relatedTasks || []).filter((r) => r && S.byId.has(r.id)).map((r) => `<div class="mini-task" tabindex="0" data-open="${esc(r.id)}"><span class="task-id">関連 ${esc(r.id)}</span><span class="t">${esc(nameOf(S.byId.get(r.id).t))}</span>${stBadge(S.byId.get(r.id).t.status)}</div>`).join("");
  const famCount = (n.parent ? 1 : 0) + kids.length + (t.relatedTasks || []).filter((r) => r && S.byId.has(r.id)).length;
  const famHtml = famCount ? `<div class="m-children">${parentLine}${kidsLines}${rel}</div>` : "";

  const hist = [...(t.checkHistory || [])].filter((c) => c && typeof c === "object").reverse();
  const HIST_FIRST = 10;
  const histItem = (c) => `<div class="hist-item"><div class="d">${esc(c.date || "")}${c.start && c.end ? ` ${esc(c.start)}〜${esc(c.end)}` : ""}${c.room ? ` ・ 💬 ${esc(c.room)}` : ""}</div><div class="s">${esc(c.summary || c.result || "")}</div></div>`;
  const histHtml = hist.length ? `<div class="m-tl">${hist.slice(0, HIST_FIRST).map(histItem).join("")}</div>${hist.length > HIST_FIRST ? `<details class="m-more"><summary>さらに古い履歴(${hist.length - HIST_FIRST}件)</summary><div class="m-tl">${hist.slice(HIST_FIRST).map(histItem).join("")}</div></details>` : ""}` : "";

  const sc = t.schedule || {};
  const dates = [["開始予定", sc.start], ["終了予定", sc.plannedEnd], ["実際の完了日", sc.actualEnd]].filter(([, v]) => isDate(v));
  let delay = "";
  if (n.overdue) delay = `<span class="late">期限から${n.delayDays}日超過</span>`;
  else if (t.status === "完了" && isDate(sc.actualEnd) && isDate(sc.plannedEnd)) { const dd = diffDays(parseD(sc.actualEnd), parseD(sc.plannedEnd)); delay = dd > 0 ? `予定より${dd}日遅れて完了` : dd < 0 ? `予定より${-dd}日早く完了` : "予定どおり完了"; }
  const datesHtml = dates.length ? `<div class="m-dates">${dates.map(([k, v]) => `<div><span>${k}</span>${esc(v)}</div>`).join("")}${delay ? `<div><span>遅延状況</span>${delay}</div>` : ""}</div>` : "";

  const issues = (t.issues || []).filter((i) => i && typeof i === "object");
  const issuesHtml = issues.length ? issues.map((i) => `<div class="hist-item"><div class="d">${esc(i.id || "")} ・ ${esc(i.status || "")}</div><div class="s"><b>${esc(i.title || "")}</b>\n${esc(i.content || "")}${i.resolution ? `\n対応: ${esc(i.resolution)}` : ""}</div></div>`).join("") : "";

  const techParts = [];
  if (t.subtitle && once(t.subtitle)) techParts.push(`<p class="m-p">${esc(t.subtitle)}</p>`);
  if (t.detail && once(t.detail)) techParts.push(`<div class="body">${esc(t.detail)}</div>`);
  if (t.content) techParts.push(`<div class="body">${esc(Array.isArray(t.content) ? t.content.map((c) => `・${typeof c === "string" ? c : JSON.stringify(c)}`).join("\n") : typeof t.content === "string" ? t.content : JSON.stringify(t.content))}</div>`);
  if (t.title && t.task && normTxt(t.task) !== normTxt(t.title) && !overview && once(t.task)) techParts.push(`<p class="m-p"><b>正式名称:</b> ${esc(t.task)}</p>`);
  const lg = t.legacy && typeof t.legacy === "object" ? Object.entries(t.legacy).filter(([k, v]) => !["savedAt", "by"].includes(k) && v) : [];
  if (lg.length) { // 元の値どうしが同じ文章なら2回目は「〜と同じ」とだけ出す
    const shown = new Map();
    techParts.push(`<details class="m-more"><summary>整理前の元の文章(${lg.length}項目)</summary>${lg.map(([k, v]) => {
      const str = typeof v === "string" ? v : JSON.stringify(v, null, 1); const key = normTxt(str);
      if (shown.has(key)) return `<div class="m-sub">${esc(k)}</div><p class="m-p muted">(${esc(shown.get(key))}と同じ)</p>`;
      if (seen.has(key)) return `<div class="m-sub">${esc(k)}</div><p class="m-p muted">(上に表示している文章と同じ)</p>`;
      shown.set(key, k); return `<div class="m-sub">${esc(k)}</div><div class="body">${esc(str)}</div>`;
    }).join("")}</details>`);
  }

  const links = [];
  if (n.repo && !["勉強", "ルーティン", "相談事項"].includes(n.repo) && /^[A-Za-z0-9._-]+$/.test(n.repo)) links.push(`<a href="https://github.com/gurii-gabreh/${esc(n.repo)}" target="_blank" rel="noopener">📦 ${esc(n.repo)}(GitHub)</a>`);
  const out = t.output;
  if (out) String(out).split(/\s+/).filter((u) => /^https?:\/\//.test(u)).forEach((u) => links.push(`<a href="${esc(u)}" target="_blank" rel="noopener">🔗 ${esc(u.length > 60 ? u.slice(0, 60) + "…" : u)}</a>`));
  const outText = out && !/^https?:\/\//.test(String(out).trim()) ? `<div class="body muted">成果物: ${esc(out)}</div>` : "";
  const linksHtml = links.length || outText ? `<div style="display:flex;flex-direction:column;gap:4px">${links.join("")}</div>${outText}` : "";

  return `
    ${goalHtml}
    ${tlHtml}
    ${statusHtml}
    ${decHtml}
    ${nextHtml}
    ${critHtml}
    ${sec("💬 対応ルーム", roomsHtml)}
    <div class="m-folds">
    ${fold("🧩 親・子・関連タスク", famCount ? `${famCount}件` : "", famHtml)}
    ${fold("🗒 経緯・ご指示の原文", "", t.note ? `<div class="body">${esc(t.note)}</div>` : "")}
    ${fold("📋 作業履歴", hist.length ? `${hist.length}件` : "", histHtml)}
    ${fold("📅 スケジュール", "", datesHtml)}
    ${fold("⚠ 課題", issues.length ? `${issues.length}件` : "", issuesHtml)}
    ${fold("🔧 技術的な詳細", "", techParts.join(""))}
    ${fold("🔗 成果物・資料", "", linksHtml)}
    </div>
    <p class="muted m-foot">最終更新: ${esc(n.touched ? fmtTouched(n.touched) : "記録なし")}${t.legacyId ? ` ・ 旧ID ${esc(t.legacyId)}` : ""} ・ <a href="#task=${esc(t.id)}" data-copy-link="${esc(t.id)}">このタスクのリンクをコピー</a></p>`;
}

function resumeText(id) {
  const n = S.byId.get(id); if (!n) return "";
  const t = n.t, d = t.decision;
  return [
    `タスクID ${t.id}「${nameOf(t)}」の続きをこのルームで進めます。`,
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
// 一覧の「次:」1行。整理済みなら「判断n件」や担当付きの作業を出す(PTD-191)
function nextLine(t) {
  const qs = activeQuestions(t).filter((q) => q.status !== "answered");
  if (qs.length) return `判断${qs.length}件(${qs.map((q) => q.title).filter(Boolean).slice(0, 2).join("・")}${qs.length > 2 ? "…" : ""})`;
  const a = (Array.isArray(t.nextActions) ? t.nextActions : []).find((x) => x && x.title && x.status !== "done");
  if (a) return `${a.assignee === "ユーザー" ? "あなた" : "AI"}: ${a.title}`;
  return String(t.nextAction || "").split("\n")[0];
}
// 見出しは短い名前(title)を優先し、無ければtask(PTD-191)
function nameOf(t) { return (t && (t.title || t.task)) || ""; }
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
document.addEventListener("change", (e) => {
  const cb = e.target.closest && e.target.closest("[data-todo]");
  if (!cb) return;
  const n = S.byId.get(cb.dataset.task); const a = n && (n.t.nextActions || []).find((x) => x.id === cb.dataset.todo);
  if (!a) return;
  setPending(n.id, a, { status: cb.checked ? "done" : "pending" });
  if (S.saving && S.saving.taskId === n.id && S.saving.state !== "saving") S.saving = null;
  rerenderTaskBody();
});
document.addEventListener("click", async (e) => {
  const el = e.target;
  const sv = el.closest("[data-save-task]");
  if (sv) { saveChanges(sv.dataset.saveTask); return; }
  const ta = el.closest("[data-todo-ans]");
  if (ta) {
    const tid = ta.dataset.todoAns.replace(/-A\d+$/, ""); const n = S.byId.get(tid); const a = n && (n.t.nextActions || []).find((x) => x.id === ta.dataset.todoAns);
    if (a) { const cur = effAction(a); setPending(tid, a, { answer: cur.answer === ta.dataset.val ? null : ta.dataset.val, status: cur.answer === ta.dataset.val ? cur.status : "done" }); rerenderTaskBody(); }
    return;
  }
  const uv = el.closest("[data-unverified]");
  if (uv) { // 経緯未確認: 確認用の文をコピーして担当ルームを開く(既存ルームの入力欄へ直接入れる公式の方法は無い)
    const ok = await copyText(uv.dataset.prompt);
    if (uv.dataset.room) { window.open(roomUrl(uv.dataset.room), "_blank", "noopener"); toast(ok ? "確認用の文をコピーしました。開いたルームの入力欄に貼って送信してください" : "コピーできませんでした"); }
    else textModal("確認用の文(担当ルームが特定できません)", uv.dataset.prompt, { note: "担当のルームが記録に無いため、マネージャールーム等に貼って送信してください。" });
    if (!ok && uv.dataset.room) textModal("確認用の文(手動でコピーしてください)", uv.dataset.prompt, { note: "自動でコピーできませんでした。" });
    return;
  }
  const ps = el.closest("[data-pass]");
  if (ps) { await passAction(ps.dataset.pass); return; }
  const rs = el.closest("[data-resume]");
  if (rs) { // 突発的アイディア(ユーザー了承01/02): 再開用の一文をコピーしてからルームを開く(リンクの既定動作で新しいタブ)
    copyText(resumeText(rs.dataset.resume)).then((ok) => toast(ok ? "再開用の一文をコピーしました。ルームに貼って送信してください" : "コピーできませんでした"));
    return;
  }
  // 判断事項への回答(PTD-191): 端末内の下書きだけを更新し、回答文はコピーしてClaudeに渡す
  const qo = el.closest("[data-opt],[data-hold],[data-other-toggle]");
  if (qo && qo.dataset.q) {
    const q = findQuestion(qo.dataset.q); if (!q) return;
    const a = { ...ansGet(q), sel: [...ansGet(q).sel] };
    if (qo.dataset.opt !== undefined) {
      const o = qo.dataset.opt;
      if (q.type === "multi") a.sel = a.sel.includes(o) ? a.sel.filter((x) => x !== o) : [...a.sel, o];
      else a.sel = a.sel[0] === o ? [] : [o];
      a.hold = false;
    } else if (qo.dataset.hold !== undefined) { a.hold = !a.hold; if (a.hold) a.sel = []; }
    else { a.otherOpen = !(a.otherOpen || a.other); }
    ansSet(q, a); rerenderTaskBody(); return;
  }
  const ca = el.closest("[data-copy-answer]");
  if (ca) {
    const text = answerText(ca.dataset.copyAnswer);
    if (await copyText(text)) toast("回答内容をコピーしました。Claudeのルームに貼って送信してください");
    else textModal("回答内容(手動でコピーしてください)", text, { note: "自動でコピーできませんでした。下の文章を長押し(PCは全選択)してコピーしてください。" });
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
  const tg = e.target;
  if (tg.dataset.free !== undefined && tg.dataset.q) { // 自由記述・その他(下書きだけ保存。再描画しない=入力中のフォーカスを保つ)
    const q = findQuestion(tg.dataset.q); if (q) { const a = ansGet(q); ansSet(q, { ...a, other: tg.value, hold: tg.value.trim() ? false : a.hold }); updateAnswerProgress(q.id.replace(/-Q\d+$/, "")); }
    return;
  }
  if (tg.dataset.todoText) { // 作業の回答(入力中は再描画しない)
    const tid = tg.dataset.todoText.replace(/-A\d+$/, ""); const n = S.byId.get(tid); const a = n && (n.t.nextActions || []).find((x) => x.id === tg.dataset.todoText);
    if (a) { setPending(tid, a, { answer: tg.value.trim() ? tg.value : null }); refreshSaveBar(tid); }
    return;
  }
  if (tg.dataset.memo) { S.ansMemo = { ...(S.ansMemo || {}), [tg.dataset.memo]: tg.value }; return; }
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
