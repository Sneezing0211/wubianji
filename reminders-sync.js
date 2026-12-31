// 無邊際同步：iPhone 提醒事項 ⇄ 無邊際白板 ⇄ Claude
// 用法：貼進 Scriptable，檔名取「無邊際同步」。第一次在 Scriptable 裡按執行，會請你貼上同步碼（存在 iPhone 鑰匙圈）。

const SKIP_LISTS = [];   // 不想同步的清單，例如 ["私人", "健康"]。寫在這裡的清單完全不會離開手機。

const API = "https://script.google.com/macros/s/AKfycbzQ3B8yBqbgeTloAJ6m5pZL4nQwN7ZaXmNp6vPM6kePNo9Fu4XGJ3XnZk6opLsMtRPRWw/exec";
const KEYNAME = "wbj.remkey", DAY = 864e5, TPE = 8 * 36e5;
const fm = FileManager.local(), STATE = fm.joinPath(fm.documentsDirectory(), "wbj-sync.json");
const p2 = n => String(n).padStart(2, "0");

// 日期一律用文字交換：有時間的用台北時間，只有日期的就是那一天
const toText = r => { if (!r.dueDate) return ""; const d = r.dueDate;
  if (!r.dueDateIncludesTime) return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
  return new Date(d.getTime() + TPE).toISOString().slice(0, 16).replace("T", " "); };
const toDate = s => { const m = /^(\d+)-(\d+)-(\d+)(?: (\d+):(\d+))?$/.exec(s); if (!m) return null;
  return m[4] == null ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - TPE); };

function readState() { try { const s = fm.fileExists(STATE) ? JSON.parse(fm.readString(STATE)) : null; if (s && s.applied && typeof s.applied === "object") return s; } catch (e) {} return { applied: {} }; }
function writeState(s) { const k = Object.keys(s.applied); k.slice(0, Math.max(0, k.length - 300)).forEach(x => delete s.applied[x]); fm.writeString(STATE, JSON.stringify(s)); }

async function getKey() {
  if (Keychain.contains(KEYNAME)) return Keychain.get(KEYNAME);
  if (!config.runsInApp) throw new Error("請先打開 Scriptable，執行一次「無邊際同步」貼上同步碼");
  const a = new Alert(); a.title = "貼上同步碼"; a.message = "在無邊際右上角「提醒事項 → 設定」可以複製"; a.addSecureTextField("同步碼"); a.addAction("儲存"); a.addCancelAction("取消");
  if (await a.presentAlert() !== 0) throw new Error("已取消");
  const v = a.textFieldValue(0).trim(); if (!/^[0-9a-f]{64}$/.test(v)) throw new Error("同步碼格式不對，請重新複製");
  Keychain.set(KEYNAME, v); return v;
}
async function post(key, body) {
  const q = new Request(API); q.method = "POST"; q.timeoutInterval = 25; q.headers = { "Content-Type": "text/plain;charset=utf-8" };
  q.body = JSON.stringify({ k: key, fn: "remSync", args: [body] });
  const j = await q.loadJSON();
  if (j.error === "auth") { Keychain.remove(KEYNAME); throw new Error("同步碼不對，請在 Scriptable 裡重新執行並貼上"); }
  if (j.error) throw new Error(j.error); return j.ok;
}
async function collect() {
  const cals = (await Calendar.forReminders()).filter(c => !SKIP_LISTS.includes(c.title));
  if (!cals.length) throw new Error("讀不到提醒事項清單，請到 設定 → 隱私權與安全性 → 提醒事項 打開 Scriptable");
  const now = Date.now(), open = await Reminder.allIncomplete(cals), done = await Reminder.completedBetween(new Date(now - 14 * DAY), new Date(now + DAY), cals);
  const map = new Map(); for (const r of [...done, ...open]) map.set(r.identifier, r);
  return { cals, map, lists: cals.map(c => ({ title: c.title })),
    items: [...map.values()].map(r => ({ rid: r.identifier, title: r.title || "", notes: r.notes || "", list: r.calendar.title, due: toText(r), done: r.isCompleted })) };
}
function setDue(r, s) { if (!s) { r.dueDate = null; return; } r.dueDateIncludesTime = s.length > 10; r.dueDate = toDate(s); }
async function apply(c, snap) {
  const listOf = t => { const l = snap.cals.find(x => x.title === t); if (!l) throw new Error("手機上沒有「" + t + "」清單"); return l; };
  if (c.op === "create") {
    const same = snap.items.find(i => !i.done && i.title === c.title && i.due === c.due && (!c.list || i.list === c.list)); // 已經有一模一樣的就直接接上，不重複建
    if (same) return same.rid;
    const r = new Reminder(); r.title = c.title; if (c.notes) r.notes = c.notes;
    r.calendar = c.list ? listOf(c.list) : await Calendar.defaultForReminders();
    if (SKIP_LISTS.includes(r.calendar.title)) throw new Error("預設清單設成不同步，請指定清單");
    if (c.due) setDue(r, c.due); r.save(); return r.identifier;
  }
  if (c.op === "update") {
    const r = snap.map.get(c.rid); if (!r) throw new Error("手機上找不到這個提醒"); const s = c.set;
    if ("title" in s) r.title = s.title; if ("notes" in s) r.notes = s.notes; if ("due" in s) setDue(r, s.due); if ("list" in s) r.calendar = listOf(s.list); if ("done" in s) r.isCompleted = s.done;
    r.save(); return c.rid;
  }
  throw new Error("不認得的指令");
}
async function schedule(alerts) { // 只動自己排的通知（代號 wbj- 開頭）
  const old = (await Notification.allPending()).map(n => n.identifier).filter(i => i.startsWith("wbj-")); if (old.length) await Notification.removePending(old);
  const now = Date.now(), list = alerts.map(a => ({ ...a, at: toDate(a.due).getTime() - a.min * 6e4 })).filter(a => a.at > now + 5000).sort((a, b) => a.at - b.at).slice(0, 50);
  for (const a of list) { const n = new Notification(); n.identifier = "wbj-" + a.key; n.title = a.title; n.body = a.due.slice(5).replace("-", "/") + "・" + a.list; n.sound = "default"; n.setTriggerDate(new Date(a.at)); await n.schedule(); }
  return list.length;
}
async function main() {
  const key = await getKey(), st = readState(); let acks = [], n = 0, res, snap;
  for (let round = 0; round < 4; round++) {
    snap = await collect(); res = await post(key, { lists: snap.lists, items: snap.items, acks });
    if (!res.cmds.length) break; acks = [];
    for (const c of res.cmds) {
      let k = st.applied[c.id];                       // 做過但上次沒回報成功的，不再做第二次
      if (!k) { try { k = { ok: true, rid: await apply(c, snap) }; n++; } catch (e) { k = { ok: false, err: String(e.message || e) }; } if (k.ok) { st.applied[c.id] = k; writeState(st); } }
      acks.push({ id: c.id, ...k });
    }
  }
  const m = await schedule(res.alerts);
  return "已同步 " + snap.items.filter(i => !i.done).length + " 筆提醒，套用 " + n + " 項變更，排好 " + m + " 個通知";
}
let msg; try { msg = await main(); } catch (e) { msg = "同步失敗：" + (e.message || e); }
if (config.runsInApp) { const a = new Alert(); a.title = "無邊際同步"; a.message = msg; a.addAction("好"); await a.presentAlert(); }
Script.setShortcutOutput(msg);
Script.complete();
