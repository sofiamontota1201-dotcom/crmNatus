"use client"

import type React from "react"
import { useState, useEffect, useMemo, useRef } from "react"
import { ReceiptPrint, type ReceiptPrintHandle, type ReceiptData } from "@/components/print/receipt-print"
import { Navigation } from "@/components/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { supabase } from "@/lib/supabase"
import type { Sell, Customer, Stock, SellDetail } from "@/types/domain"
import { SellsRepository, DAY_SALE_STATUS } from "@/lib/repositories/sellsRepository"
import { CustomersRepository } from "@/lib/repositories/customersRepository"
import { StocksRepository } from "@/lib/repositories/stocksRepository"
import { CategoriesRepository } from "@/lib/repositories/categoriesRepository"
import { CartsRepository } from "@/lib/repositories/cartsRepository"
import { Plus, Trash2, Search, Package, UserPlus, CreditCard, Banknote, Minus, ShoppingCart, RefreshCcw, FileText, Receipt } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { useRouter } from "next/navigation"
import { motion, AnimatePresence } from "framer-motion"
import { cn } from "@/lib/utils"
import { todayLocalISO } from "@/lib/utils/date"
import { isNumericCodeName, normalizeSearch } from "@/lib/utils/product"
import { useDebounce } from "@/hooks/use-debounce"
import { cacheGet, cacheSet } from "@/lib/offline/db"
import { enqueueAndSend, pendingSaleQuantities, subscribeOutbox, getOutboxSnapshot, type OutboxItem, type SalePayload } from "@/lib/offline/outbox"
import { getUserOfflineSafe } from "@/lib/offline/auth"

// --- TYPES ---
interface SellItem {
  stockId: string
  productName: string
  productCode: string
  quantity: number
  price: number // Unit Price
  unit: string // U.M. (Unidad de Medida)
  discountPercent: number // % Descuento
  total: number // Valor Total con Descuento
  availableStock: number
}

type SaleLine = { id?: number; name: string; quantity: number; total: number }

// --- CONSTANTS ---
const PAYMENT_METHODS = [
  { id: "0", name: "Efectivo", icon: Banknote },
  { id: "1", name: "Tarjeta", icon: CreditCard },
  { id: "2", name: "Transferencia", icon: RefreshCcw },
]

