// Mini-wrapper de IndexedDB (sin dependencias).
// Stores:
//  - kv:     caché de catálogos (clientes, stock, productos...) { key, value, savedAt }
//  - outbox: operaciones pendientes de enviar al servidor

const DB_NAME = "natus-offline"
const DB_VERSION = 1

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB no disponible"))
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv", { keyPath: "key" })
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
  })
  return dbPromise
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode)
        const req = fn(tx.objectStore(store))
        // En escrituras esperamos al commit de la transacción (durabilidad real)
        tx.oncomplete = () => resolve(req.result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
  )
}

// ---- Caché de catálogos ----

export async function cacheSet<T>(key: string, value: T): Promise<void> {
  try {
    await run("kv", "readwrite", (s) => s.put({ key, value, savedAt: Date.now() }))
  } catch (e) {
    console.warn("[offline] no se pudo guardar caché", key, e)
  }
}

export async function cacheGet<T>(key: string): Promise<{ value: T; savedAt: number } | null> {
  try {
    const row = await run<any>("kv", "readonly", (s) => s.get(key))
    return row ? { value: row.value as T, savedAt: row.savedAt as number } : null
  } catch {
    return null
  }
}

// ---- Outbox ----

export type OutboxStatus = "pending" | "error"
export type OutboxType = "sale" | "merchandise_load"

export interface OutboxItem {
  id: string // UUID: también es la llave de idempotencia en el servidor
  type: OutboxType
  payload: any
  status: OutboxStatus
  attempts: number
  lastError?: string
  createdAt: number
  label: string // texto corto para mostrar al usuario
}

export function outboxPut(item: OutboxItem): Promise<void> {
  return run("outbox", "readwrite", (s) => s.put(item)).then(() => undefined)
}

export function outboxDelete(id: string): Promise<void> {
  return run("outbox", "readwrite", (s) => s.delete(id)).then(() => undefined)
}

export async function outboxAll(): Promise<OutboxItem[]> {
  try {
    const rows = await run<OutboxItem[]>("outbox", "readonly", (s) => s.getAll())
    return rows.sort((a, b) => a.createdAt - b.createdAt)
  } catch {
    return []
  }
}
