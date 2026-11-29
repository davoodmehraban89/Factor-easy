# C01 effective-function preflight — 2026-11-29

Base: `a9a74735f82536690efdd23bcd056b8ac0fd9fef` (PR264). Root resumes execution at owner request. Repository definition inventory only; not deployed schema parity or proof of executable migrations. Overloads and dynamic SQL require separate catalog inspection in disposable PostgreSQL.

| Function | Last textual definition in ordered migrations | File SHA256 |
|---|---|---|
| `finora_journal_autopost` | `20261117110000_wp1_autopost_source_link_atomic.sql:3` | `c490d7f15d55da183ae567ac0b1e34cf81d220a12b46691ab0ee6e37836f1cf4` |
| `finora_phase1a_authorize` | `20261016101500_phase1a_journal_core.sql:40` | `95d64e86305dbcc40d2718a3f391e128c77b32d7a9ff86bfbf06b096682435d6` |
| `finora_phase1a_create_core` | `20261102141933_wp1_ledger_scope_authority_hardening.sql:164` | `cdabffcfa64d99aa88fa900a799a953790a4918e790b644c0ae263c18aed771e` |
| `finora_phase1a_post_core` | `20261104214503_wp1_null_revision_guards.sql:70` | `de8dffeab02aff67ac07c9d1d04f203ed0294285e102805cb97cf9bba1c16b98` |
| `finora_phase1a_expected_lines` | `20261016103500_phase1a_purchase_fixed_contract.sql:30` | `a97c9d6d0bf1e98feb2081e9977f023d91fe13816532578be558bb4d4d03b5d9` |
| `finora_phase1a_validate_saved` | `20261115140000_wp1_dimension_value_type_scope.sql:3` | `b326a0f8fcd4499897a5d2434f367e3643c23c3f062d803aa220113b19279ea1` |
| `finora_sync_records_v2` | `20261016100500_phase1a_optimistic_version_sync.sql:126` | `9a38d8e238998c96a8f25e1b1c58c36f47a4ea00d56a90d668c70b465811abd9` |
| `finora_guard_posted_source_records` | `20261117120000_wp1_stage3_canonical_source_link_projection.sql:86` | `bcdf6647167f502c5843afe607b44e4a39abc61c1171bda1f7c2821360a64b99` |
| `finora_stage3_guard_posted_source` | `20261117120000_wp1_stage3_canonical_source_link_projection.sql:3` | `bcdf6647167f502c5843afe607b44e4a39abc61c1171bda1f7c2821360a64b99` |

## Required implementation sequence

1. Verify these effective definitions, overloads, grants and triggers in the disposable candidate database.
2. Implement source+balanced linked draft Save as one transaction, with scope, revisions, retry identity and audit. Do not allocate a final number on Save.
3. Implement separate authorized finalization and reconcile the legacy autopost boundary without breaking legitimate Save.
4. Preserve rollback, historical immutability and existing precise expected-RED contracts; convert them only after actual acceptance.
5. Integrate sale/purchase adapters after server proof. No historical conversion in this package.

Status: prerequisite inventory complete; runtime implementation and disposable catalog verification remain open.
