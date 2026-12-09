-- Itaú Checkout, fase 2 (Pix): QR Code no pedido, prazo do Pix e fila de estornos por provedor.
-- Depende de 20261209100000_itau_checkout_foundation.sql.
-- Aplicar manualmente no projeto Supabase da loja (SQL Editor).
begin;

alter table public.orders
  add column if not exists pix_qr_base64 text,
  -- Estorno já pedido ao provedor (aguardando confirmação): não pedir de novo.
  add column if not exists refund_requested_at timestamptz;

alter table public.checkout_settings
  add column if not exists pix_expiration_minutes integer not null default 30 check (pix_expiration_minutes between 5 and 1440);

-- Igual a claim_refund, mas só do provedor indicado e só pedidos cujo estorno ainda não foi pedido.
-- (claim_refund pega qualquer provedor: um processador do Itaú não pode estornar pedido da InfinitePay.)
create or replace function public.claim_refund_for_provider(p_provider text, p_lease_seconds integer default 120)
returns table (order_id uuid, provider_charge_id text, amount numeric, refund_idempotency_key uuid, attempt integer)
language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  if p_lease_seconds not between 10 and 3600 then raise exception 'lease inválido' using errcode = '22023'; end if;
  return query
  update public.orders o set refund_attempts = o.refund_attempts + 1,
    refund_locked_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where o.id = (
    select x.id from public.orders x
    where x.status = 'refund_required' and x.provider = p_provider and x.refund_requested_at is null
      and x.provider_charge_id is not null
      and (x.refund_locked_until is null or x.refund_locked_until < now())
    order by x.updated_at limit 1 for update skip locked)
  returning o.id, o.provider_charge_id, o.total, o.refund_idempotency_key, o.refund_attempts;
end $$;

-- O provedor aceitou o pedido de estorno; a confirmação chega depois (webhook/consulta -> 'refunded').
create or replace function public.mark_refund_requested(p_order_id uuid)
returns void language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  update public.orders set refund_requested_at = now(), refund_locked_until = null, refund_last_error = null, updated_at = now()
   where id = p_order_id and status = 'refund_required';
end $$;

revoke all on function public.claim_refund_for_provider(text, integer) from public, anon, authenticated;
revoke all on function public.mark_refund_requested(uuid) from public, anon, authenticated;
grant execute on function public.claim_refund_for_provider(text, integer) to service_role;
grant execute on function public.mark_refund_requested(uuid) to service_role;

commit;
