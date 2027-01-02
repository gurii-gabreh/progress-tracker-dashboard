/**
 * タスクWBS 更新用GAS(PTD-192、2027-01-03)
 *
 * 画面(https://gurii-gabreh.github.io/progress-tracker-dashboard/wbs/)の「💾 更新」から届いた
 * チェック・回答を、GitHubの data/user-actions.json に追記する。tasks.json への反映は
 * GitHub Actions(apply-user-actions.yml)が行う。あわせて、非公開リポジトリのルーム一覧
 * (ClaudeのルームURL)を、合言葉が合うときだけ画面へ返す。
 *
 * 鍵・合言葉はこのファイルにもリポジトリにも書かない(ISS-159の反省)。
 * スクリプトプロパティ(プロジェクトの設定 → スクリプト プロパティ)に、ユーザー本人が入れる:
 *   WBS_PASS      … 画面で入力する合言葉(各端末で初回だけ入力)
 *   GITHUB_TOKEN  … Fine-grained token。progress-tracker-dashboard の Contents: Read and write、
 *                   claude-rooms-private の Contents: Read-only
 *
 * デプロイ: デプロイ → 新しいデプロイ → 種類「ウェブアプリ」、実行ユーザー「自分」、
 *           アクセスできるユーザー「全員」。コードを直したら「デプロイを管理」で新しいバージョンにする。
 * 動作確認: ブラウザでウェブアプリのURLを開くと {"ok":true,"app":"wbs-update",...} が出る(鍵の値は出さない)。
 */
var VERSION = '2027-01-03.1';
var OWNER = 'gurii-gabreh';
var REPO = 'progress-tracker-dashboard';
var ACTIONS_PATH = 'data/user-actions.json';
var ROOMS_REPO = 'claude-rooms-private';
var ROOMS_PATH = 'rooms.json';
var MAX_CHANGES = 50;
var TID = /^[A-Z]+-\d{3,}$/;
var AID = /^[A-Z]+-\d{3,}-A\d+$/;

function doGet() {
  var props = PropertiesService.getScriptProperties();
  return json_({
    ok: true, app: 'wbs-update', version: VERSION,
    passSet: !!props.getProperty('WBS_PASS'), tokenSet: !!props.getProperty('GITHUB_TOKEN')
  });
}

function doPost(e) {
  try {
    // 文字化け対策: 本文はUTF-8として読む(AI Labで起きた不具合の教訓、AIL-010)
    var body = JSON.parse(Utilities.newBlob(e.postData.getBytes()).getDataAsString('UTF-8'));
    var denied = checkPass_(body.pass);
    if (denied) return json_({ ok: false, error: denied });
    if (body.action === 'ping') return json_({ ok: true, version: VERSION });
    if (body.action === 'save') return json_(save_(body.changes, body.device));
    if (body.action === 'rooms') return json_(rooms_());
    return json_({ ok: false, error: '知らない操作です: ' + body.action });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// 合言葉の確認。10分間に5回まちがえたら、しばらく受け付けない
function checkPass_(pass) {
  var real = PropertiesService.getScriptProperties().getProperty('WBS_PASS');
  if (!real) return 'GAS側に合言葉(WBS_PASS)が設定されていません';
  var cache = CacheService.getScriptCache();
  var bad = Number(cache.get('bad') || 0);
  if (bad >= 5) return '合言葉を何度もまちがえたため、10分ほど受け付けません';
  if (typeof pass !== 'string' || !safeEqual_(pass, real)) {
    cache.put('bad', String(bad + 1), 600);
    return '合言葉が違います';
  }
  return null;
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function save_(changes, device) {
  if (!Array.isArray(changes) || !changes.length) return { ok: false, error: '送る変更がありません' };
  if (changes.length > MAX_CHANGES) return { ok: false, error: '一度に送れるのは' + MAX_CHANGES + '件までです' };
  var at = Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm");
  var stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMddHHmmss');
  var events = [];
  for (var i = 0; i < changes.length; i++) {
    var c = changes[i] || {};
    if (!TID.test(c.taskId || '') || !AID.test(c.actionId || '') || c.actionId.indexOf(c.taskId + '-') !== 0) {
      return { ok: false, error: '作業項目のIDが不正です: ' + c.actionId };
    }
    if (c.status !== 'done' && c.status !== 'pending') return { ok: false, error: '状態はdoneかpendingです' };
    var ans = c.answer == null ? null : String(c.answer).slice(0, 2000);
    events.push({
      id: 'UA-' + stamp + '-' + Math.random().toString(36).slice(2, 7) + '-' + i,
      at: at, taskId: c.taskId, actionId: c.actionId, status: c.status, answer: ans,
      device: String(device || '').slice(0, 40), applied: false
    });
  }
  // 版(sha)を付けて書く。他の保存と重なったら読み直して最大4回やり直す(CL-072・ISS-084の教訓)
  for (var attempt = 0; attempt < 4; attempt++) {
    var cur = readJson_(REPO, ACTIONS_PATH);
    cur.data.events = (cur.data.events || []).concat(events);
    var res = putJson_(REPO, ACTIONS_PATH, cur.data, cur.sha,
      '画面からのチェック・回答を記録(' + events.length + '件: ' + events.map(function (x) { return x.actionId; }).join(', ') + ')');
    if (res.ok) return { ok: true, saved: events.length, at: at, commit: res.commit, events: events };
    if (res.status !== 409 && res.status !== 422) return { ok: false, error: 'GitHubへの保存に失敗しました(HTTP ' + res.status + ')' + hint_(res.status) };
    Utilities.sleep(800 * (attempt + 1));
  }
  return { ok: false, error: '他の保存と重なったため保存できませんでした。もう一度押してください' };
}

function rooms_() {
  try {
    return { ok: true, rooms: readJson_(ROOMS_REPO, ROOMS_PATH).data.rooms || [] };
  } catch (err) {
    return { ok: false, error: 'ルーム一覧を読めませんでした: ' + String(err && err.message || err) };
  }
}

function hint_(status) {
  if (status === 401) return '。GitHubの鍵が期限切れか無効です(スクリプトプロパティGITHUB_TOKENを作り直してください)';
  if (status === 403 || status === 404) return '。GitHubの鍵に、このリポジトリへの書き込み権限がありません';
  return '';
}

function gh_(method, repo, path, payload) {
  var token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('GAS側にGitHubの鍵(GITHUB_TOKEN)が設定されていません');
  var opt = {
    method: method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  };
  if (payload) opt.payload = JSON.stringify(payload);
  return UrlFetchApp.fetch('https://api.github.com/repos/' + OWNER + '/' + repo + '/contents/' + path, opt);
}

function readJson_(repo, path) {
  var r = gh_('get', repo, path + '?ref=main');
  if (r.getResponseCode() !== 200) throw new Error(path + 'の読み込みに失敗(HTTP ' + r.getResponseCode() + ')' + hint_(r.getResponseCode()));
  var j = JSON.parse(r.getContentText('UTF-8'));
  var text = Utilities.newBlob(Utilities.base64Decode(j.content)).getDataAsString('UTF-8');
  return { data: JSON.parse(text), sha: j.sha };
}

function putJson_(repo, path, data, sha, message) {
  var r = gh_('put', repo, path, {
    message: message, sha: sha, branch: 'main',
    content: Utilities.base64Encode(JSON.stringify(data, null, 2) + '\n', Utilities.Charset.UTF_8)
  });
  var code = r.getResponseCode();
  if (code === 200 || code === 201) return { ok: true, commit: JSON.parse(r.getContentText('UTF-8')).commit.sha.slice(0, 7) };
  return { ok: false, status: code };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
