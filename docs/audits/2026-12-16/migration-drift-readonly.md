# شاهد تطبیق read-only تاریخچه Migration — ۲۰۲۶-۱۲-۱۶

این فایل **شاهد ممیزی** است، نه صف اجرایی، دستور نصب، rollback تأییدشده یا مجوز Production. صف فقط در `docs/CURRENT_WORK.md` است.

- مبنا: main `f69f8bd706977258cf2d922c4248566b240587ed`، فهرست واقعی GitHub `supabase/migrations/` و فهرست زنده Supabase.
- هیچ DDL/DML، migration repair یا db push اجرا نشد.
- اختلاف نسخه به‌تنهایی به معنای اجرا نشدن SQL نیست. تطابق نام فقط نامزد بررسی محتوای SQL/اثر schema است؛ نه اثبات برابری.

| سنجه | تعداد |
|---|---:|
| فایل SQL | 133 |
| نسخه متمایز مخزن | 132 |
| ردیف تاریخچه Production | 83 |
| نسخه مخزن بدون نسخه Production | 75 |
| ردیف Production بدون نسخه مخزن | 26 |
| فایل نامزد هم‌نام با Production (بدون تطابق نسخه) | 23 |
| فایل فاقد نام دقیق متناظر (بدون تطابق نسخه) | 53 |

## اختلاف شناسه سمت مخزن

| فایل مخزن | نامزد هم‌نام در Production | وضعیت |
|---|---|---|
| `20260929222000_iran_enterprise_foundation_collections.sql` | `20260929221252` | تطبیق اثر/SQL لازم |
| `20260930222500_iran_enterprise_control_collections.sql` | — | وابستگی و اثر schema نامعلوم |
| `20260930223000_iran_enterprise_financial_controls.sql` | `20260929221754` | تطبیق اثر/SQL لازم |
| `20261001204500_request_workflow_d1_foundation.sql` | `20261001184454` | تطبیق اثر/SQL لازم |
| `20261001205500_request_workflow_d1_transition_evidence.sql` | `20261001184503` | تطبیق اثر/SQL لازم |
| `20261001210500_request_workflow_d1_rpc_security.sql` | `20261001184545` | تطبیق اثر/SQL لازم |
| `20261001211500_request_workflow_d1_revision_qualification.sql` | `20261001185325` | تطبیق اثر/SQL لازم |
| `20261001223500_request_workflow_d2_legacy_cutover.sql` | `20261001190938` | تطبیق اثر/SQL لازم |
| `20261001224500_request_workflow_d2_fk_indexes.sql` | `20261001191221` | تطبیق اثر/SQL لازم |
| `20261001230000_request_workflow_d3a_step_runtime.sql` | `20261001192215` | تطبیق اثر/SQL لازم |
| `20261001230500_request_workflow_d3a_security_hardening.sql` | `20261001192230` | تطبیق اثر/SQL لازم |
| `20261001233000_request_workflow_d3b_conditions_timeline.sql` | `20261001193827` | تطبیق اثر/SQL لازم |
| `20261001235500_request_workflow_d3c_operations.sql` | `20261001195413` | تطبیق اثر/SQL لازم |
| `20261002000500_request_workflow_d3c_escalation_conflict_fix.sql` | `20261001195424` | تطبیق اثر/SQL لازم |
| `20261002001000_request_delegation_to_user_fk_index.sql` | `20261001195459` | تطبیق اثر/SQL لازم |
| `20261002010000_request_wave1_legacy_transition_guard.sql` | `20261001215549`، `20261001215557` | تطبیق اثر/SQL لازم |
| `20261002023000_request_wave2_integrity_hardening.sql` | `20261001225044` | تطبیق اثر/SQL لازم |
| `20261002033000_request_workflow_d4a_work_queue.sql` | `20261002034311` | تطبیق اثر/SQL لازم |
| `20261002070000_request_wave2_duplicate_code_guard.sql` | `20261002063121`، `20261002063523` | تطبیق اثر/SQL لازم |
| `20261002071000_request_wave3_decision_idempotency.sql` | `20261002063123`، `20261002063530` | تطبیق اثر/SQL لازم |
| `20261002072000_request_wave4_operational_integrity.sql` | `20261003033540` | تطبیق اثر/SQL لازم |
| `20261002073500_request_wave4b_scheduler_outbox_delivery.sql` | `20261002072526` | تطبیق اثر/SQL لازم |
| `20261002080000_identity_wave5a_bootstrap.sql` | `20261002075156` | تطبیق اثر/SQL لازم |
| `20261012080000_fix_identity_bootstrap_license_before_membership.sql` | `20261012075507` | تطبیق اثر/SQL لازم |
| `20261206000000_finora_atomic_posting_engine.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206010000_finora_payment_allocation_guard.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206020000_finora_sod_approval.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206030000_finora_cheque_lifecycle.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206040000_finora_cheque_ledger.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206050000_finora_bank_reconciliation.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206060000_finora_stock_kardex.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206070000_finora_cogs.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206080000_finora_law_package.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206090000_finora_vat_period.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206100000_finora_approval_inbox.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206110000_finora_statements.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206120000_finora_cheque_status_guard.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206140000_finora_birth_not_posted.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206150000_finora_sync_upsert_guard_compatible.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206160000_finora_posting_helper_privileges.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206170000_finora_post_source_event.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206180000_finora_ledger_integrity_audit.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261206190000_finora_source_event_draft_lifecycle.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261207000000_finora_profiles_phone_identity.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261207000000_finora_stock_contract_privileges.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261208000000_finora_posting_rls_organization.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261209000000_finora_post_sale_atomic.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261210000000_finora_server_side_posting_lines.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261210010000_finora_post_sale_authoritative_lines.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211000000_finora_server_audited_source_delete.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211010000_finora_allocation_guard_delete_scope.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211020000_finora_post_event_posting_contract.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211030000_finora_update_event_posting_contract.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211040000_finora_post_sale_links_source.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211050000_finora_post_event_direction_guard.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211060000_finora_source_immutable_code.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211070000_finora_update_event_direction_guard.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211080000_finora_post_event_direction_lowest_layer.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211090000_finora_source_amount_explicit.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211100000_finora_update_source_amount_explicit.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261211110000_finora_post_event_draft_mode.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261212090000_finora_inventory_approval_boundary.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261212110000_finora_finalize_linked_draft.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261212120000_finora_voucher_numbering.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261212130000_finora_voucher_number_backfill.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261212140000_finora_voucher_lifecycle.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213090000_finora_cheque_post_effect_phase3.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213100000_finora_cheque_registration_draft.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213110000_finora_voucher_review_finalize.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213120000_finora_reopen_posted_to_draft.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213130000_finora_company_test_mode.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213140000_finora_company_boundary.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213150000_finora_official_date.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213160000_finora_cheque_zero_sum.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213170000_finora_reopen_org_scope.sql` | — | وابستگی و اثر schema نامعلوم |
| `20261213180000_finora_delete_snapshot.sql` | — | وابستگی و اثر schema نامعلوم |

