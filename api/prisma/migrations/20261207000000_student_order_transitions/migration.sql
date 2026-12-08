-- Replaces the per-operation student UPDATE policies on `orders` with one
-- policy plus a transition trigger, and adds the `payment_cancelled`
-- transition the abandoned-checkout flow needs.
--
-- ---------------------------------------------------------------------
-- Why the policies are being replaced rather than added to
-- ---------------------------------------------------------------------
-- 20261205000000 (cancel) and 20261206000000 (retry) each paired a narrow
-- USING with a narrow WITH CHECK, on the assumption that a policy's two
-- clauses constrain each other. They do not. Postgres OR's PERMISSIVE
-- policies clause by clause, so what is actually permitted is the CROSS
-- PRODUCT of every USING with every WITH CHECK:
--
--   USING      union = {payment_pending, payment_failed, order_placed}
--   WITH CHECK union = {cancelled, payment_pending}
--
-- Adding a third policy for payment_cancelled would have widened that to
-- nine transitions, including two that must never be possible:
--
--   order_placed   -> payment_cancelled   void a PAID order, no refund trail
--   payment_failed -> payment_cancelled   rewrite a gateway decline
--
-- This is the same misreading that produced the retry-payment 42501 in
-- production (see 20261206000000's own note). The lesson is structural:
-- USING sees only OLD and WITH CHECK sees only NEW, so a transition MATRIX
-- is not expressible with RLS policies alone, however many you write.
--
-- ---------------------------------------------------------------------
-- What replaces them
-- ---------------------------------------------------------------------
-- One policy does the row-level gate: is this the caller's own order, in
-- their own tenant, and is the resulting status one a diner may ever
-- produce. A BEFORE UPDATE trigger then enforces the exact (old -> new)
-- pairs, which it can do precisely because a trigger sees OLD and NEW
-- together.
--
-- The trigger fires only for a student session. Staff, the payment webhook
-- and migrations run under their own roles/actors and are unaffected --
-- the webhook in particular must still be able to reclaim a
-- payment_cancelled order when a late success proves the money moved
-- (PaymentsService.handlePaymentSuccess).

DROP POLICY IF EXISTS "student_cancel_own_orders" ON "orders";
DROP POLICY IF EXISTS "student_retry_own_payment" ON "orders";
DROP POLICY IF EXISTS "student_abandon_own_payment" ON "orders";

CREATE POLICY "student_update_own_orders" ON "orders"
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
    -- Never 'delivered', 'order_ready' or 'order_placed': a diner must not
    -- be able to mark their own food cooked, ready or handed over, nor to
    -- mark an order paid. Only the webhook and staff produce those.
    AND "status" IN ('cancelled', 'payment_cancelled', 'payment_pending')
  );

-- SECURITY DEFINER so the check cannot be sidestepped by a caller that
-- lacks rights on the function's own dependencies; search_path is pinned
-- for the usual reason a SECURITY DEFINER function must pin it.
CREATE OR REPLACE FUNCTION enforce_student_order_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Only a diner's own session is constrained here. Everything else --
  -- staff fulfilment, the payment webhook's system actor, migrations --
  -- keeps the behaviour it already had.
  IF current_setting('app.current_role', true) IS DISTINCT FROM 'student' THEN
    RETURN NEW;
  END IF;

  IF NEW."status" = OLD."status" THEN
    -- retryPayment re-opens a session on an order that is already
    -- payment_pending; nothing about the status changes.
    RETURN NEW;
  END IF;

  IF (OLD."status", NEW."status") IN (
        ('payment_pending', 'payment_cancelled'),  -- diner closed the Razorpay sheet
        ('payment_pending', 'cancelled'),          -- diner cancelled inside the window
        ('payment_failed',  'cancelled'),
        ('order_placed',    'cancelled'),
        ('payment_failed',  'payment_pending')     -- retry / pay again
     ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'order % may not move from % to % in a diner session', OLD."id", OLD."status", NEW."status"
    USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS "trg_enforce_student_order_transition" ON "orders";
CREATE TRIGGER "trg_enforce_student_order_transition"
  BEFORE UPDATE OF "status" ON "orders"
  FOR EACH ROW
  EXECUTE FUNCTION enforce_student_order_transition();
