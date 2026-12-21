// Autosave in IndexedDB: a project with user wavetables can be larger than localStorage allows.
// Projects saved by v1.0 (localStorage) are still found; localStorage is also the fallback where
// IndexedDB is not available.

import type { Project } from './project';

const DB = 'anode-studio', STORE = 'autosave', KEY = 'project';
const LEGACY_KEY = 'anode-studio-project-v1';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB'));
    r.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

let db: Promise<IDBDatabase> | null = null;
const database = () => (db ??= open().catch((e: unknown) => { db = null; throw e; }));

export async function saveProject(p: Project): Promise<boolean> {
  const json = JSON.stringify(p);
  try {
    const tx = (await database()).transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(json, KEY);
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB')); });
    return true;
  } catch {
    try { localStorage.setItem(LEGACY_KEY, json); return true; } catch { return false; }
  }
}

/** The autosaved project as parsed JSON, or null. */
export async function loadProject(): Promise<unknown> {
  try {
    const request = (await database()).transaction(STORE).objectStore(STORE).get(KEY);
    const json = await new Promise<unknown>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('IndexedDB')); });
    if (typeof json === 'string') return JSON.parse(json);
  } catch { /* fall through */ }
  try { const s = localStorage.getItem(LEGACY_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}
