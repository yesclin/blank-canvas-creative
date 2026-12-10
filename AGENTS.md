
- professionals.provides_care (not is_active) decides who appears in agenda/public booking; professionals.cpf/birth_date stay only in professional_private_data. Why: owners can be admin-only, and personal data must not leak via select(*).
- ProfessionalProfileEditor is the single editor for professional data (self, admin, onboarding). Why: avoid duplicated forms; admin-only fields are also enforced by trigger zz_professional_self_edit.
- Appointment creation uses create_appointment; the database overlap trigger serializes professional/date reservations and reschedules, while leaving unrelated historical updates untouched. Why: separate availability checks cannot prevent concurrent double-booking.
