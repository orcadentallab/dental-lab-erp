# Release Runbook: Cross-Lab Payment Allocation Leak Fix & Repair

**Migrations:**
1. `supabase/migrations/20261205010000_fix_cross_entity_allocation_leak.sql`
2. `supabase/migrations/20261205010100_repair_cross_lab_payment_allocations.sql`

---

## 1. Pre-Deploy Pause & Backup
1. **Pause finance writes** (announce maintenance window; ensure no concurrent lab claim applies, supplier/doctor payments, or order supplier/cost edits).
2. **Take a fresh production backup** (`supabase db dump` schema + data) and verify it restores cleanly into a local `prod_clone` database.
3. **Run BEFORE fingerprint** on production (read-only) and save output:
   - Per-lab balances (`obl_rem`, `lab_payment_available`, `active_credit_rem`)
   - `all_payments_hash`
   - `closed_other_obl_hash` (all closed-month obligations excluding `4d8075d4-087e-414c-a4a1-061847a7f070`, `ada83011-468a-4470-9db9-6e7b35cfa2bb`, `2e397d1b-4221-4e1b-89d2-3abd27e11b78`)
   - `closed_3_due_hash` (`gross_amount`, `adjustment_amount`, `net_amount`, `trigger_date`, `due_date` on those 3 IDs)
   - `lab_claims_hash` and `lab_month_events_hash`
   - Active cross-entity `payment_allocations` count (expected: `3`).

---

## 2. Fingerprint SQL
```sql
-- Per-lab balances
SELECT s.name, s.id,
  COALESCE((SELECT SUM(f.remaining_amount) FROM public.financial_obligations f
    WHERE f.entity_type='external_lab' AND f.entity_id=s.id AND f.status IN ('unpaid','partially_paid')), 0) AS obl_rem,
  COALESCE((SELECT SUM(claim_apply_private.lab_payment_available(t.id, t.amount))
    FROM public.transactions t
    WHERE t.entity_type='supplier' AND t.entity_id=s.id AND t.type='expense' AND t.category='supplier_payment'
      AND (COALESCE(t.status,'') IN ('approved','settled') OR COALESCE(t.is_approved,FALSE))), 0) AS lab_payment_available,
  COALESCE((SELECT SUM(c.remaining_amount) FROM public.account_credits c
    WHERE c.entity_type='external_lab' AND c.entity_id=s.id AND c.status IN ('active','review')), 0) AS active_credit_rem
FROM public.suppliers s
WHERE COALESCE(s.supplier_type, 'external_lab') = 'external_lab'
ORDER BY s.name;

-- Hashes
SELECT
  (SELECT md5(string_agg(t.id::text || ':' || t.amount::text || ':' || COALESCE(t.entity_id::text,'') || ':' || COALESCE(t.status,''), '|' ORDER BY t.id)) FROM public.transactions t) AS all_payments_hash,
  (SELECT md5(string_agg(f.id::text || ':' || f.net_amount::text || ':' || f.allocated_amount::text || ':' || f.status, '|' ORDER BY f.id))
   FROM public.financial_obligations f
   WHERE f.id NOT IN ('4d8075d4-087e-414c-a4a1-061847a7f070','ada83011-468a-4470-9db9-6e7b35cfa2bb','2e397d1b-4221-4e1b-89d2-3abd27e11b78')
     AND (EXISTS (SELECT 1 FROM public.accounting_closed_months m WHERE m.month = date_trunc('month', f.trigger_date)::date)
          OR (f.entity_type='external_lab' AND public.lab_month_locked(f.entity_id, date_trunc('month', f.trigger_date)::date)))) AS closed_other_obl_hash,
  (SELECT md5(string_agg(f.id::text || ':' || f.gross_amount::text || ':' || f.adjustment_amount::text || ':' || f.net_amount::text || ':' || f.trigger_date::text || ':' || f.due_date::text, '|' ORDER BY f.id))
   FROM public.financial_obligations f
   WHERE f.id IN ('4d8075d4-087e-414c-a4a1-061847a7f070','ada83011-468a-4470-9db9-6e7b35cfa2bb','2e397d1b-4221-4e1b-89d2-3abd27e11b78')) AS closed_3_due_hash,
  (SELECT md5(COALESCE(string_agg(c.id::text || ':' || c.status || ':' || COALESCE(c.claimed_total::text,''), '|' ORDER BY c.id), '')) FROM public.lab_claims c) AS lab_claims_hash,
  (SELECT md5(COALESCE(string_agg(e.id::text || ':' || e.kind || ':' || e.period::text, '|' ORDER BY e.id), '')) FROM public.lab_month_events e) AS lab_month_events_hash;
```

---

## 3. Apply Migrations (Only After Owner Approval)
1. Apply `20261205010000_fix_cross_entity_allocation_leak.sql` (runtime guard + closed-month locks + source-transaction credit owner).
2. Apply `20261205010100_repair_cross_lab_payment_allocations.sql` (exact tuple preflight + allocation row entity/type/direction check + `orca.suppress_lab_auto_reconcile = '1'` to prevent deferred trigger from touching unrelated Harmony payments + narrow 3-row closed-month exception + post-lock payment-scoped reconciliation).

---

## 4. Post-Deploy Verification & Expected Values
Run AFTER fingerprint and verify:
- **Allstars:** `obl_rem = 9,087.00`, `lab_payment_available = 0.00`, `active_credit_rem = 0.00`
- **Harmony Lab:** `obl_rem = 35,205.00`, `lab_payment_available = 0.00`, `active_credit_rem = 0.00`
- **Dr.M Lab:** `obl_rem = 0.00`, `lab_payment_available = 1,080.00`, `active_credit_rem = 0.00` (1,080 stays as unallocated payment cash, 0 posted credit)
- **All other external labs:** unchanged
- **Hashes:** `all_payments_hash`, `closed_other_obl_hash`, `closed_3_due_hash`, `lab_claims_hash`, `lab_month_events_hash` are **byte-identical** to BEFORE.
- **Cross-entity active allocations:** `0`.

---

## 5. Stop / Abort Conditions
- **ABORT immediately** if `20261205010100` preflight raises (tuple mismatch or unexpected cross-entity rows) — transaction rolls back automatically with 0 writes.
- **ABORT & restore from pre-deploy backup** if any of `all_payments_hash`, `closed_other_obl_hash`, `closed_3_due_hash`, `lab_claims_hash`, or `lab_month_events_hash` differs from BEFORE, or if any lab's `obl_rem` / `lab_payment_available` / `active_credit_rem` deviates from the expected values above.
- Resume finance writes only after all AFTER checks pass.
