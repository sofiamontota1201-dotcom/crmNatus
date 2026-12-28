"use client"

import { forwardRef, useImperativeHandle, useRef } from "react"
import { createPortal } from "react-dom"

/**
 * Formato de impresión para impresora térmica (80 mm) extraído de restaurant-proyect.
 * Formato original: font monospace, ancho 320px, título centrado 22px,
 * separadores <hr>, lista de productos sin viñetas, total 18px en negrita.
 *
 * Encabezado actualizado con los datos de facturación de VARIEDADES NATU.
 */

export const BILLING_INFO = {
  businessName: "VARIEDADES NATU",
  owner: "MARTHA LILIANA OROZCO",
  nit: "53890412-1",
  address: "CARRERA 8 # 5-27 CENTRO",
  city: "PALOCABILDO, TOLIMA",
}

export interface ReceiptItem {
  id: number | string
  code: string
  name: string
  quantity: number
  unitPrice: number
  total: number
}

export interface ReceiptData {
  receiptNumber: string
  customerName: string
  customerDocument: string
  date: string
  items: ReceiptItem[]
  total: number
  paymentMethod: string
  discount?: number
  cashReceived?: number
  cashier?: string
}

export interface ReceiptPrintHandle {
  print: () => void
}

export const ReceiptPrint = forwardRef<ReceiptPrintHandle, { data: ReceiptData | null }>(
  function ReceiptPrint({ data }, ref) {
    const printRef = useRef<HTMLDivElement>(null)

    useImperativeHandle(ref, () => ({
      print: () => {
        setTimeout(() => {
          if (printRef.current) window.print()
        }, 300)
      },
    }))

    const money = (amount: number) => amount.toLocaleString("es-CO")
    const row = { display: "flex", justifyContent: "space-between", gap: 8 } as const
    const line = { borderTop: "1px dashed #000", margin: "6px 0" } as const
    const center = { textAlign: "center", margin: 0 } as const

    if (!data) return null

    // Se monta directo en <body> para que el diseño de la pantalla no recorte la impresión
    return createPortal(
      <>
        <style>{`
          #receipt-print-section { display: none; }
          @media print {
            @page { size: 80mm auto; margin: 0; }
            body > *:not(#receipt-print-section) { display: none !important; }
            #receipt-print-section { display: block; }
          }
        `}</style>

        <div ref={printRef} id="receipt-print-section" style={{ fontFamily: "Arial, sans-serif", width: "72mm", padding: "2mm 4mm", fontSize: 12, lineHeight: 1.35, color: "#000" }}>
          {/* Guardar el logo en public/brand/logo.png; mientras no exista no se muestra */}
          <img
            src="/brand/logo.png"
            alt=""
            style={{ display: "block", margin: "0 auto", width: 110 }}
            onError={(e) => { e.currentTarget.style.display = "none" }}
          />
          <p style={{ ...center, fontSize: 18, fontWeight: "bold" }}>{BILLING_INFO.businessName}</p>
          <p style={{ ...center, fontWeight: "bold" }}>{BILLING_INFO.owner}</p>
          <p style={center}>NIT: {BILLING_INFO.nit}</p>
          <p style={center}>DIRECC: {BILLING_INFO.address}</p>
          <p style={center}>{BILLING_INFO.city}</p>
          {data.receiptNumber && <p style={{ margin: "8px 0 0" }}>Factura de Venta Pos: {data.receiptNumber}</p>}
          <p style={{ margin: 0 }}>Fecha: {new Date(data.date).toLocaleString("es-CO")}</p>
          <div style={line} />

          <div style={{ ...row, fontWeight: "bold" }}>
            <span style={{ flex: 2 }}>Codigo/Descrip.</span>
            <span style={{ flex: 1, textAlign: "right" }}>Cant.</span>
            <span style={{ flex: 1, textAlign: "right" }}>Vr.Und</span>
            <span style={{ flex: 1, textAlign: "right" }}>Total</span>
          </div>
          <div style={line} />
          {data.items.map((item) => (
            <div key={item.id} style={{ marginBottom: 4, breakInside: "avoid" }}>
              <div>{item.code} {item.name}</div>
              <div style={row}>
                <span style={{ flex: 2 }} />
                <span style={{ flex: 1, textAlign: "right" }}>{item.quantity}</span>
                <span style={{ flex: 1, textAlign: "right" }}>{money(item.unitPrice)}</span>
                <span style={{ flex: 1, textAlign: "right" }}>{money(item.total)}</span>
              </div>
            </div>
          ))}
          <div style={line} />

          {!!data.discount && (
            <div style={row}><span>DESCUENTO</span><span>{money(data.discount)}</span></div>
          )}
          <div style={{ ...row, fontWeight: "bold", fontSize: 14 }}>
            <span>ITEMS {data.items.length}</span>
            <span>TOTAL</span>
            <span>{money(data.total)}</span>
          </div>
          <div style={line} />

          <p style={center}>MEDIOS DE PAGO</p>
          <div style={row}><span>{data.paymentMethod.toUpperCase()}</span><span>{money(data.total)}</span></div>
          {data.cashReceived !== undefined && (
            <>
              <div style={{ ...row, marginTop: 6 }}><span>EFECTIVO RECIBIDO</span><span>{money(data.cashReceived)}</span></div>
              <div style={row}><span>CAMBIO ENTREGADO</span><span>{money(data.cashReceived - data.total)}</span></div>
            </>
          )}
          <div style={line} />

          <p style={{ margin: 0 }}>{data.customerDocument} {data.customerName.toUpperCase()}</p>
          <div style={line} />
          {data.cashier && <p style={{ margin: 0 }}>CAJERO: {data.cashier.toUpperCase()}</p>}
          <p style={{ margin: 0 }}>CAJA: 1</p>
          <p style={{ ...center, marginTop: 10 }}>¡GRACIAS POR SU COMPRA!</p>
        </div>
      </>,
      document.body,
    )
  },
)
