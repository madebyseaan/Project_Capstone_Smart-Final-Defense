# FIX-02 — migration tooling note

`pnpm exec prisma migrate dev --name section_placeholder --create-only` (run 2026-12-09) exited 1:

```
- The migration `20261130140000_class_assignment_cover` was modified after it was applied.
- The following migration(s) are applied to the database but missing from the local migrations directory:
  20260511091431_init_consolidated
  20260818000000_make_subject_weights_nullable
  20260829120000_t2_t3_year_term_locks_promotion
  20260829130000_school_year_term_labels
  20260902000000_school_settings_snapshot
  20260904000000_add_subject_display_name
  20260905000000_add_transferee_fields
  20260907000000_atlas_removal_transparency
  20260908000000_atlas_applied_version
  20260908100000_add_aims_integration
  20260911000000_add_exam_scores
  20260912000000_audit_log_device_context
  20260912120000_add_enrollpro_application_id
  20260912130000_add_external_school_records
  20260912140000000_add_sf10_eligibility_fields
  20260913120000_add_external_record_lock
  20260914120000_add_companion_sso
  20260925000000_atlas_schedule_contract
  20260929000000_transferee_contract_v11
  20261008000000_add_ecr_sync
  20261027000000_add_student_observed_values
  20261106000000_add_school_year_grading_mode
  20261111000000_add_atlas_sso_subject
  20261111010000_add_aims_sso_links
  20261111140000_add_teacher_year_archives
  20261117000000_add_system_settings_district
  20261118120000_add_grade_correction_windows
  20261119000000_add_aims_resync_provenance
  20261128120000_add_subject_classification_profiles
We need to reset the "public" schema at "localhost:5432"
```

This is pre-existing history drift (the repo's `0_init` squash vs the live DB), not a FIX-02
schema difference. `prisma migrate status` on `smart_db` reports "Database schema is up to date!".

No reset was run. The additive migration is written by hand and applied with `prisma migrate deploy`
(non-destructive). Test DB history was reconciled with `migrate resolve --applied` for the
pre-existing migrations before deploying the new one.
