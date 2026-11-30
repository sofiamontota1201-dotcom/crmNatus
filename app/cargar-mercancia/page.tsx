"use client"

import { useState, useEffect, useMemo, useRef } from "react"
import { Navigation } from "@/components/navigation"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandInput, CommandList, CommandEmpty, CommandItem } from "@/components/ui/command"
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { supabase } from "@/lib/supabase"
import { createProductAction } from "@/app/actions/products"
import { isNumericCodeName, normalizeSearch } from "@/lib/utils/product"
import { toCamelCaseKeys } from "@/lib/utils/case"
import { parseLocalDate, todayLocalISO } from "@/lib/utils/date"
import { useDebounce } from "@/hooks/use-debounce"
import { cacheGet, cacheSet } from "@/lib/offline/db"
import { enqueueAndSend } from "@/lib/offline/outbox"
import type { Product, Vendor, MerchandiseLoad } from "@/types/domain"
import { Truck, Search, Plus, Trash2, CheckCircle, Package, DollarSign, ShoppingCart, Loader2, Clock, Eye, Filter, Check, ChevronsUpDown, X } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"

interface CartItem {
    product: Product & { currentStock?: number }
    quantity: number
    unitCost: number
    sellingPrice: number
    sellingPrice2: number
    sellingPrice3: number
}

