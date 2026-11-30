import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireUser } from '@/lib/api-auth'
import { randomUUID } from 'crypto'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const adminClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!
)

interface LoadItem {
    productId: number
    stockId?: number | null
    quantity: number
    unitCost: number
    sellingPrice?: number
    sellingPrice2?: number
    sellingPrice3?: number
}

interface CreateLoadRequest {
    vendorId?: number | null
    referenceCode?: string
    notes?: string
    loadDate?: string
    items: LoadItem[]
    createdBy?: string
}

export async function POST(request: NextRequest) {
    const auth = await requireUser()
    if (!auth.ok) return auth.response

    try {
        const body: CreateLoadRequest & { clientUuid?: string } = await request.json()

        if (!body.items || body.items.length === 0) {
            return NextResponse.json({ error: 'Debe agregar al menos un producto' }, { status: 400 })
        }

        // clientUuid = llave de idempotencia generada en el navegador (modo offline):
        // si el envío se repite tras un corte de red, no se duplica la carga.
        const clientUuid = body.clientUuid && UUID_RE.test(body.clientUuid) ? body.clientUuid : randomUUID()

        // Toda la carga (cabecera + stock + ítems) corre en UNA transacción SQL
        const { data, error } = await adminClient.rpc('create_merchandise_load', {
            p_client_uuid: clientUuid,
            p_payload: {
                vendor_id: body.vendorId || null,
                reference_code: body.referenceCode || null,
                notes: body.notes || null,
                // Fecha retroactiva opcional (YYYY-MM-DD) a las 12:00 para evitar desfases de zona horaria
                load_created_at: body.loadDate ? `${body.loadDate}T12:00:00` : null,
                created_by: auth.user.id,
                items: body.items.map((i) => ({
                    product_id: i.productId,
                    stock_id: i.stockId ?? null,
                    quantity: i.quantity,
                    unit_cost: i.unitCost,
                    selling_price: i.sellingPrice ?? 0,
                    selling_price_2: i.sellingPrice2 ?? 0,
                    selling_price_3: i.sellingPrice3 ?? 0,
                })),
            },
        })

        if (error) throw error

        return NextResponse.json({
            success: true,
            loadId: data.load_id,
            duplicate: !!data.duplicate,
            totalItems: data.total_items,
            totalCost: data.total_cost,
        })

    } catch (err: any) {
        console.error('Merchandise load error:', err)
        // 422 = la base de datos rechazó la carga (no sirve reintentar); 500 = fallo transitorio
        return NextResponse.json({ error: err.message }, { status: err?.code ? 422 : 500 })
    }
}

export async function GET(request: NextRequest) {
    const auth = await requireUser()
    if (!auth.ok) return auth.response

    try {
        const { searchParams } = new URL(request.url)
        const vendorId = searchParams.get('vendor_id')
        // Límite defensivo: el historial completo crece sin techo; la UI muestra las últimas cargas
        const limit = Math.min(Number(searchParams.get('limit')) || 50, 200)

        let query = adminClient
            .from('merchandise_loads')
            .select(`
                *,
                vendors:vendors(name, phone),
                items:merchandise_load_items(
                    id, product_id, quantity, unit_cost, total_cost,
                    products:products(product_name, sku, barcode)
                )
            `)
            .order('id', { ascending: false })
            .limit(limit)

        if (vendorId) {
            query = query.eq('vendor_id', Number(vendorId))
        }

        const { data, error } = await query

        if (error) throw error
        return NextResponse.json(data)
    } catch (err: any) {
        return NextResponse.json({ error: err.message }, { status: 500 })
    }
}

export async function PUT(request: NextRequest) {
    const auth = await requireUser()
    if (!auth.ok) return auth.response

    try {
        const body = await request.json()
        const { id, status, notes } = body

        if (!id) {
            return NextResponse.json({ error: 'ID de carga requerido' }, { status: 400 })
        }

        const updateData: Record<string, any> = {}
        if (status) updateData.status = status
        if (notes !== undefined) updateData.notes = notes
        updateData.updated_at = new Date().toISOString()

        const { data, error } = await adminClient
            .from('merchandise_loads')
            .update(updateData)
            .eq('id', id)
            .select('id')
            .single()

        if (error) throw error
        return NextResponse.json({ success: true, id: data.id })
    } catch (err: any) {
        return NextResponse.json({ error: err.message }, { status: 500 })
    }
}

export async function DELETE(request: NextRequest) {
    const auth = await requireUser()
    if (!auth.ok) return auth.response

    try {
        const { searchParams } = new URL(request.url)
        const id = searchParams.get('id')

        if (!id) {
            return NextResponse.json({ error: 'ID de carga requerido' }, { status: 400 })
        }

        const { data: items, error: itemsError } = await adminClient
            .from('merchandise_load_items')
            .select('stock_id, quantity')
            .eq('load_id', Number(id))

        if (itemsError) throw itemsError

        if (items && items.length > 0) {
            for (const item of items) {
                if (item.stock_id) {
                    const { data: stock } = await adminClient
                        .from('stocks')
                        .select('current_quantity, stock_quantity')
                        .eq('id', item.stock_id)
                        .single()

                    if (stock) {
                        const newCurrent = Math.max(0, stock.current_quantity - item.quantity)
                        const newStock = Math.max(0, stock.stock_quantity - item.quantity)
                        await adminClient
                            .from('stocks')
                            .update({
                                current_quantity: newCurrent,
                                stock_quantity: newStock,
                            })
                            .eq('id', item.stock_id)
                    }
                }
            }
        }

        await adminClient
            .from('merchandise_load_items')
            .delete()
            .eq('load_id', Number(id))

        const { error } = await adminClient
            .from('merchandise_loads')
            .delete()
            .eq('id', Number(id))

        if (error) throw error
        return NextResponse.json({ success: true })
    } catch (err: any) {
        return NextResponse.json({ error: err.message }, { status: 500 })
    }
}
