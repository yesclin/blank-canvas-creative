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

# P0-5 — Memed na interface de prescrições
- [x] Ligar aptidão, sincronização e token da função segura ao botão de prescrição digital, somente em homologação e para clínicas habilitadas.
- [x] Mostrar estados claros de carregamento, clínica não habilitada, cadastro incompleto e indisponibilidade; orientar na tela de Integrações.
- [x] Corrigir somente a montagem da URL da API para não duplicar /v1 e o formato oficial da data do prescritor; preservar autenticação, rate limit, CORS, prescrição manual e assinatura.
- [x] Testar disponibilidade, sequência de abertura, dados do paciente, URL e ausência de segredos no frontend; 178 testes frontend + 19 testes das funções passaram; build OK; não publicar nem implantar.
- Validação com sessão real e emissão em homologação não executadas: o Supabase externo não permite emissão de sessão de teste e nenhuma credencial foi solicitada.

# P0-6 — Regras de comissão
- [x] Verificar resolução de regras, vínculos de pacote e geração efetiva no banco.
- [x] Escolher a alternativa segura autorizada: ocultar o editor de regras e mostrar aviso de revisão; preservar generateAppointmentCommission e o banco.
- [x] Testar preservação do cálculo por procedimento, convênio, pacote, recebimento, gatilho e deduplicação: 8 testes novos e 186 testes totais passaram; build OK; não publicar.
- Motivo: finance_transactions possui dois triggers ativos, trg_finance_commission → tg_finance_generate_commission e trg_commission_on_transaction → generate_commission_entry. O primeiro já consulta commission_rules, prioriza especificidade antes de priority, ignora convênio/pay_trigger e usa NEW.package_id, coluna ausente na tabela atual; o segundo usa outro resolvedor e deduplica por regra. Uma terceira resolução na UI não corrigiria esses caminhos e poderia duplicar ou manter cálculos divergentes.
- Etapa futura, não implementada nesta mensagem: reconciliar os geradores antes de ativar resolução por prioridade; os testes de resolução de regras ficam para essa etapa. Os testes desta etapa cobrem apenas a preservação do cálculo existente.
- Aviso na tela não verificado com sessão real; testes do cálculo usam respostas simuladas e não executam operações financeiras no banco.
