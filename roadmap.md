# P0-1 — Double-booking
- [x] Criar reserva transacional e proteção de sobreposição no banco.
- [x] Usar a reserva transacional nos fluxos interno e público.
- [x] Testar concorrência em PostgreSQL isolado, conflitos e mensagens públicas simuladas; não publicar.

# P0-2 — Horários finalizados
- [x] Corrigir get_booked_slots preservando o limitador e os privilégios existentes.
- [x] Revisar disponibilidade pública, sugestões internas e detecção de conflitos; manter regras já corretas.
- [x] Testar finalizado, cancelado e faltou nas três proteções; não publicar.

# P0-3 — Anamnese estética
- [x] Varrer escritores legados e congelar anamnese e avaliação facial para leitura, com aviso visível.
- [x] Correlacionar fontes nova e legada em Timeline e Visão Geral sem apagar históricos.
- [x] Testar correlação, isolamento e ausência de novas escritas; 154 testes passaram; não publicar.
- Validação das telas com sessão real indisponível: Supabase externo não permite emissão de sessão de teste.

# P0-4 — Rotulagem da assinatura
- [x] Corrigir textos de consentimento, evolução, anamnese e assinatura compartilhada, incluindo documentos gerados.
- [x] Documentar no ponto central a futura integração certificada sem alterar hash, auditoria ou campos técnicos de persistência; somente rótulos descritivos atualizados.
- [x] Varredura sem nomenclatura incorreta no escopo; 154 testes passaram e build OK; validação pública conferida com resposta simulada em computador e celular; não publicar.
- Telas autenticadas não verificadas com sessão real: o Supabase externo não permite emissão de sessão de teste.