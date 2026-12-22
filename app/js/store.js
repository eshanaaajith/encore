// Local persistence: song files + app state live in IndexedDB on this computer.
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
let dbp;
function open() {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('encore', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('songs', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const store = async (name, mode) => (await open()).transaction(name, mode).objectStore(name);

export const db = {
  allSongs: async () => req((await store('songs', 'readonly')).getAll()),
  putSong: async s => req((await store('songs', 'readwrite')).put(s)),
  delSong: async id => req((await store('songs', 'readwrite')).delete(id)),
  get: async k => req((await store('kv', 'readonly')).get(k)),
  set: async (k, v) => req((await store('kv', 'readwrite')).put(v, k)),
};
