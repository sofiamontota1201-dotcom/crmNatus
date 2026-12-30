"use client"

import { useState, useEffect, useMemo, useRef } from "react"
import { Navigation } from "@/components/navigation"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog"
import { supabase } from "@/lib/supabase"
import { SellsRepository } from "@/lib/repositories/sellsRepository"
import { StocksRepository } from "@/lib/repositories/stocksRepository"
import { CustomersRepository } from "@/lib/repositories/customersRepository"
import { Search, ShoppingBag, User, Calendar, DollarSign, ChevronRight, Package, Receipt, ArrowUpDown, FileDown, CheckCircle, CheckCircle2, XCircle, Trash2, Percent, Plus, Minus, ShoppingCart, X } from "lucide-react"
import { motion, AnimatePresence } from "framer-motion"
import { cn } from "@/lib/utils"
import { parseLocalDate, todayLocalISO } from "@/lib/utils/date"
import { isNumericCodeName, normalizeSearch } from "@/lib/utils/product"
import { useToast } from "@/hooks/use-toast"
import { useDebounce } from "@/hooks/use-debounce"
import { BILLING_INFO, ReceiptPrint, type ReceiptPrintHandle, type ReceiptData } from "@/components/print/receipt-print"

interface CartItem {
    stockId: string
    productName: string
    productCode: string
    quantity: number
    price: number
    availableStock: number
    discountPercent: number
    total: number
}

