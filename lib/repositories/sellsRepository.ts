import type { SupabaseClient } from '@supabase/supabase-js'
import { toCamelCaseKeys, toSnakeCaseKeys } from '@/lib/utils/case'
import type { Sell, SellDetail } from '@/types/domain'
import { getUserPermissions, filterDataByPermissions } from '@/lib/permissions'

// Venta que está en "ventas del día" y todavía no se ha mandado al historial
export const DAY_SALE_STATUS = 2

export class SellsRepository {
  constructor(private readonly client: SupabaseClient<any, any, any>) { }

  async list(options?: { from?: string; to?: string; limit?: number; status?: number }): Promise<Sell[]> {
    const { data: { user } } = await this.client.auth.getUser()
    if (!user) throw new Error('User not authenticated')

    // Obtener permisos del usuario
    const permissions = await getUserPermissions(this.client, user.id)

    let query = this.client
      .from('sells')
      .select(`*, customers(*)`)
      .order('created_at', { ascending: false })

    // Filtrar por rango de fechas EN LA DB (sell_date es columna date, YYYY-MM-DD)
    if (options?.from) query = query.gte('sell_date', options.from)
    if (options?.to) query = query.lte('sell_date', options.to)
    if (options?.status !== undefined) query = query.eq('payment_status', options.status)

    const { data, error } = await query.limit(options?.limit ?? 500)
    if (error) throw error

    const sells = (data ?? []).map((row) => toCamelCaseKeys<Sell>(row))

    // Filtrar según permisos
    return filterDataByPermissions(sells, user.id, permissions)
  }

  async getWithDetails(sellId: number): Promise<Sell & { details: SellDetail[] }> {
    if (!sellId) throw new Error('sellId is required');

    // Fetch main sell data with customer info
    const { data: sellData, error: sellError } = await this.client
      .from('sells')
      .select(`
        *,
        customers (
          id,
          customer_name,
          email,
          phone,
          address
        )
      `)
      .eq('id', sellId)
      .single()

    if (sellError) throw new Error(`Error fetching sell: ${sellError.message}`);
    if (!sellData) throw new Error('Sell not found');

    // Fetch sell details with product info
    const { data: detailsData, error: detailsError } = await this.client
      .from('sell_details')
      .select(`
        *,
        stock:stocks (
          id,
          product_code,
          buying_price,
          selling_price,
          product:products (
            id,
            product_name,
            details,
            status
          )
        )
      `)
      .eq('sell_id', sellId)

    if (detailsError) throw new Error(`Error fetching details: ${detailsError.message}`);

    const transformedSell = toCamelCaseKeys<Sell>(sellData);
    if (transformedSell.customers) {
      transformedSell.customers = toCamelCaseKeys(transformedSell.customers);
    }

    return {
      ...transformedSell,
      details: (detailsData ?? []).map((d) => {
        const transformedDetail = toCamelCaseKeys<SellDetail>(d);

        // Transform nested stock data
        if (d.stock) {
          const transformedStock = toCamelCaseKeys(d.stock);

          // Transform nested product data
          if (d.stock.product) {
            transformedStock.product = toCamelCaseKeys(d.stock.product);
          }

          transformedDetail.stock = transformedStock;
        }

        return transformedDetail;
      }),
    }
  }

