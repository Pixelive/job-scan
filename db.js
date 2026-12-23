// Jobs and photos live only on this phone, in IndexedDB.
let dbp;
function open() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('job-scan', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('jobs', { keyPath: 'id' });
      r.result.createObjectStore('photos', { keyPath: 'id' }).createIndex('jobId', 'jobId');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = undefined; rej(r.error); };
  });
  return dbp;
}

async function run(stores, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction(stores, mode);
    const req = fn(tx);
    tx.oncomplete = () => res(req?.result);
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}

export const allJobs = async () =>
  (await run('jobs', 'readonly', t => t.objectStore('jobs').getAll())).sort((a, b) => b.createdAt - a.createdAt);
export const getJob = id => run('jobs', 'readonly', t => t.objectStore('jobs').get(id));
export const putJob = job => run('jobs', 'readwrite', t => t.objectStore('jobs').put(job));
export const jobPhotos = async jobId =>
  (await run('photos', 'readonly', t => t.objectStore('photos').index('jobId').getAll(jobId))).sort((a, b) => a.at - b.at);
export const putPhoto = p => run('photos', 'readwrite', t => t.objectStore('photos').put(p));
export const deletePhoto = id => run('photos', 'readwrite', t => t.objectStore('photos').delete(id));
export const deleteJob = id => run(['jobs', 'photos'], 'readwrite', t => {
  t.objectStore('jobs').delete(id);
  const c = t.objectStore('photos').index('jobId').openKeyCursor(IDBKeyRange.only(id));
  c.onsuccess = () => {
    if (!c.result) return;
    t.objectStore('photos').delete(c.result.primaryKey);
    c.result.continue();
  };
});