export default function SalesHistoryPage() {
    const [sales, setSales] = useState<any[]>([])
    const [loading, setLoading] = useState(true)
    const [searchTerm, setSearchTerm] = useState("")
    const debouncedSearch = useDebounce(searchTerm, 300)
    const [selectedDate, setSelectedDate] = useState(() => todayLocalISO())
    const [dateRange, setDateRange] = useState<{ start: string; end: string }>({ start: todayLocalISO(), end: todayLocalISO() })
    const [dateFilter, setDateFilter] = useState<"today" | "week" | "month" | "year" | "custom">("today")
    const [selectedSale, setSelectedSale] = useState<any>(null)
    const [loadingDetails, setLoadingDetails] = useState(false)

    const { toast } = useToast()
    const sellsRepository = new SellsRepository(supabase)
    const stocksRepository = new StocksRepository(supabase)
    const customersRepository = new CustomersRepository(supabase)
    const [updating, setUpdating] = useState(false)
    const [discounts, setDiscounts] = useState<Record<number, number>>({})
    const [globalDiscount, setGlobalDiscount] = useState("")
    const [receipt, setReceipt] = useState<ReceiptData | null>(null)
    const receiptRef = useRef<ReceiptPrintHandle>(null)

    // --- NUEVA VENTA RETROACTIVA ---
    const [newSaleOpen, setNewSaleOpen] = useState(false)
    const [stocks, setStocks] = useState<any[]>([])
    const [customers, setCustomers] = useState<any[]>([])
    const [newSaleClientId, setNewSaleClientId] = useState("")
    const [newSaleItems, setNewSaleItems] = useState<CartItem[]>([])
    const [newSalePaymentMethod, setNewSalePaymentMethod] = useState("0")
    const [catalogSearch, setCatalogSearch] = useState("")
    const debouncedCatalogSearch = useDebounce(catalogSearch, 300)
    const [processingSale, setProcessingSale] = useState(false)
    const [visibleCount, setVisibleCount] = useState(100)

    useEffect(() => {
        setVisibleCount(100)
        fetchSales()
    }, [dateFilter, dateRange])

    const fetchSales = async (range?: { start: string; end: string }) => {
        setLoading(true)
        try {
            const r = range ?? getDateRange()
            // Filtrar por fecha EN LA DB: solo se traen las ventas del rango visible
            const data = await sellsRepository.list({ from: r.start, to: r.end })
            // Las que siguen en "ventas del día" todavía no hacen parte del historial
            setSales(data.filter(sale => sale.paymentStatus !== 2))
        } catch (error) {
            console.error(error)
        } finally {
            setLoading(false)
        }
    }

    const fetchCatalogData = async () => {
        try {
            const [stocksData, customersData] = await Promise.all([
                stocksRepository.listWithRelations(),
                customersRepository.list(),
            ])
            setStocks(stocksData.filter((s: any) => (s.currentQuantity ?? 0) > 0 && s.status === 1))
            setCustomers(customersData)
        } catch (error) {
            console.error("Error loading catalog:", error)
        }
    }

    const openNewSaleModal = () => {
        fetchCatalogData()
        setNewSaleItems([])
        setNewSaleClientId("")
        setNewSalePaymentMethod("0")
        setCatalogSearch("")
        setSelectedDate(getDateRange().start)
        setNewSaleOpen(true)
    }

    const addProductToCart = (stock: any, priceLevel: 1 | 2 | 3 = 1) => {
        const existingIndex = newSaleItems.findIndex(item => item.stockId === stock.id.toString())
        
        let selectedPrice = stock.sellingPrice || stock.buyingPrice || 0
        if (priceLevel === 2) selectedPrice = stock.sellingPrice2 || stock.sellingPrice || stock.buyingPrice || 0
        if (priceLevel === 3) selectedPrice = stock.sellingPrice3 || stock.sellingPrice || stock.buyingPrice || 0
        
        if (existingIndex >= 0) {
            const newItems = [...newSaleItems]
            if (newItems[existingIndex].quantity + 1 > newItems[existingIndex].availableStock) {
                toast({ title: "Stock Máximo", description: "No hay más unidades disponibles", variant: "destructive" })
                return
            }
            newItems[existingIndex].quantity += 1
            newItems[existingIndex].total = newItems[existingIndex].price * newItems[existingIndex].quantity
            setNewSaleItems(newItems)
        } else {
            const newItem: CartItem = {
                stockId: stock.id.toString(),
                productName: stock.products?.productName || "Producto",
                productCode: stock.productCode || "REF",
                quantity: 1,
                price: selectedPrice,
                availableStock: stock.currentQuantity || 0,
                discountPercent: 0,
                total: selectedPrice,
            }
            setNewSaleItems([...newSaleItems, newItem])
        }
    }

    const updateCartItemQty = (stockId: string, delta: number) => {
        setNewSaleItems(prev => prev.map(item => {
            if (item.stockId !== stockId) return item
            const newQty = item.quantity + delta
            if (newQty <= 0) return item
            if (newQty > item.availableStock) {
                toast({ title: "Stock Máximo", description: "No hay más unidades disponibles", variant: "destructive" })
                return item
            }
            return { ...item, quantity: newQty, total: item.price * newQty }
        }))
    }

    const updateCartItemPrice = (stockId: string, newPrice: number) => {
        const validPrice = Math.max(0, newPrice)
        setNewSaleItems(prev => prev.map(item =>
            item.stockId !== stockId ? item : { ...item, price: validPrice, total: validPrice * item.quantity }
        ))
    }

    const removeCartItem = (stockId: string) => {
        setNewSaleItems(prev => prev.filter(item => item.stockId !== stockId))
    }

    const newSaleSubtotal = newSaleItems.reduce((sum, item) => sum + (item.price * item.quantity), 0)
    const newSaleTotal = newSaleItems.reduce((sum, item) => sum + item.total, 0)

    const confirmNewSale = async () => {
        if (newSaleItems.length === 0) {
            toast({ title: "Carrito vacío", description: "Agrega productos", variant: "destructive" })
            return
        }
        if (!newSaleClientId) {
            toast({ title: "Cliente requerido", description: "Selecciona un cliente", variant: "destructive" })
            return
        }
        // Validar stock de todos los productos ANTES de crear la venta
        for (const item of newSaleItems) {
            const stock = stocks.find((s: any) => s.id.toString() === item.stockId)
            if (!stock) {
                toast({ title: "Producto no disponible", description: `"${item.productName}" ya no tiene stock. Elimínalo del carrito.`, variant: "destructive" })
                return
            }
            if ((stock.currentQuantity ?? 0) < item.quantity) {
                toast({ title: "Stock insuficiente", description: `"${item.productName}" solo tiene ${stock.currentQuantity} unidades.`, variant: "destructive" })
                return
            }
        }
        setProcessingSale(true)
        try {
            const sellData = {
                customerId: Number.parseInt(newSaleClientId),
                branchId: 1,
                totalAmount: newSaleTotal,
                paidAmount: newSaleTotal,
                sellDate: selectedDate,
                discountAmount: 0,
                paymentMethod: Number.parseInt(newSalePaymentMethod),
                paymentStatus: 0,
            }
            const sell = await sellsRepository.create(sellData as any)

            try {
                const details = newSaleItems.map(item => {
                    const stock = stocks.find((s: any) => s.id.toString() === item.stockId)
                    if (!stock) throw new Error(`Producto sin stock: ${item.productName}`)
                    return {
                        stockId: Number(item.stockId),
                        sellId: sell.id,
                        soldQuantity: item.quantity,
                        buyPrice: stock.buyingPrice || 0,
                        soldPrice: item.price,
                        totalBuyPrice: (stock.buyingPrice || 0) * item.quantity,
                        totalSoldPrice: item.total,
                        discount: 0,
                        discountType: 2,
                        discountAmount: 0,
                    }
                })

                const stockUpdates = newSaleItems.map(item => {
                    const stock = stocks.find((s: any) => s.id.toString() === item.stockId)
                    return { id: stock.id, currentQuantity: stock.currentQuantity - item.quantity }
                })

                await Promise.all([
                    sellsRepository.createDetailsBatch(details as any),
                    stocksRepository.batchUpdateQuantities(stockUpdates),
                ]).catch(async (e) => {
                    await sellsRepository.remove(sell.id)
                    throw e
                })
            } catch (e) {
                await sellsRepository.remove(sell.id)
                throw e
            }

            toast({ title: "Venta Creada", description: `Venta #${sell.id} creada para el ${selectedDate}` })
            setNewSaleOpen(false)
            fetchSales()
            const updatedStocks = await stocksRepository.listWithRelations()
            setStocks(updatedStocks.filter((s: any) => (s.currentQuantity ?? 0) > 0 && s.status === 1))
        } catch (error) {
            console.error(error)
            toast({ title: "Error", description: "No se pudo crear la venta", variant: "destructive" })
        } finally {
            setProcessingSale(false)
        }
    }

    const handleViewDetails = async (saleId: number) => {
        setLoadingDetails(true)
        try {
            const detailedSale = await sellsRepository.getWithDetails(saleId)
            setSelectedSale(detailedSale)
            if (detailedSale.paymentStatus === 0) {
                const map: Record<number, number> = {}
                for (const d of detailedSale.details || []) {
                    if (d.id) map[d.id] = d.discount || 0
                }
                setDiscounts(map)
                setGlobalDiscount("")
            }
        } catch (error) {
            console.error(error)
        } finally {
            setLoadingDetails(false)
        }
    }

    const handleMarkAsPaid = async (sale: any) => {
        if (!sale || sale.paymentStatus !== 0) return

        setUpdating(true)
        try {
            // 1. Convert quote to paid invoice
            await sellsRepository.update(sale.id, { paymentStatus: 1 })

            // 2. Adjust Stock (Quotes didn't subtract it)
            for (const detail of sale.details || []) {
                if (!detail.stockId || !detail.soldQuantity) continue

                try {
                    const currentStock = await stocksRepository.getById(detail.stockId)
                    if (currentStock) {
                        const newQty = (currentStock.currentQuantity || 0) - detail.soldQuantity
                        await stocksRepository.update(detail.stockId, { currentQuantity: newQty } as any)
                    }
                } catch (stockErr) {
                    console.error("Error updating stock for item:", detail.stockId, stockErr)
                }
            }

            toast({
                title: "✓ Pago Procesado",
                description: `La cotización #${sale.id} ha sido convertida en factura de pago y el inventario actualizado.`,
            })

            // 3. Refresh and close
            fetchSales()
            setSelectedSale(null)
        } catch (error) {
            console.error(error)
            toast({
                title: "Error",
                description: "No se pudo procesar el pago de la cotización.",
                variant: "destructive",
            })
        } finally {
            setUpdating(false)
        }
    }

    const handleDeleteSale = async (saleId: number) => {
        if (!confirm("¿Estás seguro de que deseas eliminar permanentemente esta cotización?")) return

        setUpdating(true)
        try {
            await sellsRepository.remove(saleId)
            toast({
                title: "Cotización Eliminada",
                description: "El registro ha sido borrado del sistema.",
            })
            fetchSales()
            setSelectedSale(null)
        } catch (error) {
            console.error(error)
            toast({
                title: "Error",
                description: "No se pudo eliminar la cotización. Es posible que tenga registros asociados.",
                variant: "destructive",
            })
        } finally {
            setUpdating(false)
        }
    }

    // --- RETIRAR (DEVOLUCIÓN) ---
    const handleRetirar = async (sale: any) => {
        if (!confirm(`¿Retirar (devolver) la venta #${sale.id}? Se revertirá el stock y se anulará.`)) return

        setUpdating(true)
        try {
            // 1. Revertir stock por cada detalle
            const detailedSale = await sellsRepository.getWithDetails(sale.id)
            for (const detail of detailedSale.details || []) {
                if (!detail.stockId || !detail.soldQuantity) continue
                try {
                    const currentStock = await stocksRepository.getById(detail.stockId)
                    if (currentStock) {
                        const newQty = (currentStock.currentQuantity || 0) + detail.soldQuantity
                        await stocksRepository.update(detail.stockId, { currentQuantity: newQty } as any)
                    }
                } catch (stockErr) {
                    console.error("Error reverting stock:", detail.stockId, stockErr)
                }
            }

            // 2. Marcar como anulada (paymentStatus=3)
            await sellsRepository.update(sale.id, { paymentStatus: 3 } as any)

            toast({
                title: "Venta Retirada",
                description: `La venta #${sale.id} ha sido devuelta. Stock revertido.`,
            })

            fetchSales()
            setSelectedSale(null)
        } catch (error) {
            console.error(error)
            toast({
                title: "Error",
                description: "No se pudo procesar la devolución.",
                variant: "destructive",
            })
        } finally {
            setUpdating(false)
        }
    }

    // --- CERRAR CAJA ---
    const handleCerrarCaja = async () => {
        const pendingSales = pendingSalesForDate

        if (pendingSales.length === 0) {
            toast({ title: "Sin ventas pendientes", description: `No hay ventas express pendientes para el ${selectedDate}.` })
            return
        }

        const dateFormatted = new Date(selectedDate + 'T00:00:00').toLocaleDateString('es-CO')
        if (!confirm(`¿Cerrar caja del ${dateFormatted}? Se facturarán ${pendingSales.length} ventas pendientes (total: $${pendingTotal.toLocaleString()})`)) return

        setUpdating(true)
        try {
            // 1. Load details for all pending sales
            const salesWithDetails = await Promise.all(
                pendingSales.map(async (sale: any) => {
                    const detailed = await sellsRepository.getWithDetails(sale.id)
                    return detailed
                })
            )

            // 2. Mark all as paid (paymentStatus=1)
            for (const sale of pendingSales) {
                await sellsRepository.update(sale.id, { paymentStatus: 1 } as any)
            }

            // 3. Generate consolidated PDF with product details
            const jsPDFMod = await import('jspdf')
            const jsPDF = jsPDFMod.default
            const autoTableMod = await import('jspdf-autotable')
            const autoTable = autoTableMod.default
            const doc = new jsPDF('l', 'mm', 'a4')
            const GREEN = [34, 139, 34] as [number, number, number]

            // Header
            doc.setFillColor(...GREEN)
            doc.rect(0, 0, 297, 40, 'F')
            doc.setTextColor(255, 255, 255)
            doc.setFontSize(18)
            doc.setFont('helvetica', 'bold')
            doc.text('FACTURA DE VENTAS - CIERRE DE CAJA', 148.5, 15, { align: 'center' })
            doc.setFontSize(11)
            doc.text(`ID: CAJA-${selectedDate}`, 148.5, 25, { align: 'center' })
            doc.setFontSize(9)
            doc.text(`Fecha: ${dateFormatted} | Ventas consolidadas: ${pendingSales.length}`, 148.5, 33, { align: 'center' })

            // Collect ALL products from ALL sales
            const allProducts: any[] = []
            for (const sale of salesWithDetails) {
                for (const detail of sale.details || []) {
                    allProducts.push({
                        productName: detail.stock?.product?.productName || 'Producto',
                        productCode: 'REF',
                        quantity: detail.soldQuantity || 0,
                        unitPrice: detail.soldPrice || 0,
                        total: detail.totalSoldPrice || 0,
                        saleId: sale.id,
                    })
                }
            }

            // Products table
            doc.setTextColor(40, 40, 40)
            autoTable(doc, {
                head: [['# Venta', 'Producto', 'Cant.', 'P. Unitario', 'Total']],
                body: allProducts.map((p, i) => [
                    `#${p.saleId}`,
                    p.productName,
                    p.quantity.toString(),
                    `$${p.unitPrice.toLocaleString()}`,
                    `$${p.total.toLocaleString()}`
                ]),
                startY: 48,
                styles: { fontSize: 9, cellPadding: 4 },
                headStyles: { fillColor: GREEN, textColor: 255, fontStyle: 'bold' },
                alternateRowStyles: { fillColor: [245, 250, 245] },
                columnStyles: {
                    1: { halign: 'left' },
                    2: { halign: 'center' },
                    3: { halign: 'right' },
                    4: { halign: 'right' },
                },
            })

            // Summary table
            const summaryStartY = (doc as any).lastAutoTable.finalY + 8
            autoTable(doc, {
                head: [['Resumen de Ventas', 'Cliente', 'Método Pago', 'Total']],
                body: pendingSales.map((sale: any) => [
                    `#${sale.id}`,
                    sale.customers?.customerName || 'Consumidor Final',
                    sale.paymentMethod === 0 ? 'Efectivo' : sale.paymentMethod === 1 ? 'Tarjeta' : 'Transferencia',
                    `$${sale.totalAmount.toLocaleString()}`
                ]),
                startY: summaryStartY,
                styles: { fontSize: 9, cellPadding: 3 },
                headStyles: { fillColor: [80, 80, 80], textColor: 255, fontStyle: 'bold' },
                alternateRowStyles: { fillColor: [248, 248, 248] },
                columnStyles: {
                    1: { halign: 'left' },
                    2: { halign: 'center' },
                    3: { halign: 'right' },
                },
            })

            // Total
            const lastY = (doc as any).lastAutoTable.finalY + 10
            doc.setFontSize(14)
            doc.setFont('helvetica', 'bold')
            doc.text(`TOTAL CAJA: $${pendingTotal.toLocaleString()}`, 283, lastY, { align: 'right' })

            doc.save(`CAJA-${selectedDate}.pdf`)

            toast({
                title: "✓ Caja Cerrada",
                description: `${pendingSales.length} ventas facturadas. Total: $${pendingTotal.toLocaleString()}`,
            })

            fetchSales()
        } catch (error) {
            console.error(error)
            toast({
                title: "Error",
                description: "No se pudo cerrar la caja.",
                variant: "destructive",
            })
        } finally {
            setUpdating(false)
        }
    }

    // --- DATE RANGE HELPERS ---
    const toLocalISO = (d: Date) => {
        const year = d.getFullYear()
        const month = String(d.getMonth() + 1).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        return `${year}-${month}-${day}`
    }

    const getDateRange = (): { start: string; end: string } => {
        const now = new Date()
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

        switch (dateFilter) {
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
                return dateRange
            default:
                return { start: toLocalISO(today), end: toLocalISO(today) }
        }
    }

    const activeRange = useMemo(() => getDateRange(), [dateFilter, dateRange])

    const saleDateOf = (sale: any): string => {
        const rawDate = sale.sellDate || sale.createdAt
        return typeof rawDate === 'string' ? rawDate.split('T')[0] : new Date(rawDate).toLocaleDateString('en-CA')
    }

    const filteredSales = useMemo(() => sales.filter(sale => {
        const saleDate = saleDateOf(sale)
        const matchesDate = saleDate >= activeRange.start && saleDate <= activeRange.end
        const term = normalizeSearch(debouncedSearch)
        const matchesSearch = !term ||
            normalizeSearch(sale.customers?.customerName || "Consumidor Final").includes(term) ||
            String(sale.id).includes(term)
        return matchesDate && matchesSearch
    }), [sales, activeRange, debouncedSearch])

    const pendingSalesForDate = useMemo(() => sales.filter(s => {
        const saleDate = saleDateOf(s)
        return s.paymentStatus === 0 &&
            s.paymentStatus !== 3 &&
            saleDate >= activeRange.start && saleDate <= activeRange.end
    }), [sales, activeRange])

    const pendingTotal = useMemo(() => pendingSalesForDate.reduce((sum: number, s: any) => sum + (s.totalAmount || 0), 0), [pendingSalesForDate])

    const activeSales = useMemo(() => filteredSales.filter((s: any) => s.paymentStatus !== 3), [filteredSales])
    const dailyTotal = useMemo(() => activeSales.reduce((sum: number, s: any) => sum + (s.totalAmount || 0), 0), [activeSales])
    const dailyCount = activeSales.length

    // Búsqueda en servidor para el catálogo: cubre todo el inventario, no solo los 500 iniciales
    const [remoteCatalogStocks, setRemoteCatalogStocks] = useState<any[]>([])
    useEffect(() => {
        const term = normalizeSearch(debouncedCatalogSearch)
        if (term.length < 2) {
            setRemoteCatalogStocks([])
            return
        }
        let cancelled = false
        stocksRepository.search(term)
            .then((results) => { if (!cancelled) setRemoteCatalogStocks(results) })
            .catch(() => { })
        return () => { cancelled = true }
    }, [debouncedCatalogSearch])

    const catalogStocks = useMemo(() => {
        const pool = remoteCatalogStocks.length === 0
            ? stocks
            : (() => {
                const seen = new Set(remoteCatalogStocks.map((s: any) => s.id))
                return [...remoteCatalogStocks, ...stocks.filter((s: any) => !seen.has(s.id))]
            })()
        const term = normalizeSearch(debouncedCatalogSearch)
        return pool.filter((s: any) => {
            if (!term) return !isNumericCodeName(s.products?.productName)
            return (normalizeSearch(s.products?.productName).includes(term) ||
                normalizeSearch(s.productCode).includes(term)) && !isNumericCodeName(s.products?.productName)
        })
    }, [stocks, remoteCatalogStocks, debouncedCatalogSearch])

    const isQuote = selectedSale?.paymentStatus === 0

    const quoteCalculations = useMemo(() => {
        if (!selectedSale?.details || selectedSale.details.length === 0) return null
        const lines = selectedSale.details.map((d: any) => {
            const sub = (d.soldPrice ?? 0) * (d.soldQuantity ?? 0)
            const pct = Math.max(0, Math.min(100, discounts[d.id] ?? d.discount ?? 0))
            const lineDiscount = Math.round(sub * (pct / 100))
            const lineTotal = Math.round(sub - lineDiscount)
            return { id: d.id, sub, pct, lineDiscount, lineTotal }
        })
        const subtotalSinDesc = lines.reduce((acc: number, l: any) => acc + l.sub, 0)
        const totalDiscount = lines.reduce((acc: number, l: any) => acc + l.lineDiscount, 0)
        const subtotalConDesc = subtotalSinDesc - totalDiscount
        const total = subtotalConDesc
        return { lines, subtotalSinDesc, totalDiscount, subtotalConDesc, total }
    }, [selectedSale, discounts])

    const handleDiscountChange = (detailId: number, value: string) => {
        if (value === "") {
            setDiscounts(prev => ({ ...prev, [detailId]: 0 }))
            return
        }
        const num = parseFloat(value)
        if (isNaN(num)) return
        const clamped = Math.max(0, Math.min(100, num))
        setDiscounts(prev => ({ ...prev, [detailId]: clamped }))
    }

    const handleApplyGlobalDiscount = (value: string) => {
        setGlobalDiscount(value)
        const num = value === "" ? 0 : parseFloat(value)
        if (value !== "" && isNaN(num)) return
        const clamped = Math.max(0, Math.min(100, num))
        const newMap: Record<number, number> = {}
        for (const d of selectedSale?.details || []) {
            if (d.id) newMap[d.id] = clamped
        }
        setDiscounts(newMap)
    }

    const handleSaveDiscounts = async () => {
        if (!selectedSale || !quoteCalculations || !isQuote) return
        setUpdating(true)
        try {
            for (const line of quoteCalculations.lines) {
                if (!line.id) continue
                await sellsRepository.updateDetail(line.id, {
                    discount: line.pct,
                    discountType: 2,
                    discountAmount: line.lineDiscount,
                    totalSoldPrice: line.lineTotal,
                })
            }
            await sellsRepository.update(selectedSale.id, {
                discountAmount: quoteCalculations.totalDiscount,
                totalAmount: quoteCalculations.total,
            })

            toast({
                title: "Descuento Aplicado",
                description: `La cotización #${selectedSale.id} fue actualizada con los descuentos.`,
            })

            fetchSales()
            await handleViewDetails(selectedSale.id)
        } catch (error) {
            console.error(error)
            toast({
                title: "Error",
                description: "No se pudieron guardar los descuentos de la cotización.",
                variant: "destructive",
            })
        } finally {
            setUpdating(false)
        }
    }

    const getPaymentMethodName = (id: number) => {
        const methods = ["Efectivo", "Tarjeta", "Transferencia"]
        return methods[id] || "Otro"
    }

    // --- ELIMINAR PRODUCTO DE FACTURA ---
    const handleRemoveDetail = async (detail: any) => {
        if (!selectedSale) return
        if (!confirm(`¿Eliminar "${detail.stock?.product?.productName || 'Producto'}" de la factura #${selectedSale.id}?`)) return

        setUpdating(true)
        try {
            // 1. Revertir stock
            if (detail.stockId && detail.soldQuantity) {
                try {
                    const currentStock = await stocksRepository.getById(detail.stockId)
                    if (currentStock) {
                        const newQty = (currentStock.currentQuantity || 0) + detail.soldQuantity
                        await stocksRepository.update(detail.stockId, { currentQuantity: newQty } as any)
                    }
                } catch (stockErr) {
                    console.error("Error reverting stock:", detail.stockId, stockErr)
                }
            }

            // 2. Eliminar el detalle
            await sellsRepository.removeDetail(detail.id)

            // 3. Recalcular total de la venta
            const newDetails = (selectedSale.details || []).filter((d: any) => d.id !== detail.id)
            const newTotal = newDetails.reduce((sum: number, d: any) => sum + (d.totalSoldPrice || (d.soldQuantity * d.soldPrice) || 0), 0)
            const newDiscount = newDetails.reduce((sum: number, d: any) => sum + (d.discountAmount || 0), 0)
            await sellsRepository.update(selectedSale.id, {
                totalAmount: newTotal,
                discountAmount: newDiscount,
            })

            // 4. Actualizar estado local
            setSelectedSale((prev: any) => ({
                ...prev,
                details: newDetails,
                totalAmount: newTotal,
                discountAmount: newDiscount,
            }))

            toast({
                title: "Producto Eliminado",
                description: `"${detail.stock?.product?.productName || 'Producto'}" fue removido de la factura.`,
            })

            fetchSales()
        } catch (error) {
            console.error(error)
            toast({
                title: "Error",
                description: "No se pudo eliminar el producto de la factura.",
                variant: "destructive",
            })
        } finally {
            setUpdating(false)
        }
    }

    // --- TIQUETE TÉRMICO ---
    const printReceipt = async (sale: any) => {
        const { data: { session } } = await supabase.auth.getSession()
        const meta = session?.user?.user_metadata
        const customer = sales.find(s => s.id === sale.id)?.customers
        setReceipt({
            receiptNumber: String(sale.id),
            customerName: sale.customers?.customerName || "Consumidor Final",
            customerDocument: customer?.cedula || "222222222222",
            date: sale.createdAt,
            items: (sale.details || []).map((d: any) => ({
                id: d.id,
                code: d.stock?.productCode || "",
                name: d.stock?.product?.productName || "Producto",
                quantity: d.soldQuantity,
                unitPrice: d.soldPrice || 0,
                total: d.totalSoldPrice || 0,
            })),
            total: sale.totalAmount,
            paymentMethod: getPaymentMethodName(sale.paymentMethod),
            discount: sale.discountAmount > 0 ? sale.discountAmount : undefined,
            cashier: meta?.full_name || meta?.name,
        })
        receiptRef.current?.print()
    }

    // --- PDF GENERATION HELPERS ---

    const numberToWordsES = (number: number): string => {
        const units = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
        const teens = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
        const tens = ['', '', 'VEINTE', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
        const hundreds = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

        const convertGroup = (n: number): string => {
            if (n === 100) return 'CIEN';
            let str = '';
            const h = Math.floor(n / 100);
            const t = Math.floor((n % 100) / 10);
            const u = n % 10;

            if (h > 0) str += hundreds[h] + ' ';

            if (t === 1) {
                str += teens[u] + ' ';
            } else {
                if (t > 1) str += tens[t] + ' ';
                if (t > 1 && u > 0) str += 'Y ';
                if (t !== 1 && u > 0) str += units[u] + ' ';
            }
            return str.trim();
        };

        if (number === 0) return 'CERO PESOS';

        let str = '';
        const millions = Math.floor(number / 1000000);
        const remainderMillion = number % 1000000;
        const thousands = Math.floor(remainderMillion / 1000);
        const remainder = remainderMillion % 1000;

        if (millions > 0) {
            if (millions === 1) str += 'UN MILLON ';
            else str += convertGroup(millions) + ' MILLONES ';
        }

        if (thousands > 0) {
            if (thousands === 1) str += 'MIL ';
            else str += convertGroup(thousands) + ' MIL ';
        }

        if (remainder > 0) {
            str += convertGroup(remainder);
        }

        return str.trim() + ' PESOS COLOMBIANOS';
    };

    const exportInvoicePDF = async (sale: any) => {
        try {
            if (!sale) return
            const [jsPDFMod, autoTableMod] = await Promise.all([
                import('jspdf'),
                import('jspdf-autotable')
            ])
            const jsPDF = jsPDFMod.default
            const autoTable = autoTableMod.default
            const doc = new jsPDF('l', 'mm', 'a4') // Landscape

            const PURPLE = [34, 139, 34] as [number, number, number]; // Verde GGL

            // --- HEADER ---
            // Company Info (Top Center/Right)
            doc.setFontSize(18);
            doc.setTextColor(...PURPLE);
            doc.text(sale.paymentStatus === 0 ? "COTIZACIÓN DE VENTA" : BILLING_INFO.businessName, 14, 15);

            doc.setFont("helvetica", "normal");
            doc.setFontSize(8);
            doc.setTextColor(80, 80, 80);
            doc.text(`${BILLING_INFO.owner} · NIT ${BILLING_INFO.nit} · ${BILLING_INFO.address}, ${BILLING_INFO.city}`, 14, 18.5);
            doc.setFontSize(9);
            doc.setTextColor(0, 0, 0);

            // Top Bar
            doc.setDrawColor(...PURPLE);
            doc.setLineWidth(1);
            doc.line(14, 20, 283, 20);

            let yPos = 25;

            // --- CUSTOMER & ORDER INFO GRID ---
            doc.setFontSize(9);
            doc.setTextColor(0, 0, 0);

            // Left Column: Customer Data
            doc.setFont("helvetica", "bold");
            doc.text("Datos del Adquiriente", 14, yPos);
            yPos += 5;

            doc.setFont("helvetica", "bold");
            doc.text("Razón Social:", 14, yPos);
            doc.setFont("helvetica", "normal");
            doc.text((sale.customers?.customerName || "Consumidor Final").toUpperCase(), 40, yPos);
            yPos += 5;

            doc.setFont("helvetica", "bold");
            doc.text("Nit / CC:", 14, yPos);
            doc.setFont("helvetica", "normal");
            doc.text(sale.customers?.id?.toString() || "22222222", 40, yPos);
            yPos += 5;

            doc.setFont("helvetica", "bold");
            doc.text("Teléfono:", 14, yPos);
            doc.setFont("helvetica", "normal");
            doc.text(sale.customers?.phone || "N/A", 40, yPos);
            yPos += 5;

            doc.setFont("helvetica", "bold");
            doc.text("Dirección:", 14, yPos);
            doc.setFont("helvetica", "normal");
            const address = sale.customers?.address || "Dirección no registrada";
            const splitAddress = doc.splitTextToSize(address, 70); // Wrap text
            doc.text(splitAddress, 40, yPos);
            yPos += (splitAddress.length * 4) || 5;

            doc.setFont("helvetica", "bold");
            doc.text("Ciudad:", 14, yPos);
            doc.setFont("helvetica", "normal");
            doc.text((sale.customers?.city || "PALOCABILDO").toUpperCase(), 40, yPos);
            doc.setFont("helvetica", "bold");
            doc.text("País:", 80, yPos);
            doc.setFont("helvetica", "normal");
            doc.text("Colombia", 90, yPos);


            // Center Column: Negotiation
            // Divider
            doc.setDrawColor(200, 200, 200);
            doc.line(110, 23, 110, 60); // Vertical Line

            doc.setFont("helvetica", "bold");
            doc.text("Término de Negociación", 115, 25);
            // Content could go here if available
            doc.text("País Origen", 115, 45);


            // Right Column: Dates & Order Details
            // Divider
            doc.line(160, 23, 160, 60); // Vertical Line

            let rightY = 25;
            doc.setFont("helvetica", "bold");
            doc.text("Fecha Expedición", 165, rightY);
            doc.setFont("helvetica", "normal");
            doc.text(parseLocalDate(sale.sellDate || sale.createdAt).toLocaleDateString(), 230, rightY);
            rightY += 6;

            // Highlighted Date
            const fillColorDate: [number, number, number] = sale.paymentStatus === 0 ? [245, 158, 11] : PURPLE
            doc.setFillColor(...fillColorDate) // Amber if quote
            doc.rect(162, rightY - 4, 120, 6, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFont("helvetica", "bold");
            doc.text(sale.paymentStatus === 0 ? "Vigencia de Cotización" : "Fecha Vencimiento", 165, rightY);
            doc.text(parseLocalDate(sale.sellDate || sale.createdAt).toLocaleDateString(), 230, rightY); // Assuming same day for now
            doc.setTextColor(0, 0, 0);
            rightY += 6;

            doc.setFont("helvetica", "bold");
            doc.text("Días de Vencimiento", 165, rightY);
            rightY += 6;

            doc.text(sale.paymentStatus === 0 ? "Cotización No." : "Pedido No.", 165, rightY);
            doc.setFont("helvetica", "normal");
            doc.text(sale.id.toString(), 200, rightY);
            rightY += 6;

            doc.setFont("helvetica", "bold");
            doc.text("Vendedor", 165, rightY);
            doc.setFont("helvetica", "normal");
            doc.text("SISTEMA", 200, rightY);
            rightY += 6;

            doc.setFont("helvetica", "bold");
            doc.text("Medio de Pago", 165, rightY);
            doc.setFont("helvetica", "normal");
            doc.text(getPaymentMethodName(sale.paymentMethod).toUpperCase(), 200, rightY);
            rightY += 6;

            doc.setFont("helvetica", "bold");
            doc.text("Forma de Pago", 165, rightY);
            doc.setFont("helvetica", "normal");
            doc.text("CONTADO", 200, rightY);


            yPos = Math.max(yPos, 65); // Push down for table

            // --- TABLE ---
            const tableColumn = [
                "Referencia",
                "Descripción",
                "Cant.",
                "U.M.",
                "Precio Unitario",
                "% Desc.",
                "Valor Total"
            ];

            const tableRows = sale.details?.map((d: any) => [
                d.stock?.productCode || "GENERICO",
                d.stock?.product?.productName || "Producto",
                d.soldQuantity,
                "UNID",
                `COP ${Math.round(d.soldPrice || 0).toLocaleString('es-CO')}`,
                `${(d.discount || 0).toFixed(2).replace('.', ',')}`,
                `COP ${Math.round(d.totalSoldPrice || 0).toLocaleString('es-CO')}`
            ]) || [];

            autoTable(doc, {
                head: [tableColumn],
                body: tableRows,
                startY: yPos,
                theme: 'plain',
                headStyles: {
                    fillColor: sale.paymentStatus === 0 ? [245, 158, 11] : PURPLE,
                    textColor: [255, 255, 255],
                    fontStyle: 'bold',
                    halign: 'center',
                    fontSize: 9
                },
                styles: {
                    fontSize: 8,
                    cellPadding: 3,
                    halign: 'center',
                    valign: 'middle',
                    lineColor: [200, 200, 200], // Light grey borders
                    lineWidth: 0.1
                },
                columnStyles: {
                    1: { halign: 'left' }, // Description aligned left
                    4: { halign: 'right' }, // Price
                    6: { halign: 'right' }  // Total
                },
                didDrawPage: (data) => {
                    // yPos = data.cursor?.y || yPos;
                }
            });

            // --- FOOTER SECTION ---
            const lastTable = (doc as any).lastAutoTable;
            yPos = (lastTable ? lastTable.finalY : yPos) + 5;

            // Dashed Line Separator
            doc.setDrawColor(150, 150, 150);
            // @ts-ignore - jsPDF method not in type definitions
            doc.setLineDashPattern([3, 3], 0);
            doc.line(14, yPos, 283, yPos);
            // @ts-ignore - jsPDF method not in type definitions
            doc.setLineDashPattern([], 0); // Reset
            yPos += 5;

            // Left Side: Observations & Words
            const bottomYStart = yPos;

            doc.setFontSize(8);
            doc.setFont("helvetica", "bold");
            doc.text("Cantidad Líneas:", 150, yPos);
            doc.setFont("helvetica", "normal");
            doc.text(String(sale.details?.length || 0), 175, yPos);
            yPos += 10;

            doc.setFont("helvetica", "bold");
            doc.text("OBSERVACIONES:", 14, yPos);
            yPos += 4;
            doc.setFont("helvetica", "normal");
            doc.text(sale.paymentStatus === 0
                ? "APENAS SE REALICE EL PAGO DE LA TOTALIDAD SE REALIZARA EL ENVIO DE LA MERCANCIA."
                : "ANEXO Basado en Ventas del Sistema CRM GGL.", 14, yPos);

            // Amount in Words
            yPos += 10;
            const totalInt = Math.round(sale.totalAmount || 0);
            doc.setFont("helvetica", "bold");
            doc.text("Valor en Letras:", 14, yPos);
            doc.setFont("helvetica", "normal");
            const words = numberToWordsES(totalInt).toUpperCase();
            const splitWords = doc.splitTextToSize(words, 150);
            doc.text(splitWords, 35, yPos);

            // Right Side: Totals Box
            let totalsY = bottomYStart;
            const rightXStart = 200;
            const rightXValue = 260; // Right align anchor
            const lineHeight = 5;

            // Calcular correctamente los totales (sin IVA)
            const descuento = sale.discountAmount || 0;
            const subtotalConDescuento = sale.totalAmount;
            const subtotalSinDescuento = subtotalConDescuento + descuento;

            // List of totals
            const totals = [
                { label: "Subtotal SIN Desc.", value: subtotalSinDescuento },
                { label: "Descuento", value: descuento },
                { label: "Subtotal CON Desc.", value: subtotalConDescuento },
                { label: sale.paymentStatus === 0 ? "Total Cotización" : "Total Factura", value: sale.totalAmount }
            ];

            // Vertical divider
            doc.setDrawColor(200, 200, 200);
            doc.line(195, bottomYStart, 195, bottomYStart + (totals.length * lineHeight) + 15);

            totals.forEach(t => {
                doc.setFont("helvetica", "normal");
                if (t.label === "Total Factura") doc.setFont("helvetica", "bold");

                doc.text(t.label, rightXStart, totalsY);
                doc.text(`COP ${Math.round(t.value).toLocaleString('es-CO')}`, rightXValue, totalsY, { align: "right" });
                totalsY += lineHeight;
            });

            // Final Total Box (Purple)
            totalsY += 2;
            const fillColorTotal: [number, number, number] = sale.paymentStatus === 0 ? [245, 158, 11] : PURPLE
            doc.setFillColor(...fillColorTotal);
            doc.rect(195, totalsY - 4, 95, 12, 'F'); // Full width to right margin
            doc.setTextColor(255, 255, 255);
            doc.setFont("helvetica", "bold");
            doc.setFontSize(10);
            doc.text(sale.paymentStatus === 0 ? "Valor Cotizado:" : "Total:", rightXStart + 2, totalsY + 4);
            doc.text(`COP ${Math.round(sale.totalAmount).toLocaleString('es-CO')}`, rightXValue, totalsY + 4, { align: "right" });


            // Save
            const dStr = parseLocalDate(sale.sellDate || sale.createdAt || new Date());
            const dateStr = `${String(dStr.getDate()).padStart(2, '0')}-${String(dStr.getMonth() + 1).padStart(2, '0')}-${dStr.getFullYear()}`;
            const clientName = (sale.customers?.customerName || "Cliente").replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_\u00C0-\u00FF]/g, '');
            const prefix = sale.paymentStatus === 0 ? "Cotizacion" : "Factura";
            const fileName = `${prefix}_${clientName}_${dateStr}.pdf`;

            const pdfBlob = doc.output('blob');
            const url = URL.createObjectURL(pdfBlob);
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            link.target = "_blank";
            document.body.appendChild(link);
            link.click();

            setTimeout(() => {
                document.body.removeChild(link);
                URL.revokeObjectURL(url);
            }, 1000);

        } catch (error) {
            console.error("PDF EXPORT ERROR:", error)
        }
    }

    return (
        <div className="flex h-screen bg-background overflow-hidden font-sans">
            <Navigation />

            <main className="flex-1 p-4 md:p-8 transition-all duration-300 overflow-y-auto scrollbar-thin">
                {/* Header */}
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
                    <div>
                        <h1 className="text-3xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-gray-800 via-gray-600 to-gray-400 tracking-tight">
                            Historial de Ventas
                        </h1>
                        <p className="text-gray-500 mt-1">Consulta cada compra realizada y el detalle de ítems.</p>
                    </div>
                    <div className="flex items-center gap-3 flex-wrap">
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
                                    onClick={() => setDateFilter(f.key)}
                                    className={cn(
                                        "px-3 py-1.5 rounded-lg text-xs font-bold transition-all",
                                        dateFilter === f.key
                                            ? "bg-white text-primary shadow-sm"
                                            : "text-gray-500 hover:text-gray-700"
                                    )}
                                >
                                    {f.label}
                                </button>
                            ))}
                        </div>

                        {/* Custom Date Range */}
                        {dateFilter === "custom" && (
                            <div className="flex items-center gap-2">
                                <input
                                    type="date"
                                    value={dateRange.start}
                                    onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))}
                                    className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs font-medium text-gray-800 focus:ring-2 focus:ring-primary/40 focus:outline-none"
                                />
                                <span className="text-gray-400 text-xs">a</span>
                                <input
                                    type="date"
                                    value={dateRange.end}
                                    onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))}
                                    className="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-xs font-medium text-gray-800 focus:ring-2 focus:ring-primary/40 focus:outline-none"
                                />
                            </div>
                        )}

                        <Button
                            onClick={openNewSaleModal}
                            variant="outline"
                            className="border-primary text-primary hover:bg-primary hover:text-white font-bold rounded-xl shadow-sm"
                        >
                            <Plus className="w-4 h-4 mr-2" />
                            Nueva Venta
                        </Button>
                        <Button
                            onClick={handleCerrarCaja}
                            disabled={updating || pendingSalesForDate.length === 0}
                            className="bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white font-bold rounded-xl shadow-lg shadow-green-500/25"
                        >
                            {updating ? (
                                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin mr-2" />
                            ) : (
                                <CheckCircle className="w-4 h-4 mr-2" />
                            )}
                            Completar Venta
                        </Button>
                    </div>
                </div>

                {/* Resumen del día */}
                <div className="flex items-center gap-4 mb-6 p-4 bg-white rounded-2xl border border-gray-200 shadow-sm flex-wrap">
                    <div className="flex items-center gap-2">
                        <Package className="w-4 h-4 text-gray-600" />
                        <span className="text-sm font-medium text-gray-600">Facturado hoy: <span className="font-bold text-gray-800">{dailyCount}</span></span>
                    </div>
                    <div className="w-px h-5 bg-gray-200" />
                    <div className="flex items-center gap-2">
                        <DollarSign className="w-4 h-4 text-green-600" />
                        <span className="text-sm font-medium text-gray-600">Total: <span className="font-bold text-green-700">${dailyTotal.toLocaleString()}</span></span>
                    </div>
                    <div className="w-px h-5 bg-gray-200" />
                    <div className="flex items-center gap-2">
                        <Receipt className="w-4 h-4 text-amber-500" />
                        <span className="text-sm font-medium text-gray-600">Pendientes: <span className="font-bold text-amber-600">{pendingSalesForDate.length}</span></span>
                    </div>
                    <div className="w-px h-5 bg-gray-200" />
                    <div className="flex items-center gap-2">
                        <DollarSign className="w-4 h-4 text-amber-400" />
                        <span className="text-sm font-medium text-gray-600">Pendiente: <span className="font-bold text-amber-500">${pendingTotal.toLocaleString()}</span></span>
                    </div>
                    <div className="w-px h-5 bg-gray-200" />
                    <div className="flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-gray-400" />
                        <span className="text-sm text-gray-500">
                            {dateFilter === "today" && new Date(dateRange.start + 'T00:00:00').toLocaleDateString('es-CO', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                            {dateFilter === "week" && `Semana: ${new Date(dateRange.start + 'T00:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })} - ${new Date(dateRange.end + 'T00:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })}`}
                            {dateFilter === "month" && new Date(dateRange.start + 'T00:00:00').toLocaleDateString('es-CO', { year: 'numeric', month: 'long' })}
                            {dateFilter === "year" && new Date(dateRange.start + 'T00:00:00').getFullYear().toString()}
                            {dateFilter === "custom" && `${new Date(dateRange.start + 'T00:00:00').toLocaleDateString('es-CO')} - ${new Date(dateRange.end + 'T00:00:00').toLocaleDateString('es-CO')}`}
                        </span>
                    </div>
                </div>

                {/* Filters */}
                <div className="relative mb-8">
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 w-5 h-5" />
                    <Input
                        placeholder="Buscar por ID de factura o nombre de cliente..."
                        className="pl-12 h-14 bg-gray-50 border-gray-200 text-lg rounded-2xl focus:ring-primary/40 block w-full"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                </div>

                {/* Sales List */}
                <div className="grid grid-cols-1 gap-4 pb-20">
                    <AnimatePresence mode="popLayout">
                        {loading ? (
                            [...Array(5)].map((_, i) => (
                                <div key={i} className="h-24 w-full bg-gray-100 rounded-2xl animate-pulse" />
                            ))
                        ) : filteredSales.length > 0 ? (
                            filteredSales.slice(0, visibleCount).map((sale) => (
                                <motion.div
                                    key={sale.id}
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, scale: 0.95 }}
                                    layout
                                >
                                    <Card
                                        className="bg-white border-gray-100 hover:border-primary/30 transition-all cursor-pointer group shadow-sm overflow-hidden"
                                        onClick={() => handleViewDetails(sale.id)}
                                    >
                                        <CardContent className="p-0">
                                            <div className="flex flex-col md:flex-row md:items-center p-6 gap-6">
                                                {/* Status Icon */}
                                                <div className={cn(
                                                    "h-12 w-12 rounded-xl flex items-center justify-center group-hover:scale-110 transition-transform",
                                                    sale.paymentStatus === 3 ? "bg-red-50 text-red-500" :
                                                    sale.paymentStatus === 0 ? "bg-amber-50 text-amber-500" :
                                                    "bg-green-50 text-green-500"
                                                )}>
                                                    {sale.paymentStatus === 3 ? <XCircle className="w-6 h-6" /> :
                                                     sale.paymentStatus === 0 ? <Receipt className="w-6 h-6" /> :
                                                     <ShoppingBag className="w-6 h-6" />}
                                                </div>

                                                {/* Invoice & Date */}
                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-center gap-2 mb-1">
                                                        <h3 className="font-bold text-lg text-gray-800">
                                                            {sale.paymentStatus === 3 ? "Anulada" : sale.paymentStatus === 0 ? "Express" : "Factura"} #{sale.id}
                                                        </h3>
                                                        <Badge variant="outline" className={cn(
                                                            "text-[10px] border-gray-200",
                                                            sale.paymentStatus === 3 ? "text-red-500 border-red-500/20 bg-red-500/5" :
                                                            sale.paymentStatus === 0 ? "text-amber-500 border-amber-500/20 bg-amber-500/5" :
                                                            "text-green-500 border-green-500/20 bg-green-500/5"
                                                        )}>
                                                            {sale.paymentStatus === 3 ? "ANULADA" :
                                                             sale.paymentStatus === 0 ? "EXPRESS PENDIENTE" :
                                                             getPaymentMethodName(sale.paymentMethod)}
                                                        </Badge>
                                                    </div>
                                                    <div className="flex items-center gap-4 text-sm text-gray-500">
                                                        <div className="flex items-center gap-1.5">
                                                            <Calendar className="w-3.5 h-3.5" />
                                                            {parseLocalDate(sale.sellDate || sale.createdAt).toLocaleDateString()}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 truncate">
                                                            <User className="w-3.5 h-3.5" />
                                                            {sale.customers?.customerName || "Consumidor Final"}
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* Amount & Action */}
                                                <div className="flex items-center justify-between md:justify-end gap-8">
                                                    <div className="text-right">
                                                        <span className="text-[10px] text-gray-500 block uppercase tracking-wider">Total Venta</span>
                                                        <span className={cn(
                                                            "text-2xl font-black",
                                                            sale.paymentStatus === 3 ? "text-red-400" : "text-green-600"
                                                        )}>
                                                            ${sale.totalAmount.toLocaleString()}
                                                        </span>
                                                        {sale.paymentStatus === 3 ? (
                                                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider mt-2 bg-red-500/10 text-red-400 border border-red-500/20">
                                                                <XCircle className="w-3.5 h-3.5" />
                                                                Anulada (Retirada)
                                                            </div>
                                                        ) : sale.paymentStatus === 0 ? (
                                                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider mt-2 bg-amber-500/10 text-amber-400 border border-amber-500/20">
                                                                <Receipt className="w-3.5 h-3.5" />
                                                                Express Pendiente
                                                            </div>
                                                        ) : (
                                                            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider mt-2 bg-green-500/10 text-green-400 border border-green-500/20">
                                                                <CheckCircle2 className="w-3.5 h-3.5" />
                                                                Facturada
                                                            </div>
                                                        )}
                                                    </div>
                                                    <ChevronRight className="w-6 h-6 text-gray-400 group-hover:text-primary transition-colors" />
                                                </div>
                                            </div>
                                        </CardContent>
                                    </Card>
                                </motion.div>
                            ))
                        ) : (
                            <div className="text-center py-20">
                                <ShoppingCart className="w-12 h-12 text-gray-300 mx-auto mb-4" />
                                <p className="text-gray-500 mb-4">No hay ventas para esta fecha.</p>
                                <Button
                                    onClick={openNewSaleModal}
                                    className="bg-primary hover:bg-primary/90 text-white font-bold rounded-xl"
                                >
                                    <Plus className="w-4 h-4 mr-2" />
                                    Nueva Venta
                                </Button>
                            </div>
                        )}
                    </AnimatePresence>
                    {!loading && filteredSales.length > visibleCount && (
                        <div className="flex justify-center pb-4">
                            <Button
                                variant="outline"
                                onClick={() => setVisibleCount(prev => prev + 100)}
                                className="rounded-xl border-gray-200 text-gray-700"
                            >
                                Ver más ({filteredSales.length - visibleCount} restantes)
                            </Button>
                        </div>
                    )}
                </div>

                {/* Details Modal */}
                <Dialog open={!!selectedSale} onOpenChange={() => setSelectedSale(null)}>
                    <DialogContent className="bg-white border-gray-200 text-gray-800 max-w-2xl max-h-[85vh] overflow-hidden flex flex-col p-0 gap-0 !bg-white shadow-lg">
                        {selectedSale && (
                            <>
                                <DialogHeader className="p-8 pb-4 border-b border-gray-100">
                                    <div className="flex justify-between items-start">
                                        <div>
                                            {selectedSale.paymentStatus === 3 ? (
                                                <Badge className="mb-2 bg-red-500/20 text-red-500 border-red-500/20">ANULADA (RETIRADA)</Badge>
                                            ) : selectedSale.paymentStatus === 0 ? (
                                                <Badge className="mb-2 bg-amber-500/20 text-amber-500 border-amber-500/20">EXPRESS PENDIENTE</Badge>
                                            ) : (
                                                <Badge className="mb-2 bg-green-500/20 text-green-500 border-green-500/20">VENTA COMPLETADA</Badge>
                                            )}
                                            <DialogTitle className="text-3xl font-black">
                                                {selectedSale.paymentStatus === 3 ? "Anulada" : selectedSale.paymentStatus === 0 ? "Express" : "Factura"} #{selectedSale.id}
                                            </DialogTitle>
                                            <DialogDescription className="text-gray-500 mt-1 flex items-center gap-2">
                                                <Calendar className="w-4 h-4" />
                                                Emitido el {parseLocalDate(selectedSale.sellDate || selectedSale.createdAt).toLocaleDateString()}
                                            </DialogDescription>
                                        </div>
                                        <div className="text-right">
                                            <p className="text-xs text-gray-500 uppercase">Cliente</p>
                                            <p className="text-lg font-bold text-gray-800 leading-tight">{selectedSale.customers?.customerName || "Consumidor Final"}</p>
                                            <p className="text-sm text-gray-500">{selectedSale.customers?.phone || "Sin teléfono"}</p>
                                        </div>
                                    </div>
                                </DialogHeader>

                                <div className="flex-1 overflow-y-auto p-8 pt-6 space-y-6 scrollbar-thin">
                                    {/* Items Table */}
                                    <div className="space-y-4">
                                        <h4 className="text-sm font-bold text-gray-500 uppercase tracking-widest flex items-center gap-2">
                                            <Package className="w-4 h-4 text-primary" />
                                            Productos Comprados
                                        </h4>

                                        <div className="bg-gray-50 border border-gray-100 rounded-2xl overflow-hidden">

                                            {/* ── DESKTOP TABLE (md+) ── */}
                                            <table className="hidden md:table w-full text-sm">
                                                <thead>
                                                    <tr className="border-b border-gray-100 bg-gray-50">
                                                        <th className="p-3 text-left text-[10px] font-bold text-gray-500 uppercase tracking-wider w-[40%]">Producto</th>
                                                        <th className="p-3 text-center text-[10px] font-bold text-gray-500 uppercase tracking-wider w-[10%]">Cant.</th>
                                                        <th className="p-3 text-right text-[10px] font-bold text-gray-500 uppercase tracking-wider w-[15%]">Precio Unit.</th>
                                                        {isQuote && (
                                                            <th className="p-3 text-center text-[10px] font-bold text-amber-500 uppercase tracking-wider w-[12%]">% Desc.</th>
                                                        )}
                                                        <th className="p-3 text-right text-[10px] font-bold text-gray-500 uppercase tracking-wider w-[23%]">Subtotal</th>
                                                        {(selectedSale.paymentStatus === 0 || selectedSale.paymentStatus === 1) && (
                                                            <th className="p-3 text-center text-[10px] font-bold text-red-400 uppercase tracking-wider w-[5%]"></th>
                                                        )}
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-gray-100">
                                                    {selectedSale.details?.map((detail: any, idx: number) => (
                                                        <tr key={idx} className="hover:bg-gray-100 transition-colors">
                                                            <td className="p-3 font-medium text-gray-700 break-words">
                                                                {detail.stock?.product?.productName || "Producto Desconocido"}
                                                            </td>
                                                            <td className="p-3 text-center font-bold text-primary">{detail.soldQuantity}</td>
                                                            <td className="p-3 text-right text-gray-500">${(detail.soldPrice ?? 0).toLocaleString()}</td>
                                                            {isQuote && (
                                                                <td className="p-3 text-center">
                                                                    <input
                                                                        type="number"
                                                                        min={0}
                                                                        max={100}
                                                                        value={quoteCalculations?.lines[idx]?.pct ?? 0}
                                                                        onChange={(e) => handleDiscountChange(detail.id, e.target.value)}
                                                                        className="w-20 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2 py-1 text-center text-amber-400 font-bold text-sm focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                                                                    />
                                                                </td>
                                                            )}
                                                            <td className="p-3 text-right font-bold text-gray-800">${((quoteCalculations?.lines[idx]?.lineTotal ?? (detail.totalSoldPrice ?? (detail.soldQuantity * detail.soldPrice))) || 0).toLocaleString()}</td>
                                                            {(selectedSale.paymentStatus === 0 || selectedSale.paymentStatus === 1) && (
                                                                <td className="p-3 text-center">
                                                                    <button
                                                                        onClick={() => handleRemoveDetail(detail)}
                                                                        disabled={updating}
                                                                        className="h-7 w-7 rounded-lg text-red-400 hover:bg-red-50 hover:text-red-500 flex items-center justify-center transition-colors disabled:opacity-50"
                                                                    >
                                                                        <Trash2 className="w-3.5 h-3.5" />
                                                                    </button>
                                                                </td>
                                                            )}
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>

                                            {/* ── MOBILE CARDS (< md) ── */}
                                            <div className="md:hidden divide-y divide-gray-100">
                                                {selectedSale.details?.map((detail: any, idx: number) => (
                                                    <div key={idx} className="p-4 space-y-3">
                                                        {/* Nombre del producto */}
                                                        <div className="flex items-start justify-between gap-2">
                                                            <p className="font-semibold text-sm text-gray-800 leading-tight flex-1">
                                                                {detail.stock?.product?.productName || "Producto Desconocido"}
                                                            </p>
                                                            {(selectedSale.paymentStatus === 0 || selectedSale.paymentStatus === 1) && (
                                                                <button
                                                                    onClick={() => handleRemoveDetail(detail)}
                                                                    disabled={updating}
                                                                    className="h-7 w-7 rounded-lg text-red-400 hover:bg-red-50 hover:text-red-500 flex items-center justify-center transition-colors shrink-0 disabled:opacity-50"
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5" />
                                                                </button>
                                                            )}
                                                        </div>
                                                        {/* Fila de datos alineados */}
                                                        <div className="grid grid-cols-2 gap-2 text-xs">
                                                            <div className="bg-gray-50 rounded-lg p-2 text-center">
                                                                <span className="block text-gray-500 mb-0.5 uppercase text-[9px] tracking-wider">Cant.</span>
                                                                <span className="font-black text-primary text-base">{detail.soldQuantity}</span>
                                                            </div>
                                                            <div className="bg-gray-50 rounded-lg p-2 text-center">
                                                                <span className="block text-gray-500 mb-0.5 uppercase text-[9px] tracking-wider">Precio</span>
                                                                <span className="font-semibold text-gray-600">${(detail.soldPrice ?? 0).toLocaleString()}</span>
                                                            </div>
                                                            <div className="bg-primary/10 border border-primary/20 rounded-lg p-2 text-center">
                                                                <span className="block text-primary/70 mb-0.5 uppercase text-[9px] tracking-wider">Subtotal</span>
                                                                <span className="font-black text-gray-800">${((quoteCalculations?.lines[idx]?.lineTotal ?? (detail.totalSoldPrice ?? (detail.soldQuantity * detail.soldPrice))) || 0).toLocaleString()}</span>
                                                            </div>
                                                        </div>
                                                        {isQuote && (
                                                            <div className="flex items-center justify-between gap-2 bg-amber-500/5 border border-amber-500/20 rounded-lg p-2">
                                                                <span className="text-amber-500/80 text-[10px] uppercase tracking-wider font-bold">% Desc.</span>
                                                                <input
                                                                    type="number"
                                                                    min={0}
                                                                    max={100}
                                                                    value={quoteCalculations?.lines[idx]?.pct ?? 0}
                                                                    onChange={(e) => handleDiscountChange(detail.id, e.target.value)}
                                                                    className="w-20 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2 py-1 text-center text-amber-400 font-bold text-sm focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                                                                />
                                                            </div>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>

                                        </div>
                                    </div>

                                    {/* Payment Info & Totals — mobile: columna, desktop: fila */}
                                    <div className="flex flex-col gap-4 pt-4">

                                        {/* Método de pago */}
                                        <div className="bg-gray-50 rounded-2xl p-4 border border-gray-100">
                                            <h4 className="text-xs font-bold text-gray-400 mb-3 uppercase tracking-wider">Método de Pago</h4>
                                            <div className="flex items-center gap-3">
                                                <div className="h-9 w-9 rounded-lg bg-green-500/10 flex items-center justify-center text-green-500 shrink-0">
                                                    <DollarSign className="w-4 h-4" />
                                                </div>
                                                <div>
                                                    <p className="font-bold text-gray-800 text-sm">{getPaymentMethodName(selectedSale.paymentMethod)}</p>
                                                    <p className="text-xs text-green-500/70">Pagado el {new Date(selectedSale.createdAt).toLocaleDateString()}</p>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Resumen de totales */}
                                        <div className="bg-gray-50 rounded-2xl border border-gray-100 overflow-hidden">
                                            <div className="p-4 space-y-2">
                                                {/* Calcular subtotal sin IVA */}
                                                {(() => {
                                                    const totals = quoteCalculations
                                                        ? {
                                                            subtotalSinDescuento: quoteCalculations.subtotalSinDesc,
                                                            descuento: quoteCalculations.totalDiscount,
                                                            subtotalConDescuento: quoteCalculations.subtotalConDesc,
                                                        }
                                                        : (() => {
                                                            const descuento = selectedSale.discountAmount || 0;
                                                            return {
                                                                subtotalSinDescuento: selectedSale.totalAmount + descuento,
                                                                descuento,
                                                                subtotalConDescuento: selectedSale.totalAmount,
                                                            };
                                                        })();

                                                    return (
                                                        <>
                                                            {isQuote && (
                                                                <div className="mb-3 bg-amber-500/5 border border-amber-500/20 rounded-xl p-3">
                                                                    <div className="flex items-center justify-between gap-3">
                                                                        <label className="text-[10px] font-bold text-amber-500 uppercase tracking-wider flex items-center gap-1.5">
                                                                            <Percent className="w-3.5 h-3.5" />
                                                                            Descuento Global (%)
                                                                        </label>
                                                                        <input
                                                                            type="number"
                                                                            min={0}
                                                                            max={100}
                                                                            value={globalDiscount}
                                                                            placeholder="0"
                                                                            onChange={(e) => handleApplyGlobalDiscount(e.target.value)}
                                                                            className="w-24 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2 py-1 text-center text-amber-400 font-bold text-sm focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                                                                        />
                                                                    </div>
                                                                    <p className="text-[9px] text-gray-500 mt-1.5">Se aplica a todas las líneas. Ajusta línea por línea si lo necesitas.</p>
                                                                </div>
                                                            )}
                                                            <div className="flex justify-between items-center text-sm">
                                                                <span className="text-gray-500">Subtotal SIN Desc.:</span>
                                                                <span className="text-gray-700 font-medium">${Math.round(totals.subtotalSinDescuento).toLocaleString()}</span>
                                                            </div>
                                                            {totals.descuento > 0 && (
                                                                <div className="flex justify-between items-center text-sm">
                                                                    <span className="text-gray-500">Descuento:</span>
                                                                    <span className="text-red-500 font-medium">-${Math.round(totals.descuento).toLocaleString()}</span>
                                                                </div>
                                                            )}
                                                            <div className="flex justify-between items-center text-sm">
                                                                <span className="text-gray-500">Subtotal CON Desc.:</span>
                                                                <span className="text-gray-700 font-medium">${Math.round(totals.subtotalConDescuento).toLocaleString()}</span>
                                                            </div>
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                            {/* Banner total — ocupa todo el ancho */}
                                            <div className={cn(
                                                "px-4 py-3 flex items-center justify-between border-t",
                                                selectedSale.paymentStatus === 3 ? "bg-red-500/10 border-red-500/20" :
                                                selectedSale.paymentStatus === 0 ? "bg-amber-500/10 border-amber-500/20" :
                                                "bg-green-500/10 border-green-500/20"
                                            )}>
                                                <span className="text-sm font-black text-gray-800 uppercase tracking-wide">
                                                    {selectedSale.paymentStatus === 3 ? "Total Anulado" :
                                                     selectedSale.paymentStatus === 0 ? "Total Express" : "Total Cobrado"}
                                                </span>
                                                <span className={cn(
                                                    "text-xl md:text-2xl font-black",
                                                    selectedSale.paymentStatus === 3 ? "text-red-400" :
                                                    selectedSale.paymentStatus === 0 ? "text-amber-400" : "text-green-400"
                                                )}>
                                                    ${((quoteCalculations?.total ?? selectedSale.totalAmount) || 0).toLocaleString()}
                                                </span>
                                            </div>
                                        </div>

                                        {selectedSale.paymentStatus === 0 && (
                                            <div className="bg-amber-500/5 border border-amber-500/20 p-4 rounded-2xl">
                                                <p className="text-xs text-amber-500 font-bold text-center uppercase tracking-wider leading-relaxed">
                                                    ⚠️ VENTA EXPRESS PENDIENTE - El stock ya fue descontado. Use "Cerrar Caja" para facturar o "Retirar" para devolver.
                                                </p>
                                            </div>
                                        )}

                                        {selectedSale.paymentStatus === 3 && (
                                            <div className="bg-red-500/5 border border-red-500/20 p-4 rounded-2xl">
                                                <p className="text-xs text-red-500 font-bold text-center uppercase tracking-wider leading-relaxed">
                                                    ❌ VENTA ANULADA - El stock fue revertido. Esta venta no puede ser procesada.
                                                </p>
                                            </div>
                                        )}

                                    </div>
                                </div>

                                <div className="p-8 bg-gray-50 border-t border-gray-100 flex flex-wrap justify-end gap-3">
                                    <Button variant="outline" onClick={() => setSelectedSale(null)} className="text-gray-800">
                                        Cerrar
                                    </Button>

                                    {selectedSale.paymentStatus === 0 && (
                                        <Button
                                            onClick={() => handleRetirar(selectedSale)}
                                            disabled={updating}
                                            variant="outline"
                                            className="border-orange-300 text-orange-500 hover:bg-orange-50 flex items-center gap-2 font-bold"
                                        >
                                            {updating ? (
                                                <div className="w-4 h-4 border-2 border-orange-300/30 border-t-orange-500 rounded-full animate-spin" />
                                            ) : (
                                                <ArrowUpDown className="w-4 h-4" />
                                            )}
                                            Retirar (Devolver)
                                        </Button>
                                    )}

                                        <Button
                                            variant="outline"
                                            onClick={() => printReceipt(selectedSale)}
                                            className="text-gray-800 flex items-center gap-2"
                                        >
                                            <Receipt className="w-4 h-4" /> Imprimir tiquete
                                        </Button>
                                        <Button
                                            onClick={() => exportInvoicePDF(selectedSale)}
                                            className="bg-primary hover:bg-primary/90 text-white flex items-center gap-2"
                                        >
                                            <FileDown className="w-4 h-4" /> Generar PDF
                                        </Button>
                                </div>
                            </>
                        )}
                    </DialogContent>
                </Dialog>

                {/* ─── MODAL NUEVA VENTA RETROACTIVA ─── */}
                <Dialog open={newSaleOpen} onOpenChange={setNewSaleOpen}>
                    <DialogContent className="bg-white border-gray-200 text-gray-800 max-w-5xl max-h-[90vh] overflow-hidden flex flex-col p-0 gap-0 !bg-white shadow-lg">
                        <DialogHeader className="p-6 pb-4 border-b border-gray-100">
                            <div className="flex justify-between items-start">
                                <div>
                                    <DialogTitle className="text-2xl font-black text-gray-800">Nueva Venta</DialogTitle>
                                    <DialogDescription className="text-gray-500 mt-1 flex items-center gap-2">
                                        <Calendar className="w-4 h-4" />
                                        Fecha: {new Date(selectedDate + 'T00:00:00').toLocaleDateString('es-CO', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                                    </DialogDescription>
                                </div>
                                <Button variant="ghost" size="sm" onClick={() => setNewSaleOpen(false)} className="text-gray-500 hover:text-gray-800">
                                    <X className="w-5 h-5" />
                                </Button>
                            </div>
                        </DialogHeader>

                        <div className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-thin">
                            {/* Client Selector */}
                            <div className="flex gap-3 items-end">
                                <div className="flex-1">
                                    <Label className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 block">Cliente</Label>
                                    <Select value={newSaleClientId} onValueChange={setNewSaleClientId}>
                                        <SelectTrigger className="h-11 bg-gray-50 border-gray-200 text-gray-800">
                                            <SelectValue placeholder="Seleccionar Cliente..." />
                                        </SelectTrigger>
                                        <SelectContent className="bg-white border-gray-200">
                                            {customers.map((c: any) => (
                                                <SelectItem key={c.id} value={c.id.toString()}>{c.customerName}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="w-56">
                                    <Label className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 block">Fecha de la Venta</Label>
                                    <input
                                        type="date"
                                        value={selectedDate}
                                        onChange={(e) => setSelectedDate(e.target.value)}
                                        className="h-11 w-full px-3 rounded-lg border border-gray-200 bg-gray-50 text-sm font-medium text-gray-800 focus:ring-2 focus:ring-primary/40 focus:outline-none"
                                    />
                                </div>
                                <div className="w-56">
                                    <Label className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 block">Método de Pago</Label>
                                    <Select value={newSalePaymentMethod} onValueChange={setNewSalePaymentMethod}>
                                        <SelectTrigger className="h-11 bg-gray-50 border-gray-200 text-gray-800">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent className="bg-white border-gray-200">
                                            <SelectItem value="0">Efectivo</SelectItem>
                                            <SelectItem value="1">Tarjeta</SelectItem>
                                            <SelectItem value="2">Transferencia</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>

                            {/* Catalog Search */}
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
                                <Input
                                    placeholder="Buscar producto..."
                                    className="pl-10 h-11 bg-gray-50 border-gray-200 text-gray-800"
                                    value={catalogSearch}
                                    onChange={(e) => setCatalogSearch(e.target.value)}
                                />
                            </div>

                            {/* Product Catalog */}
                            <div>
                                <Label className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3 block">Productos Disponibles</Label>
                                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 max-h-48 overflow-y-auto scrollbar-thin">
                                    {catalogStocks
                                        .map((stock: any) => (
                                            <div key={stock.id} className="p-3 bg-gray-50 border border-gray-200 rounded-xl hover:border-primary hover:bg-primary/5 transition-all group">
                                                <p className="text-xs font-bold text-gray-800 truncate group-hover:text-primary">{stock.products?.productName || 'Producto'}</p>
                                                <p className="text-[10px] text-gray-500 mt-0.5">Stock: {stock.currentQuantity}</p>
                                                <div className="flex gap-1 mt-1.5">
                                                    <button
                                                        onClick={() => addProductToCart(stock, 1)}
                                                        className="flex-1 text-[9px] font-bold py-1 px-1 rounded bg-green-50 text-green-700 border border-green-200 hover:bg-green-100"
                                                    >
                                                        P1: ${(stock.sellingPrice || stock.buyingPrice || 0).toLocaleString()}
                                                    </button>
                                                    {(stock.sellingPrice2 ?? 0) > 0 && (
                                                        <button
                                                            onClick={() => addProductToCart(stock, 2)}
                                                            className="flex-1 text-[9px] font-bold py-1 px-1 rounded bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100"
                                                        >
                                                            P2: ${stock.sellingPrice2.toLocaleString()}
                                                        </button>
                                                    )}
                                                    {(stock.sellingPrice3 ?? 0) > 0 && (
                                                        <button
                                                            onClick={() => addProductToCart(stock, 3)}
                                                            className="flex-1 text-[9px] font-bold py-1 px-1 rounded bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100"
                                                        >
                                                            P3: ${stock.sellingPrice3.toLocaleString()}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                </div>
                            </div>

                            {/* Cart */}
                            <div>
                                <Label className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3 block">Carrito ({newSaleItems.length} productos)</Label>
                                {newSaleItems.length === 0 ? (
                                    <div className="text-center py-8 text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                                        <ShoppingCart className="w-8 h-8 mx-auto mb-2 opacity-50" />
                                        <p className="text-sm">Agrega productos del catálogo</p>
                                    </div>
                                ) : (
                                    <div className="space-y-2">
                                        {newSaleItems.map((item) => (
                                            <div key={item.stockId} className="flex items-center gap-3 p-3 bg-gray-50 rounded-xl border border-gray-100">
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-sm font-bold text-gray-800 truncate">{item.productName}</p>
                                                    <div className="flex items-center gap-1 mt-0.5">
                                                        <span className="text-[10px] text-gray-500">$</span>
                                                        <Input
                                                            type="number"
                                                            min={0}
                                                            className="w-20 h-6 bg-white border-gray-200 text-[10px] px-1"
                                                            value={item.price}
                                                            onChange={(e) => updateCartItemPrice(item.stockId, parseFloat(e.target.value) || 0)}
                                                        />
                                                        <span className="text-[10px] text-gray-500">x unidad</span>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        onClick={() => updateCartItemQty(item.stockId, -1)}
                                                        className="h-7 w-7 rounded-lg bg-gray-200 hover:bg-gray-300 flex items-center justify-center transition-colors"
                                                    >
                                                        <Minus className="w-3 h-3" />
                                                    </button>
                                                    <span className="w-8 text-center font-bold text-sm">{item.quantity}</span>
                                                    <button
                                                        onClick={() => updateCartItemQty(item.stockId, 1)}
                                                        className="h-7 w-7 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary flex items-center justify-center transition-colors"
                                                    >
                                                        <Plus className="w-3 h-3" />
                                                    </button>
                                                </div>
                                                <span className="text-sm font-bold text-green-600 w-24 text-right">${item.total.toLocaleString()}</span>
                                                <button
                                                    onClick={() => removeCartItem(item.stockId)}
                                                    className="h-7 w-7 rounded-lg text-red-400 hover:bg-red-50 flex items-center justify-center transition-colors"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="p-6 bg-gray-50 border-t border-gray-100 flex items-center justify-between">
                            <div className="text-right">
                                <p className="text-xs text-gray-500 uppercase tracking-wider">Total</p>
                                <p className="text-2xl font-black text-green-600">${newSaleTotal.toLocaleString()}</p>
                            </div>
                            <div className="flex gap-3">
                                <Button variant="outline" onClick={() => setNewSaleOpen(false)} className="text-gray-600 font-bold">
                                    Cancelar
                                </Button>
                                <Button
                                    onClick={confirmNewSale}
                                    disabled={processingSale || newSaleItems.length === 0 || !newSaleClientId}
                                    className="bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white font-bold px-8"
                                >
                                    {processingSale ? (
                                        <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin mr-2" />
                                    ) : (
                                        <CheckCircle className="w-4 h-4 mr-2" />
                                    )}
                                    Crear Venta
                                </Button>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            </main>
            <ReceiptPrint ref={receiptRef} data={receipt} />
        </div>
    )
}
