-- ============================================================
-- Modo offline: ventas y carga de mercancía idempotentes y atómicas
-- Ejecutar UNA vez en el SQL Editor de Supabase.
-- ============================================================

-- 1) Llave de idempotencia: el navegador genera un UUID por operación.
--    Si el envío se repite (corte de red a mitad de camino), no se duplica.
ALTER TABLE sells ADD COLUMN IF NOT EXISTS client_uuid uuid;
CREATE UNIQUE INDEX IF NOT EXISTS sells_client_uuid_key
  ON sells (client_uuid) WHERE client_uuid IS NOT NULL;

ALTER TABLE merchandise_loads ADD COLUMN IF NOT EXISTS client_uuid uuid;
CREATE UNIQUE INDEX IF NOT EXISTS merchandise_loads_client_uuid_key
  ON merchandise_loads (client_uuid) WHERE client_uuid IS NOT NULL;

-- 2) Venta: venta + detalles + descuento de stock en UNA transacción.
--    SECURITY INVOKER: respeta RLS y defaults (p. ej. user_id) igual que
--    los inserts que hacía el navegador antes.
--    Si el stock ya no alcanza (se vendió desde otro dispositivo mientras
--    este estaba sin red) la venta se registra igual —ya ocurrió en el
--    mostrador— y el stock queda en 0; el faltante se devuelve en 'shortfalls'.
CREATE OR REPLACE FUNCTION public.create_sale_offline(
  p_client_uuid uuid,
  p_sell        jsonb,
  p_details     jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_sell_id   bigint;
  v_existing  bigint;
  d           jsonb;
  v_qty       numeric;
  v_cur       numeric;
  v_stock_id  bigint;
  v_short     jsonb := '[]'::jsonb;
BEGIN
  IF p_client_uuid IS NULL THEN
    RAISE EXCEPTION 'client_uuid requerido';
  END IF;
  IF p_details IS NULL OR jsonb_array_length(p_details) = 0 THEN
    RAISE EXCEPTION 'La venta no tiene productos';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('sale:' || p_client_uuid::text));

  SELECT id INTO v_existing FROM sells WHERE client_uuid = p_client_uuid;
  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('sell_id', v_existing, 'duplicate', true, 'shortfalls', v_short);
  END IF;

  INSERT INTO sells (
    customer_id, branch_id, total_amount, paid_amount, sell_date,
    discount_amount, payment_method, payment_status, client_uuid
  ) VALUES (
    (p_sell->>'customer_id')::int,
    COALESCE((p_sell->>'branch_id')::int, 1),
    (p_sell->>'total_amount')::numeric,
    (p_sell->>'paid_amount')::numeric,
    (p_sell->>'sell_date')::date,
    COALESCE((p_sell->>'discount_amount')::numeric, 0),
    COALESCE((p_sell->>'payment_method')::int, 0),
    COALESCE((p_sell->>'payment_status')::int, 0),
    p_client_uuid
  ) RETURNING id INTO v_sell_id;

  FOR d IN SELECT * FROM jsonb_array_elements(p_details) LOOP
    v_stock_id := (d->>'stock_id')::bigint;
    v_qty      := (d->>'sold_quantity')::numeric;

    INSERT INTO sell_details (
      stock_id, sell_id, sold_quantity, buy_price, sold_price,
      total_buy_price, total_sold_price, discount, discount_type, discount_amount
    ) VALUES (
      v_stock_id, v_sell_id, v_qty,
      (d->>'buy_price')::numeric,
      (d->>'sold_price')::numeric,
      (d->>'total_buy_price')::numeric,
      (d->>'total_sold_price')::numeric,
      COALESCE((d->>'discount')::numeric, 0),
      COALESCE((d->>'discount_type')::int, 2),
      COALESCE((d->>'discount_amount')::numeric, 0)
    );

    -- Descuento en el servidor (no con el valor viejo que tenía el navegador)
    SELECT current_quantity INTO v_cur FROM stocks WHERE id = v_stock_id FOR UPDATE;
    IF v_cur IS NULL THEN
      RAISE EXCEPTION 'El stock % ya no existe', v_stock_id;
    END IF;
    IF v_cur < v_qty THEN
      v_short := v_short || jsonb_build_object(
        'stock_id', v_stock_id, 'requested', v_qty, 'available', v_cur);
    END IF;
    UPDATE stocks
       SET current_quantity = GREATEST(current_quantity - v_qty, 0)
     WHERE id = v_stock_id;
  END LOOP;

  RETURN jsonb_build_object('sell_id', v_sell_id, 'duplicate', false, 'shortfalls', v_short);
END;
$$;

