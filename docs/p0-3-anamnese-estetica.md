# P0-3 — Anamnese estética

## Regra e alterações
Novas anamneses e avaliações estéticas pertencem a `anamnesis_records`. O histórico em `clinical_evolutions` permanece intacto e consultável. Nenhum template, dado existente, permissão ou regra de banco foi alterado; não houve publicação nem implantação.

| Ponto revisado | Resultado |
| --- | --- |
| `useAnamneseEsteticaData` | Não havia consumidor de tela; mantidas as consultas atuais/histórico em `clinical_evolutions`, removidas as mutações. `save` recusa explicitamente qualquer chamada. |
| `useAvaliacaoEsteticaData` / `AvaliacaoEsteticaBlock` | Encontrado gravador ativo em `EsteticaProntuarioLayout`, aba `exame_fisico`. Congelado para consulta, campos desabilitados e aviso visível indicando a aba Anamnese para novos registros. |
| `AnamneseEsteticaBlock` / `useDynamicAnamneseEstetica` | Criação e edição continuam em `anamnesis_records`; o salvamento invalida a consulta compartilhada. |
| `useTimelineEsteticaData` | Lê tipos estéticos legados em `clinical_evolutions` e a fonte nova pela consulta compartilhada. Mostra respostas, profissional, atendimento e status da fonte escolhida. |
| `useVisaoGeralEsteticaData` / `VisaoGeralEsteticaBlock` | Lê ambas as fontes e usa a mesma correlação; mostra última anamnese atual e quantidade sem duplicar correspondentes. |
| `useEvolucoesEsteticaData` | Cria `evolucao_estetica`, não anamnese/avaliação legada; preservado. |
| `useMedicalRecordEntries` / `useClinicalEvolutionFlow` | Criação genérica de evolução não atribui os tipos legados; anamnese do primeiro usa a tabela nova. Não foram alterados fluxos genéricos de outras especialidades. |
| Edge Functions e migrations | A busca dos tipos legados não encontrou gravador de anamnese/avaliação estética em funções de servidor; as ocorrências de migrations são de templates. Sem alteração de banco. |

## Correlação conservadora
- A fonte nova tem prioridade quando há referência explícita ao ID legado ou conteúdo clínico idêntico do mesmo tipo, profissional e atendimento, dentro da mesma clínica/paciente.
- Sem atendimento, conteúdo idêntico só correlaciona quando o instante de criação também coincide.
- Compartilhar apenas atendimento/data não comprova correspondência: conteúdos divergentes e versões distintas permanecem visíveis. Não existe vínculo persistido universal entre as tabelas; não se inventa correspondência nem se oculta dado clínico ambíguo.
- Os originais não são alterados, migrados nem excluídos. A deduplicação ocorre exclusivamente na leitura.
- A consulta nova filtra clínica, paciente e a especialidade Estética resolvida pelo mecanismo existente; respeita as permissões atuais.

## Verificação e limites
Os 154 testes do projeto passaram, incluindo 20 novos testes de correlação e dos hooks de leitura: prioridade da fonte nova, deduplicação, preservação de legado exclusivo e conteúdo divergente, isolamento de clínica/paciente/especialidade, avaliação e recusa de escrita nos dois hooks legados. Os testes usam dados fictícios e respostas simuladas, sem dados clínicos reais.

Não foi possível testar as telas com sessão real: o projeto usa Supabase externo e o mecanismo de sessão de teste recusou acesso. O congelamento é dos formulários/hooks revisados, não uma nova restrição contra escrita direta por API no banco. Essa restrição não foi solicitada nesta etapa.