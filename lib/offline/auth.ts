"use client"

import { supabase } from "@/lib/supabase"

/**
 * getUser() valida contra el servidor: sin internet devuelve error de red y
 * las pantallas interpretaban eso como "no hay sesión" y mandaban a /login.
 * Esta versión distingue "sesión inválida" de "sin conexión":
 *  - sesión realmente inválida  → { user: null, offline: false }
 *  - sin red pero hay sesión local → { user, offline: true }
 */
export async function getUserOfflineSafe(): Promise<{ user: any | null; offline: boolean }> {
  try {
    const { data, error } = await supabase.auth.getUser()
    if (data?.user) return { user: data.user, offline: false }
    if (!error) return { user: null, offline: false }
    const status = (error as any).status
    const networkFailure =
      error.name === "AuthRetryableFetchError" || status === 0 || status === undefined || status >= 500
    if (!networkFailure) return { user: null, offline: false }
  } catch {
    // red caída: caemos a la sesión local
  }
  const { data } = await supabase.auth.getSession()
  return { user: data.session?.user ?? null, offline: true }
}
