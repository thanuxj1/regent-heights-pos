-- Complimentary sales: food or drink the house gives away free of charge.
-- payment_method = 'complimentary'. The order keeps its items at their normal
-- prices, so stock goes out and the value given away is known, but nothing is
-- collected: it is never takings, never in a drawer, and never owed by anyone
-- (the reports keep it out of revenue and show it on its own line).
--
-- Who it was for or why is written on the order, and who approved it when a
-- manager's PIN was needed. Who rang it up is the order's u_id, as always.
ALTER TABLE "ORDER" ADD COLUMN IF NOT EXISTS comp_reason      VARCHAR(200);
ALTER TABLE "ORDER" ADD COLUMN IF NOT EXISTS comp_approved_by INTEGER REFERENCES "User"(u_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS order_complimentary
  ON "ORDER"(b_id, or_date) WHERE payment_method = 'complimentary';
