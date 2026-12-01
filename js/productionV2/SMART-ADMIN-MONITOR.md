# Abertura do histórico de produção

O cliente permanece desabilitado enquanto `monitorEndpoint` for nulo. Preencha esse valor com a URL HTTPS permanente observada e inclua somente a sua origem no `connect-src` da próxima versão. O serviço aceita a origem exata `https://matos40.github.io` e valida no servidor o token Firebase de produção, sua revogação, o perfil ativo e o papel Owner/Admin. O cliente envia o token somente no header Authorization da consulta, sem armazenamento próprio.

## Operação contínua

- Preparar serviço Cloud Run exclusivo de consulta, com cobrança por requisição, mínimo zero, máximo uma instância, timeout de 10 segundos e até 20 UIDs por consulta. Manter a coleta desligada.
- Usar a identidade sem chave `raytech-monitor-prod-read@raytech-3d.iam.gserviceaccount.com`. Confirmar leitura de métricas apenas no banco nomeado `raytech-3d/ai-monitor-production-v1` e a permissão mínima de Firebase Auth de produção para revogação. A autorização de papéis usa apenas os documentos de perfil e papel do próprio solicitante.
- Antes de abrir, definir orçamento e alertas específicos para o serviço e a estratégia de atribuição das outras despesas, como Firestore e logs. Confirmar um mecanismo de suspensão que corte a admissão de novas consultas no serviço exato, com verificação de estado e possibilidade de reativação. Prever limite persistente de operações para uso contínuo, com falha fechada. Alertas podem atrasar e não são teto de cobrança. O job do ensaio de 20 minutos não deve ser reaproveitado como controle permanente.

## Validação remota pendente

Em implantação controlada autorizada separadamente, usar sessões legítimas dedicadas ao teste. Confirmar HTTP 401 com uma sessão revogada de teste e com token legítimo de homologação. Confirmar HTTP 403 com conta de produção ativa sem papel administrativo. Manter os tokens nas respectivas sessões de teste. Confirmar que os três casos não invocam a consulta de métricas e que uma sessão Owner/Admin retorna o estado previsto. Verificar a suspensão antes de conectar ou publicar a interface.
