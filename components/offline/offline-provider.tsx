"use client"

import { useEffect, useState, useSyncExternalStore } from "react"
import { CloudOff, RefreshCw, CheckCircle2, AlertTriangle, ChevronUp, ChevronDown } from "lucide-react"
import {
  startOutboxSync,
  subscribeOutbox,
  getOutboxSnapshot,
  flushOutbox,
  retryItem,
  discardItem,
} from "@/lib/offline/outbox"

const EMPTY = { items: [], syncing: false } as ReturnType<typeof getOutboxSnapshot>

/**
 * - Registra el service worker (la app abre sin internet)
 * - Arranca el sincronizador de la cola
 * - Muestra una barra con el estado: sin conexión / pendientes / errores
 */
export function OfflineProvider() {
  const snap = useSyncExternalStore(subscribeOutbox, getOutboxSnapshot, () => EMPTY)
  const [online, setOnline] = useState(true)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setOnline(navigator.onLine)
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener("online", on)
    window.addEventListener("offline", off)

    startOutboxSync()

    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("SW no registrado", e))
    }
    return () => {
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
    }
  }, [])

  const pending = snap.items.filter((i) => i.status === "pending")
  const errors = snap.items.filter((i) => i.status === "error")

  if (online && snap.items.length === 0) return null

  const tone = errors.length > 0 ? "bg-red-600" : !online ? "bg-amber-600" : "bg-blue-600"

  return (
    <div className="fixed bottom-3 left-3 right-3 z-[100] sm:left-auto sm:right-4 sm:w-96 text-white text-sm shadow-xl rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`${tone} w-full flex items-center gap-2 px-3 py-2 text-left`}
      >
        {errors.length > 0 ? (
          <AlertTriangle className="h-4 w-4 shrink-0" />
        ) : !online ? (
          <CloudOff className="h-4 w-4 shrink-0" />
        ) : snap.syncing ? (
          <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
        ) : (
          <CheckCircle2 className="h-4 w-4 shrink-0" />
        )}
        <span className="flex-1">
          {!online && "Sin conexión · tu trabajo se guarda en este equipo"}
          {online && errors.length === 0 && (snap.syncing ? "Sincronizando…" : `${pending.length} pendiente(s) de enviar`)}
          {online && errors.length > 0 && `${errors.length} operación(es) requieren revisión`}
          {!online && pending.length > 0 && ` (${pending.length} pendiente${pending.length > 1 ? "s" : ""})`}
        </span>
        {snap.items.length > 0 && (open ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />)}
      </button>

      {open && snap.items.length > 0 && (
        <div className="bg-white text-gray-800 max-h-72 overflow-y-auto divide-y">
          {snap.items.map((it) => (
            <div key={it.id} className="px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{it.label}</span>
                <span className="text-xs text-gray-500">{new Date(it.createdAt).toLocaleTimeString("es-CO")}</span>
              </div>
              <div className="text-xs mt-0.5">
                {it.status === "pending" ? (
                  <span className="text-amber-700">Pendiente{it.lastError ? ` · ${it.lastError}` : ""}</span>
                ) : (
                  <span className="text-red-700">Rechazada: {it.lastError}</span>
                )}
              </div>
              {it.status === "error" && (
                <div className="flex gap-2 mt-1">
                  <button className="text-xs underline text-blue-700" onClick={() => retryItem(it.id)}>
                    Reintentar
                  </button>
                  <button
                    className="text-xs underline text-red-700"
                    onClick={() => {
                      if (confirm("¿Descartar esta operación? Se perderá.")) discardItem(it.id)
                    }}
                  >
                    Descartar
                  </button>
                </div>
              )}
            </div>
          ))}
          {online && pending.length > 0 && (
            <button className="w-full text-xs py-2 text-blue-700 hover:bg-gray-50" onClick={() => flushOutbox()}>
              Enviar ahora
            </button>
          )}
        </div>
      )}
    </div>
  )
}
