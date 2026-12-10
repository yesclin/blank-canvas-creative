
- professionals.provides_care (not is_active) decides who appears in agenda/public booking; professionals.cpf/birth_date stay only in professional_private_data. Why: owners can be admin-only, and personal data must not leak via select(*).
- ProfessionalProfileEditor is the single editor for professional data (self, admin, onboarding). Why: avoid duplicated forms; admin-only fields are also enforced by trigger zz_professional_self_edit.
- Appointment creation uses create_appointment; the database overlap trigger serializes professional/date reservations and reschedules, while leaving unrelated historical updates untouched. Why: separate availability checks cannot prevent concurrent double-booking.

- Aesthetics anamnesis readers share a current-source query and conservative legacy correlation; only explicit references or identical encounter-scoped content suppress a legacy row, and legacy editors are read-only. Why: avoid divergent new writes or hiding distinct clinical history.
- Future certified signing providers must plug into useUnifiedDocumentSigning only after explicit approval, without replacing the current hash/evidence/audit pipeline in labeling-only changes. Why: keep signing centralized and avoid treating integrity hashes as certification.
- Memed prescription UI uses only the memed-prescriber Edge Function and the official homologation module after clinic eligibility, with patient set before opening; credentials and tokens never enter app storage or logs. Why: preserve clinic gating, backend-only secrets, and the existing manual prescription/signature flows.
