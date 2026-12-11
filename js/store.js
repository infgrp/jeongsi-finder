// 이 브라우저(IndexedDB)에 분석기 파일을 기억해 두기. 서버로 보내지 않는다.
const DB = 'jeongsi-finder';
const STORE = 'files';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const saveFile = (key, rec) => run('readwrite', (s) => s.put(rec, key));
export const loadFile = (key) => run('readonly', (s) => s.get(key)).catch(() => null);
export const removeFile = (key) => run('readwrite', (s) => s.delete(key));
