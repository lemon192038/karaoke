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
export const file = (id, slot) => wrap(db.transaction('files').objectStore('files').get(id + ':' + slot));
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
  for (const s of SLOTS) t.objectStore('files').delete(id + ':' + s);
  return end;
}
