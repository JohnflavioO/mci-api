-- Itaú Checkout, fase 1: dados do pagamento no pedido e configuração do checkout.
-- Nenhum dado sensível de cartão é guardado: só bandeira, 4 últimos dígitos e identificadores da transação.
-- Aplicar manualmente no projeto Supabase da loja (SQL Editor).
begin;

alter table public.orders
  add column if not exists itau_order_id text,
  add column if not exists itau_payment_id text,
  add column if not exists payment_method text check (payment_method is null or payment_method in ('credit','debit','pix','itau_pay')),
  add column if not exists installments integer check (installments is null or installments between 1 and 24),
  add column if not exists card_brand text,
  add column if not exists card_last4 text check (card_last4 is null or card_last4 ~ '^[0-9]{4}$'),
  add column if not exists provider_authorization_code text,
  add column if not exists provider_tid text,
  add column if not exists provider_nsu text,
  add column if not exists pix_txid text,
  add column if not exists pix_emv text,
  add column if not exists pix_expires_at timestamptz;

create unique index if not exists orders_itau_order_id_uq on public.orders(itau_order_id) where itau_order_id is not null;

comment on column public.orders.itau_order_id is 'orderId do Itaú Checkout (também gravado em provider_charge_id).';
comment on column public.orders.card_last4 is 'Só os 4 últimos dígitos. Número do cartão e CVV nunca são gravados.';

-- Provedor ativo e regra de parcelas, escolhidos no admin (linha única).
create table if not exists public.checkout_settings (
  id boolean primary key default true check (id),
  active_provider text not null default 'infinitepay' check (active_provider in ('infinitepay','itau')),
  max_installments integer not null default 1 check (max_installments between 1 and 12),
  min_installment_amount numeric(12,2) not null default 100 check (min_installment_amount >= 5),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
insert into public.checkout_settings (id) values (true) on conflict (id) do nothing;
alter table public.checkout_settings enable row level security;
revoke all on public.checkout_settings from anon, authenticated;
grant all on public.checkout_settings to service_role;

commit;
