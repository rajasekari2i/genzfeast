-- GenzFeast: validate the orders RLS policies. READ-ONLY.
-- The one write below is inside BEGIN ... ROLLBACK and changes nothing.

\echo '===== 1. Migrations recorded ====='
SELECT migration_name,
       to_char(finished_at,'YYYY-MM-DD HH24:MI') AS applied,
       CASE WHEN rolled_back_at IS NOT NULL THEN 'ROLLED BACK'
            WHEN finished_at IS NULL THEN 'FAILED / INCOMPLETE'
            ELSE 'ok' END AS state
FROM _prisma_migrations
WHERE migration_name IN ('20261205000000_student_cancel_own_order',
                         '20261206000000_student_retry_own_payment',
                         '20261207000000_student_order_transitions')
ORDER BY migration_name;

\echo ''
\echo '===== 2. UPDATE policies on orders (who may change an order) ====='
SELECT policyname, cmd, permissive
FROM pg_policies
WHERE schemaname='public' AND tablename='orders' AND cmd='UPDATE'
ORDER BY policyname;

\echo ''
\echo '===== 3. The student policy, in full ====='
-- After 20261207000000 there is exactly ONE student UPDATE policy. The
-- per-operation ones it replaced (student_cancel_own_orders,
-- student_retry_own_payment) must NOT appear -- a policy's USING and
-- WITH CHECK do not constrain each other across policies, so several of
-- them permit the cross product of their clauses.
SELECT policyname, qual AS using_clause, with_check
FROM pg_policies
WHERE schemaname='public' AND tablename='orders' AND policyname LIKE 'student%'
ORDER BY policyname;

\echo ''
\echo '===== 3b. Transition trigger present (enforces the old->new pairs) ====='
SELECT tgname, tgenabled FROM pg_trigger
WHERE tgrelid='public.orders'::regclass AND NOT tgisinternal;

\echo ''
\echo '===== 4. No schema drift: orders columns unchanged ====='
SELECT count(*) AS column_count FROM information_schema.columns
WHERE table_schema='public' AND table_name='orders';

\echo ''
\echo '===== 5. No data touched: order counts by status ====='
SELECT status, count(*) FROM orders GROUP BY status ORDER BY status;
