"use client"

// Cola de envío offline-first.
// 1) Toda venta / carga se guarda PRIMERO en IndexedDB (sobrevive a cortes de red,
//    cierres de pestaña y reinicios).
// 2) Se intenta enviar de inmediato (con timeout). Si no hay red, queda pendiente.
// 3) Un sincronizador reintenta al volver la conexión, cada 30 s y al abrir la app.
// El servidor es idempotente (client_uuid), así que reintentar nunca duplica.

import { supabase } from "@/lib/supabase"
import { outboxAll, outboxDelete, outboxPut, cacheGet, cacheSet, type OutboxItem, type OutboxType } from "./db"

export type { OutboxItem } from "./db"

const SEND_TIMEOUT_MS = 12_000
const SYNC_INTERVAL_MS = 30_000

// ---------- Payloads ----------

export interface SaleDetailPayload {
  stockId: number
  soldQuantity: number
  buyPrice: number
  soldPrice: number
  totalBuyPrice: number
  totalSoldPrice: number
  discount: number
  discountType: number
  discountAmount: number
}

export interface SalePayload {
  customerId: number
  branchId: number
  totalAmount: number
  paidAmount: number
  sellDate: string
  discountAmount: number
  paymentMethod: number
  paymentStatus: number
  details: SaleDetailPayload[]
}

export interface SendResult {
  /** true = el servidor ya lo registró */
  synced: boolean
  /** id real (sells.id / merchandise_loads.id) cuando synced */
  serverId?: number
  /** faltantes de stock detectados al sincronizar (venta hecha sin red) */
  shortfalls?: { stock_id: number; requested: number; available: number }[]
  /** error de negocio: no se reintenta solo */
  error?: string
}

// ---------- Estado observable ----------

type Listener = () => void
const listeners = new Set<Listener>()
let snapshot: { items: OutboxItem[]; syncing: boolean } = { items: [], syncing: false }

function emit() {
  listeners.forEach((l) => l())
}

export function subscribeOutbox(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function getOutboxSnapshot() {
  return snapshot
}

export async function refreshOutbox() {
  snapshot = { ...snapshot, items: await outboxAll() }
  emit()
}

// ---------- Envío ----------

function isRetryable(status: number | undefined, networkError: boolean): boolean {
  if (networkError) return true
  if (status === undefined) return true
  return status === 401 || status === 408 || status === 425 || status === 429 || status >= 500
}

async function sendSale(item: OutboxItem, signal: AbortSignal): Promise<SendResult> {
  const p: SalePayload = item.payload
  const { data, error, status } = await supabase
    .rpc("create_sale_offline", {
      p_client_uuid: item.id,
      p_sell: {
        customer_id: p.customerId,
        branch_id: p.branchId,
        total_amount: p.totalAmount,
        paid_amount: p.paidAmount,
        sell_date: p.sellDate,
        discount_amount: p.discountAmount,
        payment_method: p.paymentMethod,
        payment_status: p.paymentStatus,
      },
      p_details: p.details.map((d) => ({
        stock_id: d.stockId,
        sold_quantity: d.soldQuantity,
        buy_price: d.buyPrice,
        sold_price: d.soldPrice,
        total_buy_price: d.totalBuyPrice,
        total_sold_price: d.totalSoldPrice,
        discount: d.discount,
        discount_type: d.discountType,
        discount_amount: d.discountAmount,
      })),
    })
    .abortSignal(signal)

  if (error) {
    // Con error de red postgrest-js devuelve status 0 y sin código de Postgres
    const net = status === 0 || (!(error as any).code && !status)
    if (isRetryable(status, net)) throw new RetryableError(error.message)
    return { synced: false, error: error.message }
  }
  return { synced: true, serverId: Number((data as any).sell_id), shortfalls: (data as any).shortfalls ?? [] }
}

async function sendLoad(item: OutboxItem, signal: AbortSignal): Promise<SendResult> {
  const res = await fetch("/api/merchandise-load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...item.payload, clientUuid: item.id }),
    signal,
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (isRetryable(res.status, false)) throw new RetryableError(body?.error || `HTTP ${res.status}`)
    return { synced: false, error: body?.error || `HTTP ${res.status}` }
  }
  return { synced: true, serverId: Number(body.loadId) }
}

class RetryableError extends Error {}

/** La venta ya está en el servidor: refleja el descuento en la copia local del catálogo
 *  para que abrir el POS sin red no vuelva a mostrar el stock anterior. */
async function patchCachedStocks(p: SalePayload) {
  const cached = await cacheGet<any[]>("pos:stocks")
  if (!cached) return
  const sold = new Map<number, number>()
  p.details.forEach((d) => sold.set(d.stockId, (sold.get(d.stockId) ?? 0) + d.soldQuantity))
  const next = cached.value.map((st) =>
    sold.has(st.id) ? { ...st, currentQuantity: Math.max(0, (st.currentQuantity ?? 0) - sold.get(st.id)!) } : st
  )
  await cacheSet("pos:stocks", next)
}

/** Intenta enviar un ítem de la cola. Nunca lanza: devuelve el resultado. */
async function attempt(item: OutboxItem, timeoutMs = SEND_TIMEOUT_MS): Promise<SendResult> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const result = item.type === "sale" ? await sendSale(item, ctrl.signal) : await sendLoad(item, ctrl.signal)
    if (result.synced) {
      await outboxDelete(item.id)
      if (item.type === "sale") await patchCachedStocks(item.payload as SalePayload)
    } else {
      // Error de negocio: se conserva para revisión manual, no se pierde
      await outboxPut({ ...item, status: "error", attempts: item.attempts + 1, lastError: result.error })
    }
    return result
  } catch (e: any) {
    // Red caída, timeout, sesión vencida, 5xx → sigue pendiente
    const msg = e?.name === "AbortError" ? "Sin respuesta (conexión lenta)" : e?.message || "Sin conexión"
    await outboxPut({ ...item, status: "pending", attempts: item.attempts + 1, lastError: msg }).catch(() => {})
    return { synced: false }
  } finally {
    clearTimeout(timer)
    await refreshOutbox()
  }
}