export default function CargarMercanciaPage() {
    const { toast } = useToast()
    const loadingRef = useRef(false)
    const [loading, setLoading] = useState(true)
    const [submitting, setSubmitting] = useState(false)
    const [products, setProducts] = useState<Product[]>([])
    const [vendors, setVendors] = useState<Vendor[]>([])
    const [categories, setCategories] = useState<any[]>([])
    const [history, setHistory] = useState<MerchandiseLoad[]>([])
    const [vendorStocks, setVendorStocks] = useState<Record<number, number>>({})
    const [productPrices, setProductPrices] = useState<Record<number, number>>({})
    const [sellingPrices, setSellingPrices] = useState<Record<number, { p1: number; p2: number; p3: number }>>({})

    // Header form
    const [vendorId, setVendorId] = useState<string>("")
    const [referenceCode, setReferenceCode] = useState("")
    const [notes, setNotes] = useState("")
    const [loadDate, setLoadDate] = useState(() => todayLocalISO())

    // Product search & filter
    const [searchTerm, setSearchTerm] = useState("")
    const debouncedSearchTerm = useDebounce(searchTerm, 300)
    const [categoryFilter, setCategoryFilter] = useState("all")
    const [visibleCount, setVisibleCount] = useState(50)

    useEffect(() => {
        setVisibleCount(50)
    }, [debouncedSearchTerm, categoryFilter])

    // Cart
    const [cart, setCart] = useState<CartItem[]>([])
    const [cartLoaded, setCartLoaded] = useState(false)

    // History filter
    const [historyVendorFilter, setHistoryVendorFilter] = useState<string>("all")
    const [historyDateFilter, setHistoryDateFilter] = useState<"today" | "week" | "month" | "year" | "custom">("today")
    const [historyDateRange, setHistoryDateRange] = useState<{ start: string; end: string }>({ start: todayLocalISO(), end: todayLocalISO() })

    // Tabs
    const [activeTab, setActiveTab] = useState<"carga" | "historial">("carga")

    // Vendor combobox
    const [vendorPopoverOpen, setVendorPopoverOpen] = useState(false)

    // Detail modal
    const [detailLoad, setDetailLoad] = useState<MerchandiseLoad | null>(null)
    const [showDetail, setShowDetail] = useState(false)

    // New Product Modal
    const [newProductOpen, setNewProductOpen] = useState(false)
    const [newProductForm, setNewProductForm] = useState({
        productName: "",
        details: "",
        categoryId: "",
        vendorId: "",
        status: 1,
    })
    const [creatingProduct, setCreatingProduct] = useState(false)

    useEffect(() => {
        loadData()
    }, [])

    // --- LOAD CART FROM LOCALSTORAGE ---
    useEffect(() => {
        const saved = localStorage.getItem("natus_mercancia_cart")
        if (saved) {
            try {
                setCart(JSON.parse(saved))
            } catch {}
        }
        setCartLoaded(true)
    }, [])

    // --- SAVE CART TO LOCALSTORAGE ---
    useEffect(() => {
        if (cartLoaded) {
            localStorage.setItem("natus_mercancia_cart", JSON.stringify(cart))
        }
    }, [cart, cartLoaded])

    const [offlineData, setOfflineData] = useState<number | null>(null)

    const applyData = (d: { products: any[]; vendors: any[]; categories: any[]; history: any[] }) => {
        const rawProducts = d.products
        const stockMap: Record<number, number> = {}
        const priceMap: Record<number, number> = {}
        const sellPriceMap: Record<number, { p1: number; p2: number; p3: number }> = {}

        for (const p of rawProducts) {
            if (p.stocks) {
                for (const s of p.stocks) {
                    stockMap[s.product_id] = (stockMap[s.product_id] || 0) + s.current_quantity
                    if (s.buying_price && (!priceMap[s.product_id] || s.buying_price < priceMap[s.product_id])) {
                        priceMap[s.product_id] = s.buying_price
                    }
                    if (s.selling_price && (!sellPriceMap[s.product_id] || s.selling_price < sellPriceMap[s.product_id].p1)) {
                        sellPriceMap[s.product_id] = { p1: s.selling_price, p2: s.selling_price_2 || 0, p3: s.selling_price_3 || 0 }
                    }
                }
            }
        }

        const cleanProducts = rawProducts.map(({ stocks, ...rest }: any) => toCamelCaseKeys(rest))
        setProducts(cleanProducts as any)
        setVendorStocks(stockMap)
        setProductPrices(priceMap)
        setSellingPrices(sellPriceMap)
        setVendors(d.vendors.map((v: any) => toCamelCaseKeys(v)) as any)
        setCategories(d.categories as any)
        setHistory(d.history.map((h: any) => toCamelCaseKeys(h)))
    }

    const loadData = async () => {
        setLoading(true)
        const cached = await cacheGet<any>("merch:data")
        // Con red lenta: si hay copia local se muestra tras 6 s sin esperar al servidor
        const slowTimer = cached
            ? setTimeout(() => {
                applyData(cached.value)
                setOfflineData(cached.savedAt)
                setLoading(false)
            }, 6000)
            : undefined
        try {
            const [productsRes, vendorsRes, categoriesRes, historyRes] = await Promise.all([
                supabase.from('products').select(`
                    id, product_name, sku, barcode, category_id, status,
                    stocks(product_id, current_quantity, buying_price, selling_price, selling_price_2, selling_price_3)
                `).eq('status', 1).order('product_name'),
                supabase.from('vendors').select('id, name').order('name'),
                supabase.from('categories').select('id, name').eq('status', 1).order('name'),
                fetch('/api/merchandise-load?limit=50').then(r => r.ok ? r.json() : []).catch(() => []),
            ])
            clearTimeout(slowTimer)

            // supabase-js no lanza con fallas de red: devuelve .error
            if (productsRes.error || vendorsRes.error || categoriesRes.error || !productsRes.data) {
                throw productsRes.error || vendorsRes.error || categoriesRes.error || new Error("sin datos")
            }

            const fresh = {
                products: productsRes.data as any[],
                vendors: (vendorsRes.data ?? []) as any[],
                categories: (categoriesRes.data ?? []) as any[],
                history: Array.isArray(historyRes) ? historyRes : [],
            }
            applyData(fresh)
            setOfflineData(null)
            cacheSet("merch:data", fresh)
        } catch (e) {
            clearTimeout(slowTimer)
            console.error(e)
            if (cached) {
                applyData(cached.value)
                setOfflineData(cached.savedAt)
            } else {
                toast({ title: "Sin conexión", description: "No hay datos guardados en este equipo. Conéctate una vez para descargar el catálogo.", variant: "destructive" })
            }
        } finally {
            setLoading(false)
        }
    }

    const matchedProducts = useMemo(() => {
        let filtered = products.filter(p => !isNumericCodeName(p.productName))

        // Filter by category
        if (categoryFilter !== "all") {
            filtered = filtered.filter(p => p.categoryId?.toString() === categoryFilter)
        }

        // Filter by search term
        const term = normalizeSearch(debouncedSearchTerm)
        if (term) {
            filtered = filtered.filter(p =>
                normalizeSearch(p.productName).includes(term) ||
                normalizeSearch(p.sku).includes(term) ||
                normalizeSearch(p.barcode).includes(term)
            )
        }

        return filtered
    }, [products, debouncedSearchTerm, categoryFilter])

    const visibleProducts = useMemo(
        () => matchedProducts.slice(0, visibleCount).map(p => ({
            ...p,
            currentStock: vendorStocks[p.id] || 0,
        })),
        [matchedProducts, visibleCount, vendorStocks],
    )

    const addToCart = (product: Product & { currentStock?: number }) => {
        const defaultCost = productPrices[product.id] || 0
        const defaultSell = sellingPrices[product.id]?.p1 || 0
        const defaultSell2 = sellingPrices[product.id]?.p2 || 0
        const defaultSell3 = sellingPrices[product.id]?.p3 || 0
        setCart([...cart, { product, quantity: 1, unitCost: defaultCost, sellingPrice: defaultSell, sellingPrice2: defaultSell2, sellingPrice3: defaultSell3 }])
        setSearchTerm("")
        toast({ title: "Agregado", description: `${product.productName} agregado al carrito` })
    }

    const updateCartItem = (index: number, field: 'quantity' | 'unitCost' | 'sellingPrice' | 'sellingPrice2' | 'sellingPrice3', value: number) => {
        setCart(cart.map((c, i) => i === index ? { ...c, [field]: Math.max(0, value) } : c))
    }

    const removeFromCart = (index: number) => {
        setCart(cart.filter((_, i) => i !== index))
    }

    const clearCart = () => {
        setCart([])
        localStorage.removeItem("natus_mercancia_cart")
    }

    const cartTotal = cart.reduce((sum, item) => sum + (item.quantity * item.unitCost), 0)
    const cartTotalSelling = cart.reduce((sum, item) => sum + (item.quantity * (item.sellingPrice || 0)), 0)
    const cartItems = cart.reduce((sum, item) => sum + item.quantity, 0)

    const handleSubmit = async () => {
        if (cart.length === 0) {
            toast({ title: "Error", description: "Agrega al menos un producto al carrito", variant: "destructive" })
            return
        }

        const missingCost = cart.find(c => c.unitCost <= 0)
        if (missingCost) {
            toast({ title: "Error", description: `Ingresa el costo unitario de: ${missingCost.product.productName}`, variant: "destructive" })
            return
        }

        if (loadDate > todayLocalISO()) {
            toast({ title: "Error", description: "La fecha de la carga no puede ser futura", variant: "destructive" })
            return
        }

        setSubmitting(true)
        try {
            const payload = {
                vendorId: vendorId ? Number(vendorId) : null,
                referenceCode: referenceCode || null,
                notes: notes || null,
                loadDate,
                items: cart.map(c => ({
                    productId: c.product.id,
                    quantity: c.quantity,
                    unitCost: c.unitCost,
                    sellingPrice: c.sellingPrice || 0,
                    sellingPrice2: c.sellingPrice2 || 0,
                    sellingPrice3: c.sellingPrice3 || 0,
                })),
            }
            const vendorName = vendors.find(v => v.id.toString() === vendorId)?.name
            // Se guarda primero en este equipo; si no hay internet queda en cola y se envía sola
            const res = await enqueueAndSend(
                "merchandise_load",
                payload,
                `Carga ${cartItems} und. · ${vendorName || "sin proveedor"}`
            )
            if (res.error) throw new Error(res.error)

            toast(res.synced
                ? { title: "¡Carga Exitosa!", description: `${cartItems} unidades de ${cart.length} productos cargadas al inventario` }
                : { title: "Carga guardada sin conexión", description: `${cartItems} unidades de ${cart.length} productos guardadas en este equipo. Se enviarán solas cuando vuelva internet.` })

            setCart([])
            localStorage.removeItem("natus_mercancia_cart")
            setVendorId("")
            setReferenceCode("")
            setNotes("")
            setLoadDate(todayLocalISO())
            loadData()

        } catch (err: any) {
            toast({ title: "Error", description: err.message || "No se pudo cargar la mercancía", variant: "destructive" })
        } finally {
            setSubmitting(false)
        }
    }

    const handleDeleteLoad = async (loadId: number) => {
        if (!confirm("¿Eliminar esta carga? Se revertirá el stock asociado.")) return

        try {
            const res = await fetch(`/api/merchandise-load?id=${loadId}`, { method: 'DELETE' })
            if (!res.ok) throw new Error("Error al eliminar")
            toast({ title: "Carga eliminada", description: "El stock ha sido revertido" })
            loadData()
        } catch (err: any) {
            toast({ title: "Error", description: err.message, variant: "destructive" })
        }
    }

    // --- HELPERS DE RANGO DE FECHA (igual que historial de ventas) ---
    const toLocalISO = (d: Date) => {
        const year = d.getFullYear()
        const month = String(d.getMonth() + 1).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        return `${year}-${month}-${day}`
    }

    const getHistoryDateRange = (): { start: string; end: string } => {
        const now = new Date()
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

        switch (historyDateFilter) {
            case "today":
                return { start: toLocalISO(today), end: toLocalISO(today) }
            case "week": {
                const day = today.getDay()
                const monday = new Date(today)
                monday.setDate(today.getDate() - (day === 0 ? 6 : day - 1))
                const sunday = new Date(monday)
                sunday.setDate(monday.getDate() + 6)
                return { start: toLocalISO(monday), end: toLocalISO(sunday) }
            }
            case "month": {
                const first = new Date(today.getFullYear(), today.getMonth(), 1)
                const last = new Date(today.getFullYear(), today.getMonth() + 1, 0)
                return { start: toLocalISO(first), end: toLocalISO(last) }
            }
            case "year": {
                const first = new Date(today.getFullYear(), 0, 1)
                const last = new Date(today.getFullYear(), 11, 31)
                return { start: toLocalISO(first), end: toLocalISO(last) }
            }
            case "custom":
                return historyDateRange
            default:
                return { start: toLocalISO(today), end: toLocalISO(today) }
        }
    }

    const activeHistoryRange = useMemo(() => getHistoryDateRange(), [historyDateFilter, historyDateRange])

    const loadDateOf = (load: any): string => {
        const rawDate = (load as any).created_at || load.createdAt
        return toLocalISO(parseLocalDate(rawDate || new Date()))
    }

    const filteredHistory = useMemo(() => {
        return history.filter(h =>
            (historyVendorFilter === "all" || h.vendorId?.toString() === historyVendorFilter) &&
            loadDateOf(h) >= activeHistoryRange.start &&
            loadDateOf(h) <= activeHistoryRange.end
        )
    }, [history, historyVendorFilter, activeHistoryRange])

    const selectedVendorInfo = useMemo(() => {
        if (!vendorId || vendorId === "none") return null
        return vendors.find(v => v.id.toString() === vendorId)
    }, [vendorId, vendors])

    // --- CREATE NEW PRODUCT ---
    const handleCreateProduct = async () => {
        if (!newProductForm.productName.trim()) {
            toast({ title: "Error", description: "Ingresa el nombre del producto", variant: "destructive" })
            return
        }
        setCreatingProduct(true)
        try {
            const newProduct = await createProductAction({
                productName: newProductForm.productName.trim(),
                details: newProductForm.details.trim() || null,
                categoryId: newProductForm.categoryId && newProductForm.categoryId !== "-1" ? Number(newProductForm.categoryId) : null,
                vendorId: newProductForm.vendorId && newProductForm.vendorId !== "-1" ? Number(newProductForm.vendorId) : null,
                status: newProductForm.status,
            })

            toast({ title: "Producto Creado", description: `${newProduct.productName} agregado al catálogo` })
            setNewProductOpen(false)
            setNewProductForm({ productName: "", details: "", categoryId: "", vendorId: "", status: 1 })
            loadData()
        } catch (err: any) {
            const msg = err?.message || "No se pudo crear el producto"
            console.error("Error creando producto:", msg, err?.code ? `[${err.code}]` : "", err?.details || "", err?.hint || "")
            toast({ title: "Error", description: msg, variant: "destructive" })
        } finally {
            setCreatingProduct(false)
        }
    }

    if (loading) {
        return (
            <div className="flex min-h-screen bg-background overflow-hidden">
                <Navigation />
                <main className="flex-1 flex items-center justify-center">
                    <Loader2 className="w-8 h-8 animate-spin text-primary" />
                </main>
            </div>
        )
    }

    return (
        <div className="flex min-h-screen bg-background overflow-hidden">
            <Navigation />
            <main className="flex-1 p-4 md:p-8 transition-all duration-300 overflow-y-auto scrollbar-thin">
                {offlineData !== null && (
                    <div className="mb-3 rounded-md bg-amber-500 text-white text-xs text-center py-1 px-2">
                        Sin conexión · catálogo guardado el {new Date(offlineData).toLocaleString("es-CO")}. Las cargas se guardan en este equipo y se envían solas al volver internet.
                    </div>
                )}
                {/* Header compacto */}
                <div className="flex items-center justify-between mb-4 pt-16 md:pt-0">
                    <div>
                        <h1 className="text-2xl md:text-3xl font-bold text-gray-800 flex items-center gap-2">
                            <Truck className="w-7 h-7 text-primary" />
                            Carga de Mercancía
                        </h1>
                    </div>
                    <Button
                        onClick={() => setNewProductOpen(true)}
                        className="bg-primary hover:bg-primary/90 text-white font-bold"
                    >
                        <Plus className="w-4 h-4 mr-2" /> Nuevo Producto
                    </Button>
                </div>

                {/* Tabs */}
                <div className="flex gap-1 mb-4 bg-gray-100 p-1 rounded-lg w-fit">
                    <button
                        onClick={() => setActiveTab("carga")}
                        className={cn(
                            "px-4 py-2 rounded-md text-sm font-bold transition-all flex items-center gap-1.5",
                            activeTab === "carga" ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-700"
                        )}
                    >
                        <Package className="w-4 h-4" /> Carga
                    </button>
                    <button
                        onClick={() => setActiveTab("historial")}
                        className={cn(
                            "px-4 py-2 rounded-md text-sm font-bold transition-all flex items-center gap-1.5",
                            activeTab === "historial" ? "bg-white text-primary shadow-sm" : "text-gray-500 hover:text-gray-700"
                        )}
                    >
                        <Clock className="w-4 h-4" /> Historial
                        {history.length > 0 && (
                            <Badge variant="secondary" className="text-[9px] h-4">{history.length}</Badge>
                        )}
                    </button>
                </div>

                {activeTab === "carga" ? (
                <div className="flex gap-4 h-[calc(100vh-220px)]">
                    {/* ─── COLUMNA IZQUIERDA: Productos (scrollable) ─── */}
                    <div className="flex-1 flex flex-col min-h-0 min-w-0">
                        {/* Header Form compacto */}
                        <Card className="border-gray-200 bg-white shadow-sm mb-3 shrink-0">
                            <CardContent className="p-3">
                                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                    <div className="space-y-1">
                                        <Label className="text-[10px] font-semibold text-gray-500 uppercase">Proveedor</Label>
                                        <Popover open={vendorPopoverOpen} onOpenChange={setVendorPopoverOpen}>
                                            <PopoverTrigger asChild>
                                                <button
                                                    role="combobox"
                                                    aria-expanded={vendorPopoverOpen}
                                                    className="w-full flex items-center justify-between bg-gray-50 border border-gray-200 h-8 px-3 rounded-md text-xs text-left"
                                                >
                                                    {vendorId && vendorId !== "none"
                                                        ? vendors.find(v => v.id.toString() === vendorId)?.name
                                                        : "Seleccionar proveedor..."}
                                                    <ChevronsUpDown className="ml-2 h-3 w-3 shrink-0 opacity-50" />
                                                </button>
                                            </PopoverTrigger>
                                            <PopoverContent className="w-full p-0 bg-white border-gray-200" align="start">
                                                <Command>
                                                    <CommandInput placeholder="Buscar proveedor..." className="h-8" />
                                                    <CommandList>
                                                        <CommandEmpty>Sin resultados</CommandEmpty>
                                                        <CommandItem
                                                            value="none"
                                                            onSelect={() => { setVendorId("none"); setVendorPopoverOpen(false) }}
                                                            className="text-xs"
                                                        >
                                                            <Check className={cn("mr-2 h-3 w-3", vendorId === "none" ? "opacity-100" : "opacity-0")} />
                                                            Sin proveedor
                                                        </CommandItem>
                                                        {vendors.map(v => (
                                                            <CommandItem
                                                                key={v.id}
                                                                value={v.name}
                                                                onSelect={() => { setVendorId(v.id.toString()); setVendorPopoverOpen(false) }}
                                                                className="text-xs"
                                                            >
                                                                <Check className={cn("mr-2 h-3 w-3", vendorId === v.id.toString() ? "opacity-100" : "opacity-0")} />
                                                                {v.name}
                                                            </CommandItem>
                                                        ))}
                                                    </CommandList>
                                                </Command>
                                            </PopoverContent>
                                        </Popover>
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-[10px] font-semibold text-gray-500 uppercase">Fecha de la Carga</Label>
                                        <Input
                                            type="date"
                                            value={loadDate}
                                            max={todayLocalISO()}
                                            onChange={e => setLoadDate(e.target.value)}
                                            className="bg-gray-50 border-gray-200 h-8 text-xs"
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-[10px] font-semibold text-gray-500 uppercase">Referencia</Label>
                                        <Input placeholder="Ej: PED-001" value={referenceCode} onChange={e => setReferenceCode(e.target.value)} className="bg-gray-50 border-gray-200 h-8 text-xs" />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-[10px] font-semibold text-gray-500 uppercase">Notas</Label>
                                        <Input placeholder="Observaciones..." value={notes} onChange={e => setNotes(e.target.value)} className="bg-gray-50 border-gray-200 h-8 text-xs" />
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Buscador + filtros */}
                        <div className="flex gap-2 mb-3 shrink-0">
                            <div className="relative flex-1">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                <Input
                                    placeholder="Buscar producto..."
                                    value={searchTerm}
                                    onChange={e => setSearchTerm(e.target.value)}
                                    className="pl-10 bg-white border-gray-200 text-sm h-9"
                                />
                            </div>
                            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                                <SelectTrigger className="w-44 bg-white border-gray-200 text-xs h-9">
                                    <Filter className="w-3 h-3 mr-1 text-gray-400" />
                                    <SelectValue placeholder="Categoría" />
                                </SelectTrigger>
                                <SelectContent className="bg-white border-gray-200">
                                    <SelectItem value="all">Todas</SelectItem>
                                    {categories.map((cat: any) => (
                                        <SelectItem key={cat.id} value={cat.id.toString()}>{cat.name}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        {/* Grid de productos - SCROLLABLE */}
                        <div className="flex-1 overflow-y-auto scrollbar-thin bg-white rounded-xl border border-gray-200 p-3">
                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                                {visibleProducts.map(product => (
                                    <div
                                        key={product.id}
                                        onClick={() => addToCart(product)}
                                        className="text-left p-3.5 rounded-xl border border-gray-200 hover:border-primary/50 hover:bg-primary/5 transition-all cursor-pointer"
                                    >
                                        <p className="text-sm font-black text-black whitespace-normal break-words line-clamp-2">{product.productName}</p>
                                        <p className="text-[11px] text-gray-500 mt-1 truncate">
                                            {product.sku || product.barcode || `#${product.id}`}
                                        </p>
                                        <div className="flex items-center justify-between mt-2">
                                            <span className={cn(
                                                "text-[11px] font-bold px-2 py-0.5 rounded",
                                                product.currentStock > 0 ? "bg-green-50 text-green-600" : "bg-red-50 text-red-500"
                                            )}>
                                                Stock: {product.currentStock || 0}
                                            </span>
                                            {productPrices[product.id] > 0 && (
                                                <span className="text-[11px] font-bold text-gray-600 bg-gray-100 px-2 py-0.5 rounded">Costo: ${productPrices[product.id].toLocaleString()}</span>
                                            )}
                                        </div>
                                        {sellingPrices[product.id] ? (
                                            <div className="flex flex-wrap gap-1.5 mt-2">
                                                <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">P1: ${sellingPrices[product.id].p1.toLocaleString()}</span>
                                                {sellingPrices[product.id].p2 > 0 && <span className="text-[10px] font-bold text-purple-600 bg-purple-50 px-1.5 py-0.5 rounded">P2: ${sellingPrices[product.id].p2.toLocaleString()}</span>}
                                                {sellingPrices[product.id].p3 > 0 && <span className="text-[10px] font-bold text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded">P3: ${sellingPrices[product.id].p3.toLocaleString()}</span>}
                                            </div>
                                        ) : (
                                            <div className="mt-2"><Plus className="w-4 h-4 text-primary" /></div>
                                        )}
                                    </div>
                                ))}
                            </div>
                            {matchedProducts.length === 0 && (
                                <p className="text-center text-gray-400 text-sm py-8">
                                    {searchTerm ? "No se encontraron productos" : "No hay productos registrados"}
                                </p>
                            )}
                            {matchedProducts.length > visibleProducts.length && (
                                <div className="flex justify-center pt-3">
                                    <Button
                                        variant="outline"
                                        onClick={() => setVisibleCount(c => c + 50)}
                                        className="text-sm"
                                    >
                                        Ver más ({matchedProducts.length - visibleProducts.length} restantes)
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* ─── COLUMNA DERECHA: Carrito + Historial ─── */}
                    <div className="w-[380px] flex flex-col gap-3 min-h-0 shrink-0">
                        {/* Carrito */}
                        <Card className="border-gray-200 bg-white shadow-sm flex-1 flex flex-col min-h-0">
                            <CardHeader className="flex flex-row items-center justify-between bg-gray-50 border-b border-gray-200 py-2 px-4 shrink-0">
                                <CardTitle className="text-xs font-bold text-gray-800 flex items-center gap-2">
                                    <ShoppingCart className="w-4 h-4 text-primary" />
                                    Carga
                                    {cart.length > 0 && (
                                        <Badge variant="secondary" className="text-[9px] h-4">{cart.length}</Badge>
                                    )}
                                </CardTitle>
                                {cart.length > 0 && (
                                    <Button size="sm" variant="ghost" onClick={clearCart} className="text-red-500 hover:text-red-600 text-[10px] h-6">
                                        <Trash2 className="w-3 h-3 mr-1" /> Vaciar
                                    </Button>
                                )}
                            </CardHeader>
                            <CardContent className="p-0 flex-1 overflow-y-auto scrollbar-thin">
                                {cart.length === 0 ? (
                                    <div className="p-8 text-center text-gray-400">
                                        <Package className="w-8 h-8 mx-auto mb-2 opacity-30" />
                                        <p className="text-xs">Click en un producto para agregar</p>
                                    </div>
                                ) : (
                                    <div className="divide-y divide-gray-100">
                                        {cart.map((item, index) => (
                                            <div key={`cart-${index}`} className="p-3 hover:bg-gray-50">
                                                <div className="flex items-start justify-between mb-2">
                                                    <div className="min-w-0 flex-1">
                                                        <p className="text-xs font-bold text-gray-800 whitespace-normal break-words line-clamp-2">{item.product.productName}</p>
                                                    </div>
                                                    <button onClick={() => removeFromCart(index)} className="text-red-400 hover:text-red-600 ml-2">
                                                        <Trash2 className="w-3 h-3" />
                                                    </button>
                                                </div>
                                                <div className="grid grid-cols-3 gap-1.5 items-center">
                                                    <div className="flex items-center border border-gray-200 rounded-lg overflow-hidden">
                                                        <button
                                                            onClick={() => updateCartItem(index, 'quantity', item.quantity - 1)}
                                                            className="h-7 w-7 flex items-center justify-center bg-gray-50 hover:bg-gray-100 text-gray-600"
                                                        >
                                                            <span className="text-xs font-bold">-</span>
                                                        </button>
                                                        <Input
                                                            type="number"
                                                            min="1"
                                                            value={item.quantity}
                                                            onChange={e => updateCartItem(index, 'quantity', Number(e.target.value))}
                                                            className="h-7 w-12 text-center text-xs border-0 bg-white p-0"
                                                        />
                                                        <button
                                                            onClick={() => updateCartItem(index, 'quantity', item.quantity + 1)}
                                                            className="h-7 w-7 flex items-center justify-center bg-gray-50 hover:bg-gray-100 text-gray-600"
                                                        >
                                                            <span className="text-xs font-bold">+</span>
                                                        </button>
                                                    </div>
                                                    <Input
                                                        type="number"
                                                        min="0"
                                                        value={item.unitCost || ""}
                                                        onChange={e => updateCartItem(index, 'unitCost', Number(e.target.value))}
                                                        placeholder="Costo"
                                                        className="h-7 text-center text-[10px] bg-gray-50 border-gray-200"
                                                    />
                                                    <Input
                                                        type="number"
                                                        min="0"
                                                        value={item.sellingPrice || ""}
                                                        onChange={e => updateCartItem(index, 'sellingPrice', Number(e.target.value))}
                                                        placeholder="P1"
                                                        className="h-7 text-center text-[10px] bg-blue-50 border-blue-200"
                                                    />
                                                    <Input
                                                        type="number"
                                                        min="0"
                                                        value={item.sellingPrice2 || ""}
                                                        onChange={e => updateCartItem(index, 'sellingPrice2', Number(e.target.value))}
                                                        placeholder="P2"
                                                        className="h-7 text-center text-[10px] bg-purple-50 border-purple-200"
                                                    />
                                                    <Input
                                                        type="number"
                                                        min="0"
                                                        value={item.sellingPrice3 || ""}
                                                        onChange={e => updateCartItem(index, 'sellingPrice3', Number(e.target.value))}
                                                        placeholder="P3"
                                                        className="h-7 text-center text-[10px] bg-amber-50 border-amber-200"
                                                    />
                                                </div>
                                                <div className="flex items-center justify-between mt-1.5">
                                                    <span className="text-[9px] text-gray-400">
                                                        Total: <span className="font-bold text-gray-800">${(item.quantity * item.unitCost).toLocaleString()}</span>
                                                    </span>
                                                    {item.sellingPrice > 0 && (
                                                        <span className="text-[9px] text-blue-500">
                                                            Venta: <span className="font-bold">${(item.quantity * item.sellingPrice).toLocaleString()}</span>
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </CardContent>
                            {cart.length > 0 && (
                                <div className="p-3 border-t border-gray-200 bg-gray-50 shrink-0">
                                    <div className="flex items-center justify-between mb-2">
                                        <span className="text-[10px] text-gray-500">{cartItems} ud · {cart.length} prod</span>
                                        <div className="flex items-center gap-3">
                                            <span className="text-[10px] text-gray-500">Costo: <span className="font-bold text-gray-800">${cartTotal.toLocaleString()}</span></span>
                                            {cartTotalSelling > 0 && (
                                                <span className="text-[10px] text-blue-500">Venta: <span className="font-bold">${cartTotalSelling.toLocaleString()}</span></span>
                                            )}
                                        </div>
                                    </div>
                                    <Button
                                        onClick={handleSubmit}
                                        disabled={submitting}
                                        className="w-full bg-green-600 hover:bg-green-700 text-white font-bold h-9 text-xs"
                                    >
                                        {submitting ? (
                                            <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Procesando...</>
                                        ) : (
                                            <><CheckCircle className="w-4 h-4 mr-2" /> Confirmar Carga</>
                                        )}
                                    </Button>
                                </div>
                            )}
                        </Card>
                    </div>
                </div>
                ) : (
                /* ─── TAB HISTORIAL ─── */
                <div className="h-[calc(100vh-220px)] flex flex-col">
                    {/* Resumen */}
                    <div className="grid grid-cols-3 gap-3 mb-4 shrink-0">
                        <Card className="border-gray-200 bg-white shadow-sm">
                            <CardContent className="p-3">
                                <p className="text-[10px] text-gray-400 uppercase font-bold">Total Cargas</p>
                                <p className="text-lg font-black text-gray-800">{filteredHistory.length}</p>
                            </CardContent>
                        </Card>
                        <Card className="border-gray-200 bg-white shadow-sm">
                            <CardContent className="p-3">
                                <p className="text-[10px] text-gray-400 uppercase font-bold">Total Unidades</p>
                                <p className="text-lg font-black text-gray-800">{filteredHistory.reduce((sum, h) => sum + (h.totalItems || 0), 0).toLocaleString()}</p>
                            </CardContent>
                        </Card>
                        <Card className="border-gray-200 bg-white shadow-sm">
                            <CardContent className="p-3">
                                <p className="text-[10px] text-gray-400 uppercase font-bold">Costo Total</p>
                                <p className="text-lg font-black text-green-600">${filteredHistory.reduce((sum, h) => sum + (h.totalCost || 0), 0).toLocaleString()}</p>
                            </CardContent>
                        </Card>
                    </div>

                    {/* Filtros */}
                    <div className="flex items-center gap-3 mb-3 shrink-0 flex-wrap">
                        {/* Quick Date Filters */}
                        <div className="flex bg-gray-100 rounded-xl p-1 gap-0.5">
                            {([
                                { key: "today" as const, label: "Hoy" },
                                { key: "week" as const, label: "Semana" },
                                { key: "month" as const, label: "Mes" },
                                { key: "year" as const, label: "Año" },
                                { key: "custom" as const, label: "Otro" },
                            ]).map((f) => (
                                <button
                                    key={f.key}
                                    onClick={() => setHistoryDateFilter(f.key)}
                                    className={cn(
                                        "px-3 py-1.5 rounded-lg text-xs font-bold transition-all",
                                        historyDateFilter === f.key
                                            ? "bg-white text-primary shadow-sm"
                                            : "text-gray-500 hover:text-gray-700"
                                    )}
                                >
                                    {f.label}
                                </button>
                            ))}
                        </div>

                        {/* Custom Date Range */}
                        {historyDateFilter === "custom" && (
                            <div className="flex items-center gap-2">
                                <input
                                    type="date"
                                    value={historyDateRange.start}
                                    onChange={(e) => setHistoryDateRange(prev => ({ ...prev, start: e.target.value }))}
                                    className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs font-medium text-gray-800 focus:ring-2 focus:ring-primary/40 focus:outline-none"
                                />
                                <span className="text-gray-400 text-xs">a</span>
                                <input
                                    type="date"
                                    value={historyDateRange.end}
                                    onChange={(e) => setHistoryDateRange(prev => ({ ...prev, end: e.target.value }))}
                                    className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs font-medium text-gray-800 focus:ring-2 focus:ring-primary/40 focus:outline-none"
                                />
                            </div>
                        )}

                        <Select value={historyVendorFilter} onValueChange={setHistoryVendorFilter}>
                            <SelectTrigger className="w-48 bg-white border-gray-200 text-xs h-9">
                                <Filter className="w-3 h-3 mr-1 text-gray-400" />
                                <SelectValue placeholder="Proveedor" />
                            </SelectTrigger>
                            <SelectContent className="bg-white border-gray-200">
                                <SelectItem value="all">Todos los proveedores</SelectItem>
                                {vendors.map(v => (
                                    <SelectItem key={v.id} value={v.id.toString()}>{v.name}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <span className="text-[11px] text-gray-400">{filteredHistory.length} cargas</span>
                    </div>

                    {/* Tabla historial */}
                    <Card className="border-gray-200 bg-white shadow-sm flex-1 flex flex-col min-h-0">
                        <CardContent className="p-0 flex-1 overflow-y-auto scrollbar-thin">
                            {filteredHistory.length === 0 ? (
                                <div className="p-12 text-center text-gray-400">
                                    <Package className="w-10 h-10 mx-auto mb-3 opacity-30" />
                                    <p className="text-sm">No hay cargas registradas</p>
                                </div>
                            ) : (
                                <table className="w-full text-sm">
                                    <thead className="bg-gray-50 sticky top-0 z-10">
                                        <tr className="text-[10px] font-black uppercase text-gray-500">
                                            <th className="p-3 text-left">#</th>
                                            <th className="p-3 text-left">Fecha</th>
                                            <th className="p-3 text-left">Proveedor</th>
                                            <th className="p-3 text-left">Referencia</th>
                                            <th className="p-3 text-center">Items</th>
                                            <th className="p-3 text-right">Costo Total</th>
                                            <th className="p-3 text-center">Estado</th>
                                            <th className="p-3 text-center">Acciones</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {filteredHistory.map(load => (
                                            <tr key={load.id} className="hover:bg-gray-50">
                                                <td className="p-3 font-black text-gray-800 text-xs">#{String(load.id).padStart(3, '0')}</td>
                                                <td className="p-3 text-[11px] text-gray-500">
                                                    {(() => { const d = (load as any).created_at || load.createdAt; return d ? new Date(d).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-' })()}
                                                </td>
                                                <td className="p-3 text-xs font-semibold text-gray-700">{load.vendors?.name || '-'}</td>
                                                <td className="p-3 text-[11px] text-gray-500">{load.referenceCode || '-'}</td>
                                                <td className="p-3 text-center text-xs">{load.totalItems} uds</td>
                                                <td className="p-3 text-right text-xs font-bold text-green-600">${load.totalCost?.toLocaleString()}</td>
                                                <td className="p-3 text-center">
                                                    <Badge variant={load.status === 'completed' ? 'default' : load.status === 'cancelled' ? 'destructive' : 'secondary'} className="text-[9px] h-4">
                                                        {load.status === 'completed' ? 'Completada' : load.status === 'cancelled' ? 'Anulada' : load.status}
                                                    </Badge>
                                                </td>
                                                <td className="p-3 text-center">
                                                    <div className="flex items-center justify-center gap-1">
                                                        <button onClick={() => { setDetailLoad(load); setShowDetail(true) }} className="text-gray-400 hover:text-primary p-1">
                                                            <Eye className="w-4 h-4" />
                                                        </button>
                                                        <button onClick={() => handleDeleteLoad(load.id)} className="text-gray-400 hover:text-red-500 p-1">
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </CardContent>
                    </Card>
                </div>
                )}

                {/* Detail Modal */}
                <Dialog open={showDetail} onOpenChange={setShowDetail}>
                    <DialogContent className="max-w-2xl bg-white max-h-[80vh] overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <Package className="w-5 h-5 text-primary" />
                                Detalle de Carga #{detailLoad ? String(detailLoad.id).padStart(3, '0') : ''}
                            </DialogTitle>
                        </DialogHeader>
                        {detailLoad && (
                            <div className="space-y-4">
                                <div className="grid grid-cols-2 gap-4 text-sm">
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Proveedor</p>
                                        <p className="font-semibold">{detailLoad.vendors?.name || 'Sin proveedor'}</p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Estado</p>
                                        <Badge variant={detailLoad.status === 'completed' ? 'default' : 'destructive'}>
                                            {detailLoad.status === 'completed' ? 'Completada' : detailLoad.status}
                                        </Badge>
                                    </div>
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Referencia</p>
                                        <p>{detailLoad.referenceCode || '-'}</p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Fecha</p>
                                        <p>{(() => { const d = (detailLoad as any).created_at || detailLoad.createdAt; return d ? new Date(d).toLocaleString('es-CO') : '-' })()}</p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Total Items</p>
                                        <p className="font-bold">{detailLoad.totalItems} unidades</p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Costo Total</p>
                                        <p className="font-bold text-green-600">${detailLoad.totalCost?.toLocaleString()}</p>
                                    </div>
                                </div>
                                {detailLoad.notes && (
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold">Notas</p>
                                        <p className="text-sm">{detailLoad.notes}</p>
                                    </div>
                                )}
                                {detailLoad.items && detailLoad.items.length > 0 && (
                                    <div>
                                        <p className="text-xs text-gray-400 uppercase font-bold mb-2">Productos</p>
                                        <table className="w-full text-sm border border-gray-200 rounded-lg overflow-hidden">
                                            <thead>
                                                <tr className="bg-gray-50 text-[10px] font-black uppercase text-gray-500">
                                                    <th className="p-3 text-left">Producto</th>
                                                    <th className="p-3 text-center">Cant.</th>
                                                    <th className="p-3 text-right">Costo Unit.</th>
                                                    <th className="p-3 text-right">Total Compra</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-100">
                                                {detailLoad.items.map((item: any) => {
                                                    return (
                                                        <tr key={item.id}>
                                                            <td className="p-3">
                                                                <p className="font-bold text-xs">{item.products?.productName || `Prod #${item.productId}`}</p>
                                                                <p className="text-[10px] text-gray-500">{item.products?.sku || item.products?.barcode || ''}</p>
                                                            </td>
                                                            <td className="p-3 text-center text-xs">{item.quantity}</td>
                                                            <td className="p-3 text-right text-xs">${item.unitCost?.toLocaleString()}</td>
                                                            <td className="p-3 text-right font-bold text-xs">${item.totalCost?.toLocaleString()}</td>
                                                        </tr>
                                                    )
                                                })}
                                            </tbody>
                                            <tfoot>
                                                <tr className="bg-gray-100 font-black text-[11px]">
                                                    <td className="p-3 text-left" colSpan={3}>TOTALES</td>
                                                    <td className="p-3 text-right text-green-700">${detailLoad.items.reduce((sum: number, item: any) => sum + (item.totalCost || 0), 0).toLocaleString()}</td>
                                                </tr>
                                            </tfoot>
                                        </table>
                                    </div>
                                )}
                            </div>
                        )}
                    </DialogContent>
                </Dialog>

                {/* ─── MODAL NUEVO PRODUCTO ─── */}
                <Dialog open={newProductOpen} onOpenChange={setNewProductOpen}>
                    <DialogContent className="bg-white border-gray-200 text-gray-800 max-w-md">
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <Package className="w-5 h-5 text-primary" />
                                Nuevo Producto
                            </DialogTitle>
                        </DialogHeader>
                        <div className="space-y-4 pt-2">
                            <div className="space-y-1.5">
                                <Label className="text-xs font-bold text-gray-500 uppercase">Nombre del Producto *</Label>
                                <Input
                                    value={newProductForm.productName}
                                    onChange={e => setNewProductForm({ ...newProductForm, productName: e.target.value })}
                                    placeholder="Ej: Arroz Premium"
                                    className="bg-gray-50 border-gray-200"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold text-gray-500 uppercase">Categoría</Label>
                                    <Select value={newProductForm.categoryId} onValueChange={v => setNewProductForm({ ...newProductForm, categoryId: v })}>
                                        <SelectTrigger className="bg-gray-50 border-gray-200">
                                            <SelectValue placeholder="Seleccionar..." />
                                        </SelectTrigger>
                                        <SelectContent className="bg-white border-gray-200">
                                            <SelectItem value="-1">Sin categoría</SelectItem>
                                            {categories.map((cat: any) => (
                                                <SelectItem key={cat.id} value={cat.id.toString()}>{cat.name}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-1.5">
                                    <Label className="text-xs font-bold text-gray-500 uppercase">Proveedor</Label>
                                    <Select value={newProductForm.vendorId} onValueChange={v => setNewProductForm({ ...newProductForm, vendorId: v })}>
                                        <SelectTrigger className="bg-gray-50 border-gray-200">
                                            <SelectValue placeholder="Seleccionar..." />
                                        </SelectTrigger>
                                        <SelectContent className="bg-white border-gray-200">
                                            <SelectItem value="-1">Sin proveedor</SelectItem>
                                            {vendors.map((v: any) => (
                                                <SelectItem key={v.id} value={v.id.toString()}>{v.name}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>
                            <div className="space-y-1.5">
                                <Label className="text-xs font-bold text-gray-500 uppercase">Detalles</Label>
                                <Textarea
                                    value={newProductForm.details}
                                    onChange={e => setNewProductForm({ ...newProductForm, details: e.target.value })}
                                    placeholder="Características, peso, unidades..."
                                    rows={3}
                                    className="bg-gray-50 border-gray-200"
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label className="text-xs font-bold text-gray-500 uppercase">Estado</Label>
                                <Select
                                    value={newProductForm.status.toString()}
                                    onValueChange={v => setNewProductForm({ ...newProductForm, status: Number.parseInt(v) })}
                                >
                                    <SelectTrigger className="bg-gray-50 border-gray-200">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent className="bg-white border-gray-200">
                                        <SelectItem value="1">Activo</SelectItem>
                                        <SelectItem value="0">Inactivo</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                        <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
                            <Button variant="outline" onClick={() => setNewProductOpen(false)} className="text-gray-600">
                                Cancelar
                            </Button>
                            <Button
                                onClick={handleCreateProduct}
                                disabled={creatingProduct || !newProductForm.productName.trim()}
                                className="bg-primary hover:bg-primary/90 text-white font-bold"
                            >
                                {creatingProduct ? (
                                    <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Creando...</>
                                ) : (
                                    <><CheckCircle className="w-4 h-4 mr-2" /> Crear Producto</>
                                )}
                            </Button>
                        </div>
                    </DialogContent>
                </Dialog>
            </main>
        </div>
    )
}
