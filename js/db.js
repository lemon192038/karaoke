// 曲情報と音源・動画を、この端末のIndexedDBにだけ保存する
let db;
const wrap = r => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
const done = t => new Promise((ok, ng) => { t.oncomplete = ok; t.onabort = t.onerror = () => ng(t.error); });
export const SLOTS = ['orig', 'kara', 'video'];

export async function open() {
  const r = indexedDB.open('karaoke', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('songs', { keyPath: 'id' });
    r.result.createObjectStore('files');
  };
  db = await wrap(r);
}
export const list = () => wrap(db.transaction('songs').objectStore('songs').getAll());
export const get = id => wrap(db.transaction('songs').objectStore('songs').get(id));
export const file = (id, slot) => wrap(db.transaction('files').objectStore('files').get(id + ':' + slot));
export function putGuide(id, v) { const t = db.transaction('files', 'readwrite'), end = done(t); t.objectStore('files').put(v, id + ':guide'); return end; }
// files: {slot: File=保存 / null=削除}。曲情報とファイルを1つの処理で保存する
export function save(song, files = {}) {
  const t = db.transaction(['songs', 'files'], 'readwrite'), f = t.objectStore('files'), end = done(t);
  t.objectStore('songs').put(song);
  for (const [slot, v] of Object.entries(files)) v ? f.put(v, song.id + ':' + slot) : f.delete(song.id + ':' + slot);
  return end;
}
export function remove(id) {
  const t = db.transaction(['songs', 'files'], 'readwrite'), end = done(t);
  t.objectStore('songs').delete(id);
  for (const s of [...SLOTS, 'guide']) t.objectStore('files').delete(id + ':' + s);
  return end;
}
// 最新の内容を読んでから書き換える(画面操作と同期が同時に動いても上書きしない)
export async function patch(id, change, files = {}) {
  const t = db.transaction(['songs', 'files'], 'readwrite'), end = done(t), o = t.objectStore('songs');
  let s;
  o.get(id).onsuccess = e => {
    s = e.target.result;
    if (!s) return;
    change(s); o.put(s);
    for (const [slot, v] of Object.entries(files)) v ? t.objectStore('files').put(v, id + ':' + slot) : t.objectStore('files').delete(id + ':' + slot);
  };
  await end;
  return s;
}
