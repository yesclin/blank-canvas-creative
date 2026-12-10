# P0-1 — Double-booking
- [x] Criar reserva transacional e proteção de sobreposição no banco.
- [x] Usar a reserva transacional nos fluxos interno e público.
- [x] Testar concorrência em PostgreSQL isolado, conflitos e mensagens públicas simuladas; não publicar.

# P0-2 — Horários finalizados
- [x] Corrigir get_booked_slots preservando o limitador e os privilégios existentes.
- [x] Revisar disponibilidade pública, sugestões internas e detecção de conflitos; manter regras já corretas.
- [x] Testar finalizado, cancelado e faltou nas três proteções; não publicar.