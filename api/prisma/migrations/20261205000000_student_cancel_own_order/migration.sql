-- Diner-initiated cancellation, within a configurable window after placing.
--
-- This reopens a boundary docs/product/01-BRD.md §11 recorded as closed for
-- V1 ("cancelled order status is unreachable — no code path sets it") and
-- that CLAUDE.md lists as out of scope. The status has existed in the
-- schema and in My Orders' History filter since specs/006; this migration
-- is what finally lets anything write it.
--
-- RLS is the actual blocker being removed here. `student_own_orders`
-- (migration 20260906190000) is FOR SELECT only: a student has never had
-- any UPDATE path to their own order rows, so StudentOrdersService.cancel
-- would have silently matched zero rows without this. The new policy is
-- deliberately NOT a general student UPDATE grant — it is scoped as
-- tightly as the operation it exists for:
--
--   USING       which rows may be cancelled: the caller's own, in their own
--               company, and only from a status that is still cancellable.
--               order_ready and delivered are excluded here as well as in
--               the service, so RLS independently refuses to let a student
--               void food that is already cooked or handed over.
--   WITH CHECK  what the row may become: 'cancelled' and nothing else. This
--               is what stops the endpoint being repurposed — a student
--               cannot drive their own order to 'delivered' or back to
--               'order_placed' even if application code one day let them.
--
-- The 5-minute window itself is NOT enforced here. It is a product rule
-- read from configuration (ORDER_CANCELLATION_WINDOW_SECONDS) and changes
-- per deployment; encoding it in a policy would mean a migration every time
-- it moved, and would hard-code a clock into the data layer. The service
-- enforces it, and this policy enforces the parts that must hold no matter
-- what application code does — the same split coding_standard.md §4.3
-- already describes for Staff's own delivered-transition policy.

DROP POLICY IF EXISTS "student_cancel_own_orders" ON "orders";
CREATE POLICY "student_cancel_own_orders" ON "orders"
  FOR UPDATE
  USING (
    current_setting('app.current_role', true) = 'student'
    AND "user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid
    AND "company_id" = NULLIF(current_setting('app.current_company_id', true), '')::uuid
    AND "status" IN ('payment_pending', 'payment_failed', 'order_placed')
  )
  WITH CHECK (
    current_setting('app.current_role', true) = 'student'
    AND "user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid
    AND "company_id" = NULLIF(current_setting('app.current_company_id', true), '')::uuid
    AND "status" = 'cancelled'
  );
