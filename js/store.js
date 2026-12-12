// 이 브라우저(IndexedDB)에 분석기 파일과 학생별 지원 계획을 기억해 두기. 서버로 보내지 않는다.
const DB = 'jeongsi-finder';
const FILES = 'files';
const PLANS = 'plans';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      if (!db.objectStoreNames.contains(PLANS)) db.createObjectStore(PLANS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(store, mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const saveFile = (key, rec) => run(FILES, 'readwrite', (s) => s.put(rec, key));
export const loadFile = (key) => run(FILES, 'readonly', (s) => s.get(key)).catch(() => null);
export const removeFile = (key) => run(FILES, 'readwrite', (s) => s.delete(key));

// 학생별 지원 계획: 열쇠는 '반-번호-이름' (점수 직접 넣기는 'manual')
export const savePlan = (rec) => run(PLANS, 'readwrite', (s) => s.put(rec, rec.key));
export const removePlan = (key) => run(PLANS, 'readwrite', (s) => s.delete(key));
export const allPlans = () => run(PLANS, 'readonly', (s) => s.getAll()).catch(() => []);
export const clearPlans = () => run(PLANS, 'readwrite', (s) => s.clear());