## اختلاف شناسه سمت Production

| نسخه | نام | نامزد هم‌نام در مخزن |
|---|---|---|
| `20261001184454` | request_workflow_d1_foundation | `20261001204500` |
| `20261001184503` | request_workflow_d1_transition_evidence | `20261001205500` |
| `20261001184545` | request_workflow_d1_rpc_security | `20261001210500` |
| `20261001185325` | request_workflow_d1_revision_qualification | `20261001211500` |
| `20261001190938` | request_workflow_d2_legacy_cutover | `20261001223500` |
| `20261001191221` | request_workflow_d2_fk_indexes | `20261001224500` |
| `20261001192215` | request_workflow_d3a_step_runtime | `20261001230000` |
| `20261001192230` | request_workflow_d3a_security_hardening | `20261001230500` |
| `20261001193827` | request_workflow_d3b_conditions_timeline | `20261001233000` |
| `20261001195413` | request_workflow_d3c_operations | `20261001235500` |
| `20261001195424` | request_workflow_d3c_escalation_conflict_fix | `20261002000500` |
| `20261001195459` | request_delegation_to_user_fk_index | `20261002001000` |
| `20261001215549` | request_wave1_legacy_transition_guard | `20261002010000` |
| `20261001215557` | request_wave1_legacy_transition_guard | `20261002010000` |
| `20261001225044` | request_wave2_integrity_hardening | `20261002023000` |
| `20261002034311` | request_workflow_d4a_work_queue | `20261002033000` |
| `20261002063121` | request_wave2_duplicate_code_guard | `20261002070000` |
| `20261002063123` | request_wave3_decision_idempotency | `20261002071000` |
| `20261002063523` | request_wave2_duplicate_code_guard | `20261002070000` |
| `20261002063530` | request_wave3_decision_idempotency | `20261002071000` |
| `20261002072526` | request_wave4b_scheduler_outbox_delivery | `20261002073500` |
| `20261002075156` | identity_wave5a_bootstrap | `20261002080000` |
| `20261003033540` | request_wave4_operational_integrity | `20261002072000` |
| `20261007165208` | phone_identity_profile | — |
| `20261012075507` | fix_identity_bootstrap_license_before_membership | `20261012080000` |
| `20261212120733` | finora_working_books | — |

## شناسه تکراری

- `20261207000000_finora_profiles_phone_identity.sql`
- `20261207000000_finora_stock_contract_privileges.sql`

## کنترل RPC زنده

پرس‌وجوی read-only روی pg_proc در schema عمومی فقط دو overload از `finora_sync_records` را بین توابع بررسی‌شده برگرداند. `finora_post_event`، `finora_voucher_transition`، `finora_voucher_return_to_draft`، `finora_voucher_delete`، `finora_voucher_direct_delete` و `finora_voucher_assign_numbers` یافت نشدند.

## حدود شاهد

هیچ اجرای migration یا آزمون rollback روی Production انجام نشده است. ترتیب وابستگی و rollback تک‌تک موارد هنوز تأیید نشده؛ در نتیجه این ماتریس مجوز اعمال هیچ فایل SQL نیست. برای موارد هم‌نام، نام/شناسه به تنهایی کافی نیست و باید محتوای تاریخچه و schema زنده در محیط مستقل تطبیق داده شوند.
