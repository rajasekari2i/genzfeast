-- Behavioural proof of the orders RLS policies.
--
-- SAFE: every UPDATE is inside its own BEGIN ... ROLLBACK, so the database
-- is byte-identical afterwards. Nothing is committed.
--
-- Each check gets its OWN transaction on purpose. Sharing one would let an
-- earlier check's uncommitted change alter the row's status and silently
-- invalidate the checks after it.
--
-- Run as app_user. The table OWNER bypasses RLS entirely and would prove
-- nothing -- that is the whole second layer of this design.
--
-- Fill these from a real row first (read-only):
--   SELECT id, user_id, company_id, status FROM orders
--    WHERE status IN ('payment_pending','payment_failed') LIMIT 1;
\set oid '00000000-0000-0000-0000-000000000000'
\set uid '00000000-0000-0000-0000-000000000000'
\set cid '00000000-0000-0000-0000-000000000000'
\set ON_ERROR_STOP off

\echo ''
\echo '--- A. retry-payment -> payment_pending : expect UPDATE 1 (was 42501 before the fix)'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id',:'uid',true), set_config('app.current_role','student',true),
       set_config('app.current_company_id',:'cid',true);
UPDATE orders SET status='payment_pending' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- B. cancel -> cancelled : expect UPDATE 1'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id',:'uid',true), set_config('app.current_role','student',true),
       set_config('app.current_company_id',:'cid',true);
UPDATE orders SET status='cancelled' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- C. escalate -> delivered : expect ERROR (refused by the transition trigger)'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id',:'uid',true), set_config('app.current_role','student',true),
       set_config('app.current_company_id',:'cid',true);
UPDATE orders SET status='delivered' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- D. cross-tenant (wrong company) : expect UPDATE 0'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id',:'uid',true), set_config('app.current_role','student',true),
       set_config('app.current_company_id','99999999-9999-9999-9999-999999999999',true);
UPDATE orders SET status='cancelled' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- E. another diner''s session : expect UPDATE 0'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id','44444444-4444-4444-4444-444444444444',true),
       set_config('app.current_role','student',true), set_config('app.current_company_id',:'cid',true);
UPDATE orders SET status='cancelled' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- F. abandon: payment_pending -> payment_cancelled : expect UPDATE 1'
\echo '    (only meaningful if the order above is payment_pending)'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id',:'uid',true), set_config('app.current_role','student',true),
       set_config('app.current_company_id',:'cid',true);
UPDATE orders SET status='payment_cancelled' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- G. void a PAID order: order_placed -> payment_cancelled : expect REFUSED'
\echo '    (point :oid at an order_placed row to exercise this one)'
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.current_user_id',:'uid',true), set_config('app.current_role','student',true),
       set_config('app.current_company_id',:'cid',true);
UPDATE orders SET status='payment_cancelled' WHERE id = :'oid';
ROLLBACK;

\echo ''
\echo '--- Row after all rollbacks (must be its ORIGINAL status):'
SELECT id, status FROM orders WHERE id = :'oid';
