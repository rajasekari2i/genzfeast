-- Restores "Resume payment" / "Pay again" for a student, which migration
-- 20261205000000 (diner cancellation) turned into a 500.
--
-- What went wrong. Before that migration there was NO student UPDATE policy
-- on `orders` at all, so StudentOrdersService.retryPayment's own
-- `tx.order.update` matched no permissive policy, updated zero rows, and
-- surfaced as Prisma P2025 -- which that method catches and reports as a
-- 409 "not in a resumable payment state". Wrong, but quiet: Resume Payment
-- had in fact never worked for a diner.
--
-- 20261205000000 added `student_cancel_own_orders` with a deliberately
-- broad USING (any cancellable status) and a deliberately narrow WITH CHECK
-- (the row must come out as 'cancelled'). Postgres OR's permissive policies
-- per clause, so with that policy alone a retry-payment UPDATE now PASSES
-- USING -- the row is payment_pending or payment_failed -- and then FAILS
-- WITH CHECK, because retry writes 'payment_pending', not 'cancelled'.
-- That is error 42501, which nothing catches, so a diner retrying a failed
-- payment got a 500 instead of a new payment session.
--
-- The fix is a second permissive UPDATE policy, scoped to the retry
-- transition and nothing else. Because WITH CHECK clauses are OR'd across
-- permissive policies, each operation now satisfies its own:
--
--   cancel  USING: status is cancellable   WITH CHECK: status = 'cancelled'
--   retry   USING: status is unresolved    WITH CHECK: status = 'payment_pending'
--
-- and neither grants what the other does. A student still cannot drive an
-- order to 'delivered', to 'order_placed', or to any status the two
-- WITH CHECKs do not name between them -- which remains the point of
-- scoping these per-transition rather than granting students a general
-- UPDATE on `orders`.
--
-- Note this is NOT merely restoring prior behaviour: retry-payment is now
-- permitted at the database layer for the first time. The 409 it used to
-- return was a bug being masked, not a rule being enforced.

DROP POLICY IF EXISTS "student_retry_own_payment" ON "orders";
CREATE POLICY "student_retry_own_payment" ON "orders"
  FOR UPDATE
  USING (
    current_setting('app.current_role', true) = 'student'
    AND "user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid
    AND "company_id" = NULLIF(current_setting('app.current_company_id', true), '')::uuid
    -- The same two statuses StudentOrdersService.retryPayment accepts.
    AND "status" IN ('payment_pending', 'payment_failed')
  )
  WITH CHECK (
    current_setting('app.current_role', true) = 'student'
    AND "user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid
    AND "company_id" = NULLIF(current_setting('app.current_company_id', true), '')::uuid
    AND "status" = 'payment_pending'
  );
