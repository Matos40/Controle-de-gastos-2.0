# Abertura do histórico de produção

O cliente vem desabilitado com `monitorEnabled=false`. O destino fixo é a URL permanente do gateway `https://raytech-monitor-production-gateway-w53q6gh2xq-uc.a.run.app/api/workspaceInvoiceMonitorAdmin`, confirmada no ensaio Owner com HTTP 410. Se a publicação aplicar CSP, incluir somente essa origem na allowlist de conexão do Monitor, preservando as origens usadas pelo aplicativo existente. O gateway aceita a origem exata `https://matos40.github.io` e valida no servidor o token Firebase de produção, sua revogação, o perfil ativo e o papel Owner/Admin. O cliente envia o token somente no header Authorization da consulta, sem armazenamento próprio.

## Operação contínua

- Preparar serviço Cloud Run exclusivo de consulta, com cobrança por requisição, mínimo zero, máximo uma instância, timeout de 10 segundos e até 20 UIDs por consulta. Manter a coleta desligada.
- Usar a identidade sem chave `raytech-monitor-prod-read@raytech-3d.iam.gserviceaccount.com`. Confirmar leitura de métricas apenas no banco nomeado `raytech-3d/ai-monitor-production-v1` e a permissão mínima de Firebase Auth de produção para revogação. A autorização de papéis usa apenas os documentos de perfil e papel do próprio solicitante.
- Antes de abrir, definir orçamento e alertas específicos para o serviço e a estratégia de atribuição das outras despesas, como Firestore e logs. Confirmar um mecanismo de suspensão que corte a admissão de novas consultas no serviço exato, com verificação de estado e possibilidade de reativação. Prever limite persistente de operações para uso contínuo, com falha fechada. Alertas podem atrasar e não são teto de cobrança. O job do ensaio de 20 minutos não deve ser reaproveitado como controle permanente.

## Evidências e publicação

Os ensaios remotos confirmaram 401 para sessão de homologação, 403 para conta sem papel administrativo, 401 após revogação e 410 no gateway e no Monitor para a consulta Owner com o Monitor suspenso. A cota permaneceu em 0/100. O gateway voltou a exigir IAM ao término da janela.

Em publicação autorizada separadamente, manter a consulta desligada e validar login Google, Smart Admin e atualização do shell offline. Usar a V34.7.4.5, commit `121cca799aa7072094c668697249214b899e86d5`, como rollback. A liberação posterior do histórico exige validação de custo, cota e suspensão do serviço permanente.