/**
 * Guarda la operación en el dispositivo y trata de enviarla ya.
 * Si no hay red devuelve { synced:false } y queda en cola.
 * Lanza solo si no se pudo guardar localmente (IndexedDB falló).
 */
export async function enqueueAndSend(
  type: OutboxType,
  payload: any,
  label: string,
  timeoutMs?: number
): Promise<{ id: string } & SendResult> {
  const id = crypto.randomUUID()
  const item: OutboxItem = { id, type, payload, status: "pending", attempts: 0, createdAt: Date.now(), label }
  await outboxPut(item)
  await refreshOutbox()
  const result = await attempt(item, timeoutMs)
  return { id, ...result }
}

// ---------- Sincronizador ----------

let flushing = false

export async function flushOutbox(): Promise<void> {
  if (flushing) return
  flushing = true
  snapshot = { ...snapshot, syncing: true }
  emit()
  try {
    const items = (await outboxAll()).filter((i) => i.status === "pending")
    for (const item of items) {
      const r = await attempt(item)
      // Si falla por red, no tiene sentido seguir con el resto
      if (!r.synced && !r.error) break
    }
  } finally {
    flushing = false
    snapshot = { ...snapshot, syncing: false }
    await refreshOutbox()
  }
}

export async function retryItem(id: string) {
  const item = (await outboxAll()).find((i) => i.id === id)
  if (!item) return
  await outboxPut({ ...item, status: "pending", lastError: undefined })
  await flushOutbox()
}

export async function discardItem(id: string) {
  await outboxDelete(id)
  await refreshOutbox()
}

let started = false
export function startOutboxSync() {
  if (started || typeof window === "undefined") return
  started = true
  refreshOutbox().then(flushOutbox)
  window.addEventListener("online", () => flushOutbox())
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") flushOutbox()
  })
  setInterval(() => flushOutbox(), SYNC_INTERVAL_MS)
}

// ---------- Utilidades para las pantallas ----------

/** Cantidades de stock ya vendidas offline y aún no sincronizadas, por stockId. */
export async function pendingSaleQuantities(): Promise<Map<number, number>> {
  const map = new Map<number, number>()
  const items = await outboxAll()
  for (const it of items) {
    if (it.type !== "sale" || it.status === "error") continue
    for (const d of (it.payload as SalePayload).details) {
      map.set(d.stockId, (map.get(d.stockId) ?? 0) + d.soldQuantity)
    }
  }
  return map
}

export { cacheGet }