  /** Líneas de varias ventas en una sola consulta (por páginas: la API corta en 1000 filas) */
  async listDetails(sellIds: number[]): Promise<any[]> {
    const rows: any[] = []
    if (sellIds.length === 0) return rows
    const PAGE = 1000
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client
        .from('sell_details')
        .select('id, sell_id, sold_quantity, sold_price, total_sold_price, stock:stocks(product:products(product_name))')
        .in('sell_id', sellIds)
        .order('id')
        .range(from, from + PAGE - 1)
      if (error) throw error
      rows.push(...(data ?? []))
      if ((data ?? []).length < PAGE) return rows
    }
  }

  async create(input: Omit<Sell, 'id' | 'createdAt' | 'updatedAt' | 'customers'>): Promise<Sell> {
    const payload = toSnakeCaseKeys(input)
    const { data, error } = await this.client
      .from('sells')
      .insert([payload])
      .select('*')
      .single()
    if (error) throw error
    return toCamelCaseKeys<Sell>(data)
  }

  async createDetail(input: Omit<SellDetail, 'id' | 'createdAt' | 'updatedAt' | 'products'>): Promise<SellDetail> {
    const payload = toSnakeCaseKeys(input)
    const { data, error } = await this.client
      .from('sell_details')
      .insert([payload])
      .select('*')
      .single()
    if (error) throw error
    return toCamelCaseKeys<SellDetail>(data)
  }

  async update(id: number, input: Partial<Sell>): Promise<Sell> {
    const payload = toSnakeCaseKeys(input)
    const { data, error } = await this.client
      .from('sells')
      .update(payload)
      .eq('id', id)
      .select('*')
      .single()
    if (error) throw error
    return toCamelCaseKeys<Sell>(data)
  }

  async updateDetail(id: number, input: Partial<SellDetail>): Promise<SellDetail> {
    const payload = toSnakeCaseKeys(input)
    const { data, error } = await this.client
      .from('sell_details')
      .update(payload)
      .eq('id', id)
      .select('*')
      .single()
    if (error) throw error
    return toCamelCaseKeys<SellDetail>(data)
  }

  async createDetailsBatch(details: Omit<SellDetail, 'id' | 'createdAt' | 'updatedAt' | 'products'>[]): Promise<SellDetail[]> {
    const payloads = details.map(d => toSnakeCaseKeys(d))
    const { data, error } = await this.client
      .from('sell_details')
      .insert(payloads)
      .select('*')
    if (error) throw error
    return (data ?? []).map(d => toCamelCaseKeys<SellDetail>(d))
  }

  async updateDetailsBatch(updates: { id: number; input: Partial<SellDetail> }[]): Promise<void> {
    const promises = updates.map(({ id, input }) => {
      const payload = toSnakeCaseKeys(input)
      return this.client
        .from('sell_details')
        .update(payload)
        .eq('id', id)
    })
    const results = await Promise.all(promises)
    for (const result of results) {
      if (result.error) throw result.error
    }
  }

  async removeDetail(id: number): Promise<void> {
    const { error } = await this.client
      .from('sell_details')
      .delete()
      .eq('id', id)
    if (error) throw error
  }

  // Une varias ventas pendientes en una sola (la más antigua). No toca inventario.
  // Si se corta a la mitad se puede repetir: los totales salen de las líneas.
  async merge(sellIds: number[], customerId: number | null, paymentMethod: number, finalStatus = 0): Promise<number> {
    const [targetId, ...others] = [...sellIds].sort((a, b) => a - b)

    const { data: sales, error: salesError } = await this.client
      .from('sells').select('id, payment_status').in('id', sellIds)
    if (salesError) throw salesError
    if (sales?.length !== sellIds.length || sales.some(s => s.payment_status !== DAY_SALE_STATUS)) {
      throw new Error('Alguna venta ya fue cerrada, anulada o unida. Vuelve a intentar.')
    }

    const { error: headerError } = await this.client
      .from('sells').update({ customer_id: customerId, payment_method: paymentMethod })
      .eq('id', targetId).select('id').single()
    if (headerError) throw headerError

    if (others.length > 0) {
      const { error } = await this.client.from('sell_details').update({ sell_id: targetId }).in('sell_id', others)
      if (error) throw error

      const { count, error: countError } = await this.client
        .from('sell_details').select('id', { count: 'exact', head: true }).in('sell_id', others)
      if (countError) throw countError
      if (count !== 0) throw new Error('No se pudieron mover los productos')
    }

    let totalAmount = 0
    let discountAmount = 0
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.client
        .from('sell_details').select('total_sold_price, discount_amount')
        .eq('sell_id', targetId).order('id').range(from, from + 999)
      if (error) throw error
      for (const d of data ?? []) {
        totalAmount += d.total_sold_price || 0
        discountAmount += d.discount_amount || 0
      }
      if ((data?.length ?? 0) < 1000) break
    }
    // Con estado 0 aparece en el historial; con DAY_SALE_STATUS sigue en ventas del día
    await this.update(targetId, { totalAmount, paidAmount: totalAmount, discountAmount, paymentStatus: finalStatus } as any)

    if (others.length > 0) {
      const { data: deleted, error } = await this.client.from('sells').delete().in('id', others).select('id')
      // Sin permiso para borrar: quedan anuladas y en cero para no sumar dos veces
      if (error || (deleted?.length ?? 0) !== others.length) {
        const { error: voidError } = await this.client
          .from('sells')
          .update({ payment_status: 3, total_amount: 0, paid_amount: 0, discount_amount: 0 })
          .in('id', others)
        if (voidError) throw voidError
      }
    }
    return targetId
  }

  async remove(id: number): Promise<void> {
    // Delete details first to avoid foreign key constraints
    const { error: detailsError } = await this.client
      .from("sell_details")
      .delete()
      .eq("sell_id", id)

    if (detailsError) throw detailsError

    const { error } = await this.client.from("sells").delete().eq("id", id)
    if (error) throw error
  }
}
