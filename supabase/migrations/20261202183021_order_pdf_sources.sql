begin;

alter table public.purchase_orders
  add column if not exists source_document_path text,
  add column if not exists source_document_name text;

comment on column public.purchase_orders.source_document_path is
  'Path for the original purchase-order PDF in the private financial-documents bucket.';
comment on column public.purchase_orders.source_document_name is
  'Original filename of the purchase-order PDF kept for audit and later review.';

commit;