REVOKE ALL ON FUNCTION public.create_sale_offline(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sale_offline(uuid, jsonb, jsonb) TO authenticated;

-- 3) Carga de mercancía atómica (misma lógica que /api/merchandise-load).
--    Solo la invoca el servidor con la service key.
CREATE OR REPLACE FUNCTION public.create_merchandise_load(
  p_client_uuid uuid,
  p_payload     jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_load_id     bigint;
  v_existing    bigint;
  v_created_at  timestamptz;
  v_vendor_id   int := NULLIF(p_payload->>'vendor_id','')::int;
  v_total_items numeric := 0;
  v_total_cost  numeric := 0;
  it            jsonb;
  v_qty         numeric;
  v_cost        numeric;
  v_sp1         numeric;
  v_sp2         numeric;
  v_sp3         numeric;
  v_product_id  bigint;
  v_stock_id    bigint;
  v_micros      text;
BEGIN
  IF p_client_uuid IS NULL THEN
    RAISE EXCEPTION 'client_uuid requerido';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('load:' || p_client_uuid::text));

  SELECT id, total_items, total_cost INTO v_existing, v_total_items, v_total_cost
    FROM merchandise_loads WHERE client_uuid = p_client_uuid;
  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('load_id', v_existing, 'duplicate', true,
                              'total_items', v_total_items, 'total_cost', v_total_cost);
  END IF;

  IF p_payload->'items' IS NULL OR jsonb_array_length(p_payload->'items') = 0 THEN
    RAISE EXCEPTION 'Debe agregar al menos un producto';
  END IF;

  SELECT COALESCE(SUM((i->>'quantity')::numeric), 0),
         COALESCE(SUM((i->>'quantity')::numeric * (i->>'unit_cost')::numeric), 0)
    INTO v_total_items, v_total_cost
    FROM jsonb_array_elements(p_payload->'items') i;

  v_created_at := COALESCE(NULLIF(p_payload->>'load_created_at','')::timestamp, now());

  INSERT INTO merchandise_loads (
    vendor_id, reference_code, notes, total_items, total_cost, status, created_by,
    created_at, client_uuid
  ) VALUES (
    v_vendor_id,
    NULLIF(p_payload->>'reference_code',''),
    NULLIF(p_payload->>'notes',''),
    v_total_items, v_total_cost, 'completed',
    NULLIF(p_payload->>'created_by','')::uuid,
    v_created_at,
    p_client_uuid
  ) RETURNING id INTO v_load_id;

  FOR it IN SELECT * FROM jsonb_array_elements(p_payload->'items') LOOP
    v_product_id := (it->>'product_id')::bigint;
    v_stock_id   := NULLIF(it->>'stock_id','')::bigint;
    v_qty        := (it->>'quantity')::numeric;
    v_cost       := (it->>'unit_cost')::numeric;
    v_sp1        := COALESCE((it->>'selling_price')::numeric, 0);
    v_sp2        := COALESCE((it->>'selling_price_2')::numeric, 0);
    v_sp3        := COALESCE((it->>'selling_price_3')::numeric, 0);

    IF v_stock_id IS NOT NULL THEN
      UPDATE stocks
         SET current_quantity = current_quantity + v_qty,
             stock_quantity   = stock_quantity + v_qty
       WHERE id = v_stock_id;
    ELSE
      -- Reutilizar la fila de stock activa más reciente del producto
      SELECT id INTO v_stock_id
        FROM stocks
       WHERE product_id = v_product_id AND status = 1
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE;

      IF v_stock_id IS NOT NULL THEN
        UPDATE stocks SET
          current_quantity = current_quantity + v_qty,
          stock_quantity   = stock_quantity + v_qty,
          buying_price     = v_cost,
          selling_price    = CASE WHEN v_sp1 > 0 THEN v_sp1 ELSE selling_price END,
          selling_price_2  = CASE WHEN v_sp2 > 0 THEN v_sp2 ELSE selling_price_2 END,
          selling_price_3  = CASE WHEN v_sp3 > 0 THEN v_sp3 ELSE selling_price_3 END
        WHERE id = v_stock_id;
      ELSE
        v_micros := (extract(epoch FROM clock_timestamp()) * 1000000)::bigint::text;
        INSERT INTO stocks (
          product_id, vendor_id, product_code, chalan_no, buying_price,
          selling_price, selling_price_2, selling_price_3,
          stock_quantity, current_quantity, status, created_at
        ) VALUES (
          v_product_id, v_vendor_id,
          'STOCK-' || right(v_micros, 8),
          'CH-' || to_char(now(), 'YYYYMMDD') || '-' || right(v_micros, 4),
          v_cost, v_sp1, v_sp2, v_sp3,
          v_qty, v_qty, 1, v_created_at
        ) RETURNING id INTO v_stock_id;
      END IF;
    END IF;

    INSERT INTO merchandise_load_items (
      load_id, stock_id, product_id, quantity, unit_cost, total_cost
    ) VALUES (
      v_load_id, v_stock_id, v_product_id, v_qty, v_cost, v_qty * v_cost
    );
  END LOOP;

  RETURN jsonb_build_object('load_id', v_load_id, 'duplicate', false,
                            'total_items', v_total_items, 'total_cost', v_total_cost);
END;
$$;

REVOKE ALL ON FUNCTION public.create_merchandise_load(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_merchandise_load(uuid, jsonb) TO service_role;