export default function SellsPage() {
  const router = useRouter()
  const { toast } = useToast()

  // Data State
  const [session, setSession] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [processing, setProcessing] = useState(false)

  // Resources
  const [customers, setCustomers] = useState<Customer[]>([])
  const [stocks, setStocks] = useState<Stock[]>([])
  const [categories, setCategories] = useState<any[]>([])

  // Search & Filter State
  const [productSearchTerm, setProductSearchTerm] = useState("")
  const debouncedProductSearch = useDebounce(productSearchTerm, 300)
  const [selectedCategory, setSelectedCategory] = useState("all")

  // Mobile Tab State
  const [activeTab, setActiveTab] = useState<'products' | 'cart' | 'day'>('products')

  // Cart & Form State
  const [selectedItems, setSelectedItems] = useState<SellItem[]>([])
  const [cartLoaded, setCartLoaded] = useState(false)
  const [formData, setFormData] = useState(() => {
    return {
      customerId: "",
      sellDate: todayLocalISO(),
      paymentMethod: "0",
    }
  })
  const [documentType, setDocumentType] = useState<"express">("express")
  const [globalDiscount, setGlobalDiscount] = useState<string>("")
  const customerId = formData.customerId
  const setCustomerId = (id: string) => setFormData(prev => ({ ...prev, customerId: id }))
  const [isDetailsExpanded, setIsDetailsExpanded] = useState(true)

  // Modals
  const [isNewCustomerOpen, setIsNewCustomerOpen] = useState(false)
  const [newCustomerForm, setNewCustomerForm] = useState({
    customerName: "",
    cedula: "",
    email: "",
    phone: "",
    address: "",
  })

  // Repositories
  const sellsRepository = new SellsRepository(supabase)
  const customersRepository = new CustomersRepository(supabase)
  const stocksRepository = new StocksRepository(supabase)
  const categoriesRepository = new CategoriesRepository(supabase)
  const cartsRepository = new CartsRepository(supabase)

  // --- LOAD CART FROM SUPABASE (with localStorage fallback) ---
  useEffect(() => {
    const readLocal = (): SellItem[] => {
      try {
        const parsed = JSON.parse(localStorage.getItem("natus_cart") || "[]")
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    }

    const loadCart = async () => {
      // Hay cambios que no alcanzaron a subir: la copia de este equipo manda sobre la de la nube
      if (localStorage.getItem("natus_cart_dirty") || localStorage.getItem("natus_cart_clear_pending")) {
        localStorage.removeItem("natus_cart_clear_pending")
        setSelectedItems(readLocal())
        setFormData(prev => ({ ...prev, customerId: localStorage.getItem("natus_cart_customer") || "" }))
        setCartLoaded(true)
        return
      }
      try {
        // Con internet inestable no se espera indefinidamente: tras 4 s se usa la copia local
        const pendingCart = await Promise.race([
          cartsRepository.getOrCreate(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
        ])
        if (pendingCart) {
          // La nube manda aunque esté vacía: así no revive una venta ya enviada desde otra ventana o equipo
          setSelectedItems(Array.isArray(pendingCart.items) ? pendingCart.items : [])
          if (pendingCart.customerId) {
            setFormData(prev => ({ ...prev, customerId: pendingCart.customerId?.toString() || "" }))
          }
          if (pendingCart.globalDiscount) {
            setGlobalDiscount(pendingCart.globalDiscount)
          }
        } else {
          // Sin carrito en la nube o sin poder leerlo: se usa la copia local
          setSelectedItems(readLocal())
        }
      } catch (err) {
        console.error("Error loading cart from DB, falling back to localStorage:", err)
        setSelectedItems(readLocal())
      }
      setCartLoaded(true)
    }
    loadCart()
  }, [])

  // --- SAVE CART TO SUPABASE (debounced) ---
  useEffect(() => {
    if (!cartLoaded) return

    // Siempre guardar en localStorage como respaldo rápido
    const serialized = JSON.stringify(selectedItems)
    if (serialized !== (localStorage.getItem("natus_cart") ?? "[]")) {
      localStorage.setItem("natus_cart_dirty", "1")
    }
    localStorage.setItem("natus_cart", serialized)
    localStorage.setItem("natus_cart_customer", formData.customerId)

    // Guardar en Supabase con debounce (500ms después del último cambio)
    const timeoutId = setTimeout(async () => {
      try {
        await cartsRepository.save({
          userId: "",
          items: selectedItems,
          customerId: formData.customerId ? Number(formData.customerId) : null,
          sellDate: formData.sellDate,
          paymentMethod: Number(formData.paymentMethod),
          globalDiscount,
          documentType,
        })
        localStorage.removeItem("natus_cart_dirty")
      } catch (err) {
        console.error("Error saving cart to DB:", err)
      }
    }, 500)

    return () => clearTimeout(timeoutId)
  }, [selectedItems, formData, globalDiscount, cartLoaded])

  // --- INITIALIZATION ---
  const [offlineData, setOfflineData] = useState<number | null>(null) // fecha (ms) de la copia local en uso

  useEffect(() => {
    let mounted = true
    const init = async () => {
      // Sin internet NO se debe expulsar al usuario: se usa la sesión local
      const { user } = await getUserOfflineSafe()
      if (mounted) {
        setSession(user)
        if (!user) router.replace('/login')
      }
    }
    init()

    // Descuenta de la lista lo ya vendido sin conexión y aún no sincronizado
    const applyPending = async (list: Stock[]): Promise<Stock[]> => {
      const pending = await pendingSaleQuantities()
      if (pending.size === 0) return list
      return list
        .map((st) => (pending.has(st.id) ? { ...st, currentQuantity: Math.max(0, (st.currentQuantity ?? 0) - pending.get(st.id)!) } : st))
        .filter((st) => (st.currentQuantity ?? 0) > 0 || st.id < 0)
    }

    const loadData = async () => {
      const cached = await Promise.all([
        cacheGet<Customer[]>("pos:customers"),
        cacheGet<Stock[]>("pos:stocks"),
        cacheGet<any[]>("pos:categories"),
      ])
      const hasCache = !!(cached[0] && cached[1] && cached[2])

      const showCache = async () => {
        if (!hasCache || !mounted) return
        setCustomers(cached[0]!.value)
        setStocks(await applyPending(cached[1]!.value))
        setCategories(cached[2]!.value)
        setOfflineData(Math.min(cached[0]!.savedAt, cached[1]!.savedAt, cached[2]!.savedAt))
        setLoading(false)
      }

      // Con red lenta: si la copia local existe, se muestra tras 6 s sin esperar al servidor
      const slowTimer = hasCache ? setTimeout(showCache, 6000) : undefined
      try {
        // Fase 1: clientes + productos con stock + categorías → render inmediato
        const [c, s, cat] = await Promise.all([
          customersRepository.listActive(),
          stocksRepository.listForPOSActive(),
          categoriesRepository.listActive()
        ])
        clearTimeout(slowTimer)
        const sAdj = await applyPending(s)
        if (mounted) {
          setCustomers(c)
          setStocks(sAdj)
          setCategories(cat)
          setOfflineData(null)
          setLoading(false)
        }
        cacheSet("pos:customers", c)
        cacheSet("pos:categories", cat)
        cacheSet("pos:stocks", s)

        // Fase 2 (no bloqueante): productos sin ningún lote se agregan al final
        const noStock = await stocksRepository.listForPOSWithoutStock(s)
        if (mounted) setStocks(prev => [...prev, ...noStock])
        cacheSet("pos:stocks", [...s, ...noStock])
      } catch (err) {
        clearTimeout(slowTimer)
        console.error("Error loading data:", err)
        if (hasCache) {
          await showCache()
          toast({ title: "Sin conexión", description: "Trabajando con la copia guardada en este equipo. Las ventas se enviarán al volver internet." })
        } else {
          setLoading(false)
          toast({ title: "Sin conexión", description: "No hay datos guardados en este equipo. Conéctate una vez para descargar el catálogo.", variant: "destructive" })
        }
      }
    }
    loadData()

    return () => { mounted = false }
  }, [router])

  // --- CART ACTIONS ---
  const calculateItemTotal = (price: number, qty: number, discountPercent: number) => {
    const sub = price * qty
    const discount = sub * (discountPercent / 100)
    return sub - discount
  }

  // Unidades de un lote ya anotadas en cualquiera de las dos facturas
  const unitsInCarts = (stockId: string) =>
    selectedItems.reduce((acc, i) => (i.stockId === stockId ? acc + i.quantity : acc), 0)

  const addProductToCart = (stock: Stock, priceLevel: 1 | 2 | 3 = 1): boolean => {
    const activeDiscount = parseFloat(globalDiscount) || 0

    let selectedPrice = stock.sellingPrice
    if (priceLevel === 2) selectedPrice = stock.sellingPrice2 ?? 0
    if (priceLevel === 3) selectedPrice = stock.sellingPrice3 ?? 0

    const stockId = stock.id.toString()
    if (unitsInCarts(stockId) + 1 > stock.currentQuantity) {
      toast({ title: "Stock insuficiente", description: `Solo hay ${stock.currentQuantity} disponibles (contando las dos facturas)`, variant: "destructive" })
      return false
    }

    // Mismo producto al mismo precio: se suma a la línea existente
    const existing = selectedItems.findIndex(
      i => i.stockId === stockId && i.price === selectedPrice && i.discountPercent === activeDiscount,
    )
    if (existing >= 0) {
      setSelectedItems(selectedItems.map((i, idx) => idx === existing
        ? { ...i, quantity: i.quantity + 1, total: calculateItemTotal(i.price, i.quantity + 1, i.discountPercent) }
        : i))
      return true
    }

    const newItem: SellItem = {
      stockId,
      productName: stock.products?.productName || "Producto",
      productCode: stock.productCode || "REF",
      quantity: 1,
      price: selectedPrice,
      unit: "UNID",
      discountPercent: activeDiscount,
      total: calculateItemTotal(selectedPrice, 1, activeDiscount),
      availableStock: stock.currentQuantity,
    }
    setSelectedItems([...selectedItems, newItem])
    return true
  }

  const patchItem = (item: SellItem, patch: Partial<SellItem>) => {
    const next = { ...item, ...patch }
    next.total = calculateItemTotal(next.price, next.quantity, next.discountPercent)
    setSelectedItems(prev => prev.map(i => (i === item ? next : i)))
  }

  const removeItem = (item: SellItem) => setSelectedItems(prev => prev.filter(i => i !== item))

  const updateQuantity = (item: SellItem, delta: number) => {
    const newQty = item.quantity + delta

    if (newQty <= 0) {
      removeItem(item)
      return
    }

    const inStock = stocks.find(s => s.id.toString() === item.stockId)?.currentQuantity ?? item.availableStock
    const available = inStock - (unitsInCarts(item.stockId) - item.quantity)
    if (delta > 0 && newQty > available) {
      toast({ title: "Stock insuficiente", description: `Solo hay ${Math.max(0, available)} disponibles para esta línea`, variant: "destructive" })
      return
    }

    patchItem(item, { quantity: newQty })
  }

  const updatePrice = (item: SellItem, price: number) => patchItem(item, { price: Math.max(0, price) })

  const updateDiscount = (item: SellItem, discount: number) =>
    patchItem(item, { discountPercent: Math.max(0, Math.min(100, discount)) })

  // El borrado se guarda de inmediato (sin esperar el guardado diferido), para que la factura
  // ya enviada no reaparezca si se cambia de pantalla o se abre en otro equipo
  const clearCart = () => {
    setSelectedItems([])
    setCustomerId("")
    localStorage.setItem("natus_cart", "[]")
    localStorage.setItem("natus_cart_customer", "")
    localStorage.setItem("natus_cart_dirty", "1")
    cartsRepository
      .save({ userId: "", items: [], customerId: null, sellDate: todayLocalISO(), paymentMethod: 0, globalDiscount, documentType })
      .then(() => localStorage.removeItem("natus_cart_dirty"))
      .catch(err => console.error("Error clearing cart in DB:", err)) // queda marcado y se sube después
  }

  // --- CALCULATIONS ---
  const totalDiscount = selectedItems.reduce((acc, item) => acc + (item.price * item.quantity - item.total), 0)
  const total = selectedItems.reduce((acc, item) => acc + item.total, 0)

  // --- VENTAS DEL DÍA ---
  const [paymentMethod, setPaymentMethod] = useState("0")
  const [daySales, setDaySales] = useState<any[]>([])
  const [outboxItems, setOutboxItems] = useState<OutboxItem[]>([])
  const [removing, setRemoving] = useState(false)
  const [saleLines, setSaleLines] = useState<Record<string, SaleLine[]>>({})

  // Un cliente tiene una sola factura abierta: lo nuevo se suma a la que ya estaba
  const joinSameCustomer = async (list: any[]) => {
    // Con ventas sin confirmar no se une: un reintento podría volver a crear una ya unida
    if ((await pendingSaleQuantities()).size > 0) return false
    const groups: Record<string, any[]> = {}
    // Solo mismo cliente, método de pago y día, para no descuadrar la caja
    for (const sale of list) (groups[`${sale.customerId}|${sale.paymentMethod}|${sale.sellDate}`] ??= []).push(sale)
    const repeated = Object.values(groups).filter(group => group.length > 1)
    for (const group of repeated) {
      await sellsRepository.merge(group.map(sale => sale.id), group[0].customerId ?? null, group[0].paymentMethod, DAY_SALE_STATUS)
    }
    return repeated.length > 0
  }

  // Las cargas van una detrás de otra para que dos uniones no se crucen
  const loadingRef = useRef<Promise<void>>(Promise.resolve())
  const loadDaySales = () => (loadingRef.current = loadingRef.current.then(fetchDaySales))

  const fetchDaySales = async () => {
    const today = todayLocalISO()
    try {
      // Todo lo que no se ha mandado al historial, aunque sea de un día anterior
      let list: any[] = await sellsRepository.list({ status: DAY_SALE_STATUS })
      try {
        if (await joinSameCustomer(list)) list = await sellsRepository.list({ status: DAY_SALE_STATUS })
      } catch (err) {
        console.error("Error joining day sales:", err)
      }
      setDaySales(list)
      cacheSet("pos:daysales", { date: today, list })

      const rows = await sellsRepository.listDetails(list.map(sale => sale.id))
      const lines: Record<string, SaleLine[]> = {}
      for (const sale of list) lines[String(sale.id)] = []
      for (const d of rows) {
        lines[String(d.sell_id)]?.push({
          id: d.id,
          name: d.stock?.product?.product_name || "Producto",
          quantity: d.sold_quantity,
          total: d.total_sold_price,
        })
      }
      setSaleLines(lines)
      cacheSet("pos:daylines", { date: today, lines })
    } catch (err) {
      console.error("Error loading day sales:", err)
      const cached = await cacheGet<{ date: string; list: any[] }>("pos:daysales")
      if (cached?.value.date === today) setDaySales(cached.value.list)
      const cachedLines = await cacheGet<{ date: string; lines: Record<string, SaleLine[]> }>("pos:daylines")
      if (cachedLines?.value.date === today) setSaleLines(cachedLines.value.lines)
    }
  }

  useEffect(() => {
    const sync = () => setOutboxItems(getOutboxSnapshot().items)
    sync()
    return subscribeOutbox(sync)
  }, [])

  // Ventas hechas sin internet que todavía no llegan al servidor
  const queuedSales = outboxItems.filter(
    i => i.type === "sale" && i.status === "pending" && (i.payload as SalePayload).sellDate === todayLocalISO(),
  )

  // Se vuelve a consultar al entrar y cada vez que cambia la cola (una venta sale o se sincroniza)
  useEffect(() => {
    loadDaySales()
  }, [queuedSales.length])

  // Quita unidades de una venta ya enviada: devuelve inventario y recalcula el total
  const removeFromSale = async (saleId: number, lineId: number, units: "one" | "all") => {
    if (removing) return
    setRemoving(true)
    try {
      // Se relee la venta: pudo cambiar o cerrarse desde otro equipo
      const sale = await sellsRepository.getWithDetails(saleId)
      if (sale.paymentStatus !== DAY_SALE_STATUS) {
        toast({ title: "No se puede modificar", description: "Esta venta ya fue cerrada o anulada", variant: "destructive" })
        return
      }
      const detail: any = sale.details.find(d => d.id === lineId)
      if (!detail) return
      const removed = units === "all" ? detail.soldQuantity : 1
      const left = detail.soldQuantity - removed
      const name = detail.stock?.product?.productName || "Producto"
      if (!confirm(`¿Retirar ${removed} x ${name} de la venta #${saleId}?`)) return

      const share = (value: number) => Math.round(((value || 0) / detail.soldQuantity) * left)
      if (left === 0) {
        await sellsRepository.removeDetail(lineId)
      } else {
        await sellsRepository.updateDetail(lineId, {
          soldQuantity: left,
          totalBuyPrice: share(detail.totalBuyPrice),
          totalSoldPrice: share(detail.totalSoldPrice),
          discountAmount: share(detail.discountAmount),
        })
      }

      // Confirmar que la línea sí cambió antes de devolver inventario
      const after = await sellsRepository.getWithDetails(saleId)
      const current: any = after.details.find(d => d.id === lineId)
      if ((current?.soldQuantity ?? 0) !== left) throw new Error("La venta no se pudo modificar")

      const stock = await stocksRepository.getById(detail.stockId)
      if (stock) {
        const currentQuantity = (stock.currentQuantity || 0) + removed
        await stocksRepository.update(detail.stockId, { currentQuantity } as any)
        setStocks(prev => prev.some(s => s.id === detail.stockId)
          ? prev.map(s => (s.id === detail.stockId ? { ...s, currentQuantity } : s))
          : prev)
      }

      const totalAmount = after.details.reduce((acc: number, d: any) => acc + (d.totalSoldPrice || 0), 0)
      const discountAmount = after.details.reduce((acc: number, d: any) => acc + (d.discountAmount || 0), 0)
      // Sin productos la venta queda anulada
      await sellsRepository.update(saleId, {
        totalAmount,
        paidAmount: totalAmount,
        discountAmount,
        ...(after.details.length === 0 ? { paymentStatus: 3 } : {}),
      } as any)
      toast({ title: "Producto retirado", description: `${removed} x ${name}` })
    } catch (err) {
      console.error("Error removing product:", err)
      toast({ title: "Error", description: "No se pudo retirar el producto. Revisa la venta en el historial.", variant: "destructive" })
    } finally {
      await loadDaySales()
      setRemoving(false)
    }
  }

  const dayEntries = [
    ...queuedSales.map(i => {
      const p = i.payload as SalePayload
      return {
        key: i.id,
        saleId: undefined as number | undefined,
        title: `OFF-${i.id.slice(0, 6).toUpperCase()}`,
        customer: customers.find(c => c.id === p.customerId)?.customerName || "Consumidor Final",
        time: i.createdAt,
        total: p.totalAmount,
        payment: p.paymentMethod,
        queued: true,
        editable: false,
        lines: p.details.map(d => ({
          name: stocks.find(st => st.id === d.stockId)?.products?.productName || "Producto",
          quantity: d.soldQuantity,
          total: d.totalSoldPrice,
        })) as SaleLine[],
      }
    }),
    ...daySales.filter(sale => sale.paymentStatus === DAY_SALE_STATUS).map(sale => ({
      key: String(sale.id),
      saleId: sale.id as number | undefined,
      title: `#${sale.id}`,
      customer: sale.customers?.customerName || "Consumidor Final",
      time: sale.createdAt,
      total: sale.totalAmount,
      payment: sale.paymentMethod,
      queued: false,
      editable: true,
      lines: saleLines[String(sale.id)],
    })),
  ]
  const dayTotal = dayEntries.reduce((acc, e) => acc + (e.total || 0), 0)
  const dayGroups = Object.entries(
    dayEntries.reduce<Record<string, typeof dayEntries>>((groups, e) => {
      (groups[e.customer] ??= []).push(e)
      return groups
    }, {}),
  )

  const readyIds = dayEntries.flatMap(e => (e.editable && e.saleId !== undefined ? [e.saleId] : []))

  // Todo lo de la columna se une en UNA sola factura y deja de verse aquí
  const [sending, setSending] = useState(false)
  const sendToHistory = async () => {
    // Una venta a medio enviar podría volver a crearse después de unirla
    if (queuedSales.length > 0) {
      toast({ title: "Hay ventas sin enviar", description: "Espera a que se envíen antes de mandar al historial.", variant: "destructive" })
      return
    }
    const sales = daySales.filter(sale => readyIds.includes(sale.id))
    const sameCustomer = sales.every(sale => sale.customerId === sales[0].customerId)
    const finalConsumer = customers.find(c => c.customerName?.trim().toLowerCase() === "consumidor final")
    const customerId = sameCustomer ? sales[0].customerId ?? null : finalConsumer?.id ?? null
    const customerName = sameCustomer ? sales[0].customers?.customerName || "Consumidor Final" : "Consumidor Final"
    // Con métodos de pago distintos queda el que más suma
    const byMethod: Record<number, number> = {}
    for (const sale of sales) byMethod[sale.paymentMethod] = (byMethod[sale.paymentMethod] || 0) + sale.totalAmount
    const methods = Object.keys(byMethod).map(Number).sort((x, y) => byMethod[y] - byMethod[x])
    const amount = sales.reduce((acc, sale) => acc + sale.totalAmount, 0)

    let question = `¿Mandar ${sales.length} ventas en UNA sola factura por $${amount.toLocaleString()} a nombre de ${customerName}?`
    if (methods.length > 1) question += `\nHay varios métodos de pago: quedará como ${PAYMENT_METHODS[methods[0]]?.name}.`
    if (sales.length > 1) question += "\nEsto no se puede deshacer."
    if (!confirm(question)) return

    setSending(true)
    try {
      await loadingRef.current
      const invoiceId = await sellsRepository.merge(readyIds, customerId, methods[0])
      toast({ title: "✓ Enviado a facturación histórica", description: `Factura #${invoiceId}`, variant: "success" as any, duration: 3000 })
      router.push("/sales-history")
    } catch (err: any) {
      console.error("Error sending to history:", err)
      toast({ title: "No se pudo enviar", description: err?.message || "Revisa la conexión e intenta de nuevo.", variant: "destructive" })
    } finally {
      await loadDaySales()
      setSending(false)
    }
  }

  // --- TIQUETE ---
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const receiptRef = useRef<ReceiptPrintHandle>(null)

  // Guarda la venta en el equipo (IndexedDB) y trata de enviarla. Sin red queda en cola.
  // La venta nunca se pierde por falta de internet.
  const persistSale = async () => {
    const details = selectedItems.map(item => {
      const stock = stocks.find((s) => s.id.toString() === item.stockId)!
      return {
        stockId: Number(item.stockId),
        soldQuantity: item.quantity,
        buyPrice: stock.buyingPrice,
        soldPrice: item.price,
        totalBuyPrice: stock.buyingPrice * item.quantity,
        totalSoldPrice: item.total,
        discount: item.discountPercent,
        discountType: 2,
        discountAmount: item.price * item.quantity - item.total,
      }
    })
    const payload: SalePayload = {
      customerId: Number.parseInt(customerId),
      branchId: 1,
      totalAmount: total,
      paidAmount: total,
      sellDate: todayLocalISO(),
      discountAmount: totalDiscount,
      paymentMethod: Number.parseInt(paymentMethod),
      paymentStatus: DAY_SALE_STATUS, // No entra al historial hasta mandarla
      details,
    }
    const customerName = customers.find(c => c.id.toString() === customerId)?.customerName || "Consumidor Final"
    const res = await enqueueAndSend("sale", payload, `Venta ${total.toLocaleString("es-CO")} · ${customerName}`)
    if (res.error) throw new Error(res.error)

    // Un mismo lote puede estar en varias líneas (distinto precio): se descuenta el total
    const stockUpdates = [...new Set(selectedItems.map(i => i.stockId))].map(stockId => {
      const stock = stocks.find((s) => s.id.toString() === stockId)!
      const sold = selectedItems.reduce((acc, i) => (i.stockId === stockId ? acc + i.quantity : acc), 0)
      return { id: stock.id, currentQuantity: stock.currentQuantity - sold }
    })
    return {
      synced: res.synced,
      sellLabel: res.synced ? `#${res.serverId}` : `OFF-${res.id.slice(0, 6).toUpperCase()}`,
      stockUpdates,
      shortfalls: res.shortfalls ?? [],
    }
  }

  // --- ENVIAR A VENTAS DEL DÍA ---
  const handleCargarFactura = async () => {
    setProcessing(true)
    try {
      // Validar stock de todos los productos ANTES de crear la venta
      for (const item of selectedItems) {
        const stock = stocks.find((s) => s.id.toString() === item.stockId)
        if (!stock) {
          toast({ title: "Producto no disponible", description: `"${item.productName}" ya no tiene stock. Elimínalo del carrito.`, variant: "destructive" })
          setProcessing(false)
          return
        }
        if ((stock.currentQuantity ?? 0) < item.quantity) {
          toast({ title: "Stock insuficiente", description: `"${item.productName}" solo tiene ${stock.currentQuantity} unidades.`, variant: "destructive" })
          setProcessing(false)
          return
        }
      }

      const { sellLabel, synced, stockUpdates, shortfalls } = await persistSale()
      if (shortfalls.length > 0) {
        toast({ title: "Revisar inventario", description: "Al sincronizar, el stock de algún producto no alcanzaba (se vendió desde otro equipo). Verifica el inventario.", variant: "destructive" })
      }

      toast(synced
        ? { title: "Enviada a ventas del día", description: `Venta ${sellLabel}. Pendiente de facturación.` }
        : { title: "Venta guardada sin conexión", description: `Venta ${sellLabel} guardada en este equipo. Se enviará sola cuando vuelva internet.` })
      clearCart()
      setPaymentMethod("0")
      loadDaySales()
      // Actualizar stock en memoria (evita recargar todo el inventario del POS)
      setStocks(prev => prev
        .map(s => {
          const update = stockUpdates.find(u => u.id === s.id)
          return update ? { ...s, currentQuantity: update.currentQuantity } : s
        })
        .filter(s => (s.currentQuantity ?? 0) > 0 && s.status === 1))
    } catch (error) {
      console.error(error)
      toast({ title: "Error", description: "No se pudo cargar la venta", variant: "destructive" })
    } finally {
      setProcessing(false)
    }
  }

  const handleCargarClick = () => {
    if (selectedItems.length === 0) { toast({ title: "Carrito vacío", description: "Agrega productos", variant: "destructive" }); return }
    if (!customerId) { toast({ title: "Cliente requerido", description: "Selecciona un cliente", variant: "destructive" }); return }
    handleCargarFactura()
  }

  // Solo imprime lo que hay en pantalla: no registra la venta ni toca inventario
  const handlePrint = () => {
    const customer = customers.find(c => c.id.toString() === customerId) as any
    setReceipt({
      receiptNumber: "",
      customerName: customer?.customerName || "Consumidor Final",
      customerDocument: customer?.cedula || "222222222222",
      date: new Date().toISOString(),
      items: selectedItems.map((item, i) => ({
        id: `${item.stockId}-${i}`,
        code: item.productCode,
        name: item.productName,
        quantity: item.quantity,
        unitPrice: item.price,
        total: item.total,
      })),
      total,
      paymentMethod: PAYMENT_METHODS[Number(paymentMethod)]?.name || "Efectivo",
      discount: totalDiscount > 0 ? totalDiscount : undefined,
      cashier: session?.user_metadata?.full_name || session?.user_metadata?.name,
    })
    receiptRef.current?.print()
  }

  // --- NEW CUSTOMER ---
  const handleCreateCustomer = async () => {
    if (!newCustomerForm.customerName) return
    try {
      const newC = await customersRepository.create({
        ...newCustomerForm,
        status: 1
      } as any)
      setCustomers(prev => [...prev, newC])
      setCustomerId(newC.id.toString())
      setIsNewCustomerOpen(false)
      setNewCustomerForm({ customerName: "", cedula: "", email: "", phone: "", address: "" })
      toast({ title: "Cliente Creado", description: `${newC.customerName} agregado.` })
    } catch (e) {
      toast({ title: "Error", description: "No se pudo crear el cliente", variant: "destructive" })
    }
  }

  // --- FILTERED STOCKS ---
  const filteredStocks = useMemo(() => stocks.filter(stock => {
    const term = normalizeSearch(debouncedProductSearch)
    const matchSearch = !term ||
      normalizeSearch(stock.products?.productName).includes(term) ||
      normalizeSearch(stock.productCode).includes(term)
    const matchCat = selectedCategory === "all" || stock.categoryId?.toString() === selectedCategory
    return matchSearch && matchCat && !isNumericCodeName(stock.products?.productName)
  }), [stocks, debouncedProductSearch, selectedCategory])

  const [visibleCount, setVisibleCount] = useState(100)
  useEffect(() => {
    setVisibleCount(100)
  }, [debouncedProductSearch, selectedCategory])

  const visibleStocks = useMemo(
    () => filteredStocks.slice(0, visibleCount),
    [filteredStocks, visibleCount],
  )

  return (
    <div className="flex h-screen bg-background overflow-hidden font-sans">
      <Navigation />

      <main className="flex-1 flex flex-col md:flex-row h-full transition-all duration-300 relative">

        {offlineData !== null && (
          <div className="absolute top-0 inset-x-0 z-30 bg-amber-500 text-white text-xs text-center py-1 px-2">
            Sin conexión · catálogo guardado el {new Date(offlineData).toLocaleString("es-CO")}. Las ventas se guardan y se envían solas al volver internet.
          </div>
        )}

        {/* MOBILE TABS (Visible only on mobile) */}
        <div className="md:hidden flex h-14 border-b border-gray-200 bg-gray-50 z-20 shrink-0">
          <button
            onClick={() => setActiveTab('products')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 text-sm font-bold transition-colors",
              activeTab === 'products' ? "text-primary border-b-2 border-primary bg-gray-100" : "text-gray-500"
            )}
          >
            <Package className="w-4 h-4" /> Productos
          </button>
          <button
            onClick={() => setActiveTab('cart')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 text-sm font-bold transition-colors",
              activeTab === 'cart' ? "text-primary border-b-2 border-primary bg-gray-100" : "text-gray-500"
            )}
          >
            <ShoppingCart className="w-4 h-4" />
            Facturación
            {selectedItems.length > 0 && (
              <span className="bg-primary text-white text-[10px] px-1.5 py-0.5 rounded-full">{selectedItems.length}</span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('day')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 text-sm font-bold transition-colors",
              activeTab === 'day' ? "text-primary border-b-2 border-primary bg-gray-100" : "text-gray-500"
            )}
          >
            <Receipt className="w-4 h-4" /> Del día
          </button>
        </div>

        {/* LEFT PANEL: PRODUCT CATALOG */}
        <div className={cn(
          "md:w-[32%] flex flex-col p-4 md:p-3 gap-4 min-h-0 overflow-hidden border-r border-gray-200",
          "pt-4 md:pt-6",
          activeTab === 'products' ? "flex" : "hidden md:flex"
        )}>
          {/* Header Area */}
          <div className="flex flex-col gap-4">
            <div>
              <h1 className="text-2xl font-black tracking-tight text-gray-800">Catálogo</h1>
              <p className="text-gray-500 text-xs">Busca y selecciona productos</p>
            </div>

            <div className="flex flex-col gap-2">
              {/* Search Bar */}
              <div className="relative w-full">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 h-4 w-4" />
                <Input
                  placeholder="Buscar..."
                  className="pl-9 h-10 bg-gray-50 border-gray-200 focus-visible:ring-primary/50 text-gray-800 rounded-lg text-sm"
                  value={productSearchTerm}
                  onChange={(e) => setProductSearchTerm(e.target.value)}
                />
              </div>

              {/* Categories */}
              <Select value={selectedCategory} onValueChange={setSelectedCategory}>
                <SelectTrigger className="w-full h-10 bg-gray-50 border-gray-200 text-gray-800 rounded-lg text-sm">
                  <SelectValue placeholder="Categoría" />
                </SelectTrigger>
                <SelectContent className="bg-white border-gray-200 text-gray-800">
                  <SelectItem value="all">Todas</SelectItem>
                  {categories.map(cat => (
                    <SelectItem key={cat.id} value={cat.id.toString()}>{cat.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Product Grid */}
          <div className="flex-1 overflow-y-auto scrollbar-thin pb-4">
            <div className="grid grid-cols-2 md:grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-2">
              {visibleStocks.map((stock) => {
                const isOutOfStock = (stock.currentQuantity ?? 0) <= 0
                return (
                <motion.div
                  key={stock.id}
                  whileHover={isOutOfStock ? {} : { scale: 1.02 }}
                  whileTap={isOutOfStock ? {} : { scale: 0.98 }}
                  onClick={() => {
                    if (isOutOfStock) return
                    if (!addProductToCart(stock)) return
                    const { dismiss } = toast({
                      title: "✓ Producto agregado",
                      description: stock.products?.productName,
                      variant: "success" as any,
                    })
                    setTimeout(dismiss, 3000)
                  }}
                  className={cn(
                    "rounded-xl p-3 flex flex-col justify-between h-auto transition-all relative overflow-hidden group",
                    isOutOfStock
                      ? "bg-red-50 border border-red-200 cursor-not-allowed opacity-70"
                      : "cursor-pointer bg-gray-50 hover:bg-gray-100 border border-gray-200 hover:border-primary/50"
                  )}
                >
                  <div className="mb-2">
                    <div className="flex justify-between items-start">
                      <Badge variant="outline" className={cn(
                        "border-gray-200 text-[10px]",
                        isOutOfStock ? "bg-red-100 text-red-500 border-red-200" : "bg-gray-100 text-gray-500"
                      )}>
                        {stock.productCode}
                      </Badge>
                      {isOutOfStock ? (
                        <span className="text-[10px] font-bold text-red-500 bg-red-100 px-1.5 py-0.5 rounded">Sin Stock</span>
                      ) : (
                        <span className="text-[10px] text-gray-500">Stock: {stock.currentQuantity}</span>
                      )}
                    </div>

                    <h3 className={cn(
                      "font-bold text-sm mt-1 leading-tight",
                      isOutOfStock ? "text-red-400" : "text-gray-800"
                    )}>{stock.products?.productName}</h3>
                  </div>

                  <div className="mt-auto">
                    <div className="flex items-center gap-1 mb-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!isOutOfStock) addProductToCart(stock, 1);
                        }}
                        disabled={isOutOfStock}
                        className={cn(
                          "flex-1 text-[13px] font-bold py-1.5 px-1.5 rounded border transition-colors",
                          isOutOfStock
                            ? "bg-gray-100 text-gray-300 border-gray-200 cursor-not-allowed"
                            : "bg-green-50 text-green-700 border-green-200 hover:bg-green-100"
                        )}
                      >
                        P1: ${stock.sellingPrice.toLocaleString()}
                      </button>
                      {(stock.sellingPrice2 ?? 0) > 0 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isOutOfStock) addProductToCart(stock, 2);
                          }}
                          disabled={isOutOfStock}
                          className={cn(
                            "flex-1 text-[9px] font-bold py-1 px-1.5 rounded border transition-colors",
                            isOutOfStock
                              ? "bg-gray-100 text-gray-300 border-gray-200 cursor-not-allowed"
                              : "bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100"
                          )}
                        >
                          P2: ${stock.sellingPrice2!.toLocaleString()}
                        </button>
                      )}
                      {(stock.sellingPrice3 ?? 0) > 0 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isOutOfStock) addProductToCart(stock, 3);
                          }}
                          disabled={isOutOfStock}
                          className={cn(
                            "flex-1 text-[9px] font-bold py-1 px-1.5 rounded border transition-colors",
                            isOutOfStock
                              ? "bg-gray-100 text-gray-300 border-gray-200 cursor-not-allowed"
                              : "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100"
                          )}
                        >
                          P3: ${stock.sellingPrice3!.toLocaleString()}
                        </button>
                      )}
                    </div>
                    <div className={cn(
                      "h-6 w-6 rounded-full flex items-center justify-center transition-colors",
                      isOutOfStock
                        ? "bg-red-100 text-red-300"
                        : "bg-primary/20 text-primary group-hover:bg-primary group-hover:text-white"
                    )}>
                      <Plus className="w-3 h-3" />
                    </div>
                  </div>
                </motion.div>
                )
              })}
              {filteredStocks.length > visibleStocks.length && (
                <div className="col-span-full flex justify-center py-2">
                  <Button
                    variant="outline"
                    onClick={() => setVisibleCount(c => c + 100)}
                    className="text-sm"
                  >
                    Ver más ({filteredStocks.length - visibleStocks.length} restantes)
                  </Button>
                </div>
              )}
              {filteredStocks.length === 0 && (
                <div className="col-span-full flex flex-col items-center justify-center h-40 text-gray-500 text-sm">
                  <Package className="w-8 h-8 mb-2 opacity-20" />
                  <p>Sin resultados</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* CENTRO: FACTURACIÓN */}
        <section className={cn(
          "flex-1 min-w-0 flex-col min-h-0 md:h-full bg-white border-r border-gray-200",
          activeTab === 'cart' ? "flex" : "hidden md:flex"
        )}>
          <div className="p-2 border-b border-gray-200 space-y-2">
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-green-600" />
                <span className="text-sm font-bold text-gray-800">Facturación</span>
              </div>
              <Button variant="ghost" size="sm" onClick={clearCart} className="text-red-500 hover:text-red-600 hover:bg-red-50 h-7 px-2 text-xs">
                <Trash2 className="w-3 h-3 mr-1" /> Limpiar
              </Button>
            </div>
            <div className="flex gap-1">
              <Select value={customerId} onValueChange={setCustomerId}>
                <SelectTrigger className="w-full min-w-0 bg-gray-50 border-gray-200 text-gray-800 h-9 text-xs">
                  <SelectValue placeholder="Seleccionar Cliente..." />
                </SelectTrigger>
                <SelectContent className="bg-white border-gray-200 text-gray-800">
                  {customers.map(c => (
                    <SelectItem key={c.id} value={c.id.toString()}>{c.customerName}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="icon" variant="outline" onClick={() => setIsNewCustomerOpen(true)} className="bg-gray-50 border-gray-200 hover:bg-primary h-9 w-9 text-gray-800 shrink-0">
                <UserPlus className="w-4 h-4" />
              </Button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto scrollbar-thin p-2 space-y-1.5">
            {selectedItems.length === 0 && (
              <div className="flex flex-col items-center justify-center h-40 text-gray-500 opacity-50">
                <ShoppingCart className="w-8 h-8 mb-2" />
                <p className="text-xs">Sin productos</p>
              </div>
            )}
            {selectedItems.map((item, index) => (
              <div key={`${item.stockId}-${index}`} className="rounded-lg border border-gray-200 bg-gray-50 p-2 space-y-1.5">
                <div className="flex items-start justify-between gap-1">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-gray-800 leading-tight break-words">{item.productName}</p>
                    <p className="text-[10px] text-gray-500">{item.productCode}</p>
                  </div>
                  <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 text-red-400 hover:text-red-500 hover:bg-red-50" onClick={() => removeItem(item)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex items-center">
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => updateQuantity(item, -1)}><Minus className="w-3 h-3" /></Button>
                    <Input
                      type="number"
                      aria-label="Cantidad"
                      className="w-11 h-6 bg-white border-gray-200 text-center text-[11px] p-0"
                      value={item.quantity}
                      onChange={(e) => updateQuantity(item, (parseInt(e.target.value) || 0) - item.quantity)}
                    />
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => updateQuantity(item, 1)}><Plus className="w-3 h-3" /></Button>
                  </div>
                  <Input
                    type="number"
                    aria-label="Precio unitario"
                    title="Precio unitario"
                    min={0}
                    className="w-20 h-6 bg-white border-gray-200 text-right text-[11px] px-1"
                    value={item.price}
                    onChange={(e) => updatePrice(item, parseFloat(e.target.value) || 0)}
                  />
                  <div className="flex items-center gap-0.5">
                    <Input
                      type="number"
                      aria-label="Descuento en porcentaje"
                      min={0}
                      max={100}
                      placeholder="0"
                      className="w-10 h-6 bg-white border-gray-200 text-center text-[11px] p-0"
                      value={item.discountPercent === 0 ? "" : item.discountPercent}
                      onChange={(e) => updateDiscount(item, parseFloat(e.target.value) || 0)}
                    />
                    <span className="text-[10px] text-gray-500">%</span>
                  </div>
                  <span className="ml-auto text-xs font-bold text-green-600">${item.total.toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="p-2 border-t border-gray-200 space-y-1.5">
            {totalDiscount > 0 && (
              <div className="flex justify-between text-xs text-gray-500">
                <span>Descuento</span>
                <span>- ${totalDiscount.toLocaleString()}</span>
              </div>
            )}
            <div className="flex justify-between items-baseline font-bold text-gray-800">
              <span className="text-sm">Total</span>
              <span className="text-xl text-green-600">${total.toLocaleString()}</span>
            </div>
            <Select value={paymentMethod} onValueChange={setPaymentMethod}>
              <SelectTrigger aria-label="Método de pago" className="w-full bg-gray-50 border-gray-200 text-gray-800 h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-white border-gray-200 text-gray-800">
                {PAYMENT_METHODS.map(m => (
                  <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              className="w-full font-bold h-9 rounded-lg border-2 border-primary/30 text-primary hover:bg-primary hover:text-white"
              onClick={handlePrint}
              disabled={processing || selectedItems.length === 0}
            >
              <FileText className="w-4 h-4 mr-2" />
              Imprimir factura
            </Button>
            <Button
              className="w-full font-bold h-11 rounded-lg bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700"
              onClick={handleCargarClick}
              disabled={processing || selectedItems.length === 0 || !customerId}
            >
              {processing ? (
                <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  <Receipt className="w-4 h-4 mr-2" />
                  Enviar a ventas del día
                </>
              )}
            </Button>
          </div>
        </section>

        {/* DERECHA: HISTORIAL DE VENTAS DEL DÍA */}
        <section className={cn(
          "flex-1 min-w-0 flex-col min-h-0 md:h-full bg-gray-50",
          activeTab === 'day' ? "flex" : "hidden md:flex"
        )}>
          <div className="p-3 border-b border-gray-200 bg-white flex items-center justify-between gap-2">
            <span className="text-sm font-bold text-gray-800">Ventas del día</span>
            <span className="text-xs text-gray-500">{dayEntries.length} ventas</span>
          </div>

          <div className="flex-1 overflow-y-auto scrollbar-thin p-2 space-y-1.5">
            {dayEntries.length === 0 && (
              <p className="text-xs text-gray-500 text-center py-10">Todavía no hay ventas hoy</p>
            )}
            {dayGroups.map(([customerName, entries]) => (
              <div key={customerName} className="rounded-lg border border-gray-200 bg-white overflow-hidden">
                <div className="flex items-center justify-between gap-2 bg-gray-100 px-2 py-1.5">
                  <span className="text-xs font-bold text-gray-800 truncate">{customerName}</span>
                  <span className="text-sm font-bold text-green-600 shrink-0">
                    ${entries.reduce((acc, e) => acc + (e.total || 0), 0).toLocaleString()}
                  </span>
                </div>
                {entries.map(entry => (
                  <div key={entry.key} className="border-t border-gray-200 px-2 py-1.5">
                    <p className="text-[10px] text-gray-500 mb-1">
                      {entry.title} · {new Date(entry.time).toDateString() !== new Date().toDateString() && `${new Date(entry.time).toLocaleDateString("es-CO")} `}{new Date(entry.time).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })} · {PAYMENT_METHODS[entry.payment]?.name ?? "Otro"}
                      {entry.queued && <span className="text-amber-600 font-bold"> · sin enviar</span>}
                    </p>
                    {!entry.lines && <p className="text-[11px] text-gray-500">Cargando...</p>}
                    {entry.lines?.map((line, i) => (
                      <div key={line.id ?? i} className="flex items-center justify-between gap-2 py-0.5 text-[11px] text-gray-700">
                        <span className="min-w-0 flex-1 break-words">{line.quantity} x {line.name}</span>
                        <span className="shrink-0">${(line.total || 0).toLocaleString()}</span>
                        {entry.editable && line.id !== undefined && (
                          <div className="flex shrink-0">
                            {line.quantity > 1 && (
                              <Button variant="ghost" size="icon" aria-label={`Retirar una unidad de ${line.name}`} title="Retirar una unidad" disabled={removing} className="h-6 w-6" onClick={() => removeFromSale(entry.saleId!, line.id!, "one")}>
                                <Minus className="w-3 h-3" />
                              </Button>
                            )}
                            <Button variant="ghost" size="icon" aria-label={`Retirar ${line.name}`} title="Retirar producto" disabled={removing} className="h-6 w-6 text-red-400 hover:text-red-500 hover:bg-red-50" onClick={() => removeFromSale(entry.saleId!, line.id!, "all")}>
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </div>

          <div className="p-3 border-t border-gray-200 bg-white flex justify-between items-baseline font-bold text-gray-800">
            <span className="text-sm">Total del día</span>
            <span className="text-xl text-green-600">${dayTotal.toLocaleString()}</span>
          </div>
          <div className="px-3 pb-3 bg-white">
            <Button
              className="w-full font-bold h-11 rounded-lg"
              onClick={sendToHistory}
              disabled={readyIds.length === 0 || sending || removing}
            >
              Mandar a facturación histórica
            </Button>
          </div>
        </section>

        {/* Modales: fuera de las columnas para no cambiar la factura activa */}
        <Dialog open={isNewCustomerOpen} onOpenChange={setIsNewCustomerOpen}>
          <DialogContent className="bg-white border-gray-200 text-gray-800">
            <DialogHeader>
              <DialogTitle>Nuevo Cliente</DialogTitle>
              <DialogDescription>Ingresa los datos básicos para facturación.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 pt-4">
              <div className="space-y-2">
                <Label>Nombre Completo</Label>
                <Input
                  value={newCustomerForm.customerName}
                  onChange={(e) => setNewCustomerForm({ ...newCustomerForm, customerName: e.target.value })}
                  className="bg-gray-50 border-gray-200"
                />
              </div>
              <div className="space-y-2">
                <Label>Teléfono / Celular</Label>
                <Input
                  value={newCustomerForm.phone}
                  onChange={(e) => setNewCustomerForm({ ...newCustomerForm, phone: e.target.value })}
                  className="bg-gray-50 border-gray-200"
                />
              </div>
              <Button onClick={handleCreateCustomer} className="w-full bg-primary hover:bg-primary/90">Guardar Cliente</Button>
            </div>
          </DialogContent>
        </Dialog>

      </main>
      <ReceiptPrint ref={receiptRef} data={receipt} />
    </div>
  )
}
