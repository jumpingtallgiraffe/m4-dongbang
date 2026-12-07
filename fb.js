// 메포 동방 예약 — Firebase(Firestore) 데이터 창구.
// 예전 Code.gs(구글 시트)와 같은 기능 이름·같은 답 모양을 돌려준다. 화면(index.html)은 window.FB 로 부른다.
// 저장 구조: days/{방}_{날짜} = {room, d, items:[{id,s,e,name,who}]} — 하루·방 한 문서라 겹침 검사가 한 번에(트랜잭션) 끝난다.
//           events/{id}, log/{자동}, meta/rev(바뀔 때마다 숫자 +1 → 다른 사람 화면이 알아서 새로고침)
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
// lite 판: 계속 열어 두는 연결(WebChannel) 없이 보통 요청·응답(fetch)만 쓴다.
// 12-08 아이폰 사파리에서 저장은 되는데 응답이 안 와 '불러오는 중'이 안 끝나던 문제 때문에 바꿈(원인 추정, 실제 폰 확인은 시윤 님).
import {
  getFirestore, doc, collection, getDoc, getDocs, query, where, orderBy, limit,
  runTransaction, serverTimestamp, increment
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore-lite.js';

const app = initializeApp({
  apiKey: 'AIzaSyCoBh0u-13d32gVpgqwhNVfHtNG_BR8uSw',
  authDomain: 'm4-dongbang.firebaseapp.com',
  projectId: 'm4-dongbang',
  storageBucket: 'm4-dongbang.firebasestorage.app',
  messagingSenderId: '270767141641',
  appId: '1:270767141641:web:fbf782a160f5a4619b19d8'
});
const db = getFirestore(app);

const ROOMS = ['장전', '양산'];
const KINDS = ['band', 'lesson', 'ext']; // 합주·레슨·외부 대여(없으면 이름으로 추측)
const EV_KINDS = ['공연', '합주', '행사', '회의', '모집', '기타'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const desc = b => b.d + ' ' + b.room + ' ' + hm(b.s) + '~' + hm(b.e) + ' ' + b.name + ' [' + b.who + ']';
const evDesc = e => e.d + (e.d2 && e.d2 !== e.d ? '~' + e.d2 : '') + ' ' + (e.time || '종일') + ' [' + e.kind + '] ' + e.title + (e.place ? ' @' + e.place : '');
const dayRef = (room, d) => doc(db, 'days', room + '_' + d);
const revRef = doc(db, 'meta', 'rev');
const t = v => String(v == null ? '' : v).trim();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const fail = msg => ({ ok: false, msg });
// 기록 한 줄 + 바뀜 신호. 트랜잭션 안에서 부르면 같이 묶인다.
function stamp(tx, who, what, before, after) {
  tx.set(doc(collection(db, 'log')), { at: serverTimestamp(), who: t(who).slice(0, 40), what, before: before || '', after: after || '' });
  tx.set(revRef, { n: increment(1) }, { merge: true });
}

function check(b) {
  if (!DAY.test(b.d)) return '날짜가 이상합니다';
  if (!ROOMS.includes(b.room)) return '방이 이상합니다';
  b.s = +b.s; b.e = +b.e;
  if (!(b.s >= 0 && b.e > b.s && b.e <= 24 * 60 && b.s % 30 === 0 && b.e % 30 === 0)) return '시간은 30분 단위로';
  b.name = t(b.name).slice(0, 60); b.who = t(b.who).slice(0, 40);
  if (!b.name) return '팀·용도를 적어 주세요';
  if (!b.who) return '예약자 이름을 적어 주세요';
  return '';
}
function clash(list, b, ignoreId) {
  const c = list.filter(r => r.id !== ignoreId && r.s < b.e && b.s < r.e);
  return c.length ? '겹침: ' + c.map(r => r.name + ' ' + hm(r.s) + '~' + hm(r.e)).join(', ') : '';
}
const itemsOf = snap => (snap.exists() ? snap.data().items || [] : []);
const pack = (room, d, items) => ({ room, d, items: items.map(({ id, s, e, name, who, kind }) => (KINDS.includes(kind) ? { id, s, e, name, who, kind } : { id, s, e, name, who })) });

async function bookings(from, to) {
  const q = to ? query(collection(db, 'days'), where('d', '>=', from), where('d', '<=', to)) : query(collection(db, 'days'), where('d', '>=', from));
  const out = [];
  (await getDocs(q)).forEach(s => { const x = s.data(); (x.items || []).forEach(i => out.push({ id: i.id, d: x.d, room: x.room, s: i.s, e: i.e, name: i.name, who: i.who, kind: i.kind || '' })); });
  return out;
}
async function evList(from, to) {
  const out = [];
  (await getDocs(collection(db, 'events'))).forEach(s => { const e = s.data(); if (e.d <= to && (e.d2 || e.d) >= from) out.push({ id: s.id, ...e, d2: e.d2 || e.d }); });
  return out;
}
// 예약 id 로 그 예약이 든 날 문서를 찾는다(고치기·지우기 때 화면이 날짜를 알려 주면 그걸 먼저 본다).
async function findDay(id, hint) {
  if (hint) { const s = await getDoc(dayRef(hint.room, hint.d)); if (itemsOf(s).some(i => i.id === id)) return { room: hint.room, d: hint.d }; }
  const all = await getDocs(collection(db, 'days'));
  let at = null; all.forEach(s => { if (!at && (s.data().items || []).some(i => i.id === id)) at = { room: s.data().room, d: s.data().d }; });
  return at;
}

const F = {
  async list(from, to) { return { ok: true, full: true, items: await bookings(from, to) }; },
  async week(from, to) {
    const [items, events] = await Promise.all([bookings(from, to), evList(from, to)]);
    return { ok: true, full: true, items, events };
  },
  async upcoming(today) { return { ok: true, items: await bookings(today) }; },
  async history() {
    const out = [];
    (await getDocs(query(collection(db, 'log'), orderBy('at', 'desc'), limit(50)))).forEach(s => {
      const x = s.data(), d = x.at && x.at.toDate ? x.at.toDate() : new Date();
      out.push([(d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm(d.getHours() * 60 + d.getMinutes()), x.who, x.what, x.before, x.after]);
    });
    return { ok: true, items: out };
  },
  async events(from, to) { return { ok: true, items: await evList(from, to) }; },

  async add(b) {
    const err = check(b); if (err) return fail(err);
    return runTransaction(db, async tx => {
      const ref = dayRef(b.room, b.d), list = itemsOf(await tx.get(ref));
      const c = clash(list, b); if (c) return fail(c);
      tx.set(ref, pack(b.room, b.d, list.concat([{ id: uid(), ...b }])));
      stamp(tx, b.who, '추가', '', desc(b));
      return { ok: true };
    });
  },
  async update(id, b) {
    const err = check(b); if (err) return fail(err);
    const at = await findDay(id, b.from);
    if (!at) return fail('이미 지워졌거나 없는 예약입니다');
    return runTransaction(db, async tx => {
      const oldRef = dayRef(at.room, at.d), same = at.room === b.room && at.d === b.d, newRef = dayRef(b.room, b.d);
      const oldList = itemsOf(await tx.get(oldRef)), newList = same ? oldList : itemsOf(await tx.get(newRef));
      const old = oldList.find(i => i.id === id);
      if (!old) return fail('이미 지워졌거나 없는 예약입니다');
      const c = clash(newList, b, id); if (c) return fail(c);
      const item = { id, s: b.s, e: b.e, name: b.name, who: b.who, kind: b.kind };
      if (same) tx.set(oldRef, pack(at.room, at.d, oldList.map(i => (i.id === id ? item : i))));
      else { tx.set(oldRef, pack(at.room, at.d, oldList.filter(i => i.id !== id))); tx.set(newRef, pack(b.room, b.d, newList.concat([item]))); }
      stamp(tx, b.editor || b.who, '고침', desc({ ...old, d: at.d, room: at.room }), desc(b));
      return { ok: true };
    });
  },
  async remove(id, editor, _pw, hint) {
    if (!t(editor)) return fail('지우는 사람 이름을 적어 주세요');
    const at = await findDay(id, hint);
    if (!at) return fail('이미 지워졌습니다');
    return runTransaction(db, async tx => {
      const ref = dayRef(at.room, at.d), list = itemsOf(await tx.get(ref)), old = list.find(i => i.id === id);
      if (!old) return fail('이미 지워졌습니다');
      tx.set(ref, pack(at.room, at.d, list.filter(i => i.id !== id)));
      stamp(tx, editor, '지움', desc({ ...old, d: at.d, room: at.room }), '');
      return { ok: true };
    });
  },

  async addEvent(e) { return saveEvent(null, e, '일정 추가'); },
  async updateEvent(id, e) { return saveEvent(id, e, '일정 고침'); },
  async removeEvent(id, editor) {
    if (!t(editor)) return fail('지우는 사람 이름을 적어 주세요');
    const ref = doc(db, 'events', id);
    return runTransaction(db, async tx => {
      const s = await tx.get(ref); if (!s.exists()) return fail('이미 지워졌습니다');
      tx.delete(ref); stamp(tx, editor, '일정 지움', evDesc(s.data()), '');
      return { ok: true };
    });
  }
};
async function saveEvent(id, e, what) {
  if (!DAY.test(e.d)) return fail('날짜가 이상합니다');
  e.d2 = e.d2 || e.d;
  if (!DAY.test(e.d2) || e.d2 < e.d) return fail('끝 날짜가 시작보다 빠릅니다');
  if (e.time && !/^\d{2}:\d{2}$/.test(e.time)) return fail('시각이 이상합니다');
  const v = { d: e.d, d2: e.d2, time: e.time || '', title: t(e.title).slice(0, 100), kind: EV_KINDS.includes(e.kind) ? e.kind : '기타', place: t(e.place).slice(0, 100), memo: t(e.memo).slice(0, 500), who: t(e.who).slice(0, 40) };
  if (!v.title) return fail('제목을 적어 주세요');
  if (!v.who) return fail('올리는 사람 이름을 적어 주세요');
  const ref = id ? doc(db, 'events', id) : doc(collection(db, 'events'));
  return runTransaction(db, async tx => {
    let before = '';
    if (id) { const s = await tx.get(ref); if (!s.exists()) return fail('이미 지워졌거나 없는 일정입니다'); before = evDesc(s.data()); }
    tx.set(ref, v); stamp(tx, v.who, what, before, evDesc(v));
    return { ok: true };
  });
}

// 다른 사람이 바꾸면 화면이 알아서 다시 불러온다: 화면이 보이는 동안 15초마다 '바뀜 숫자'만 확인.
let lastRev = null;
async function checkRev() {
  if (document.hidden) return;
  try {
    const s = await getDoc(revRef), n = s.exists() ? s.data().n : 0;
    if (lastRev !== null && n !== lastRev && typeof window.reload === 'function' && !document.querySelector('.dlg[style*="flex"]')) window.reload();
    lastRev = n;
  } catch (e) {}
}
checkRev(); setInterval(checkRev, 15000);
document.addEventListener('visibilitychange', checkRev);

window.FB = F;
window._fbResolve && window._fbResolve(F);
