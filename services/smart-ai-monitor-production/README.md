# Consulta administrativa do Smart AI Monitor em producao

O endpoint fica desativado quando RAYTECH_PRODUCTION_MONITOR_READ estiver ausente ou diferente de 1. A rota e POST /api/workspaceInvoiceMonitorAdmin. O navegador deve usar a origem HTTPS exata https://matos40.github.io e uma sessao Google Firebase de raytech-cg-producao. O servidor verifica revogacao, audiencia, emissor e UID antes de ler o papel ativo e a conta desbloqueada. A verificacao usa o proprio token do operador, com mascaras restritas aos campos de autorizacao nos dois documentos do UID autenticado. O corpo aceita apenas period e uids, com ate 20 seletores de linha. Os seletores nunca determinam a identidade ou o papel do operador.

## Dados e operacao

O leitor aceita apenas projects/raytech-3d/databases/ai-monitor-production-v1, destino proposto e ainda nao verificado. Os agregados usam invoiceMonitorProductionTotalsV1 e invoiceMonitorProductionUsersV1, com origem verified-production-monitor-v1, ambiente production e periodo correspondente. As chaves por usuario usam o namespace de hash invoice-monitor-production-v1. Documentos incompatíveis permanecem desconhecidos. Um mes sem registros permanece ausente. Nao ha escritor, coleta, migracao ou chamadas a provedores de IA.

Para futura implantacao, use uma identidade exclusiva sem chaves, verificacao de revogacao no projeto Firebase de producao e IAM somente leitura no banco de metricas nomeado. Comprove o acesso efetivo aos metadados de autorizacao pelas regras atuais usando o proprio token do operador, e a negacao efetiva aos bancos de homologacao e financeiros pela identidade de execucao. CORS e uma restricao de navegador. A autorizacao depende sempre do servidor.

Use Cloud Run dedicado em us-central1, cobranca por requisicao, minimo zero, maximo um no servico e na revisao, concorrencia um e timeout de 10 segundos. O controle atual de R$ 8 se limita aos dois servicos da homologacao. A protecao de gasto restrita ao novo servico precisa ser comprovada antes de mantê-lo ativo. Preserve o orçamento existente e os alvos atuais.

## Validacao controlada futura

Autorize um ensaio isolado com identidade exclusiva e um destino nomeado exclusivo. Teste uma sessao Owner/Admin legitima de producao e recusas de token de homologacao, sessao revogada, origem indevida e conta sem papel. Sem dados de origem comprovada, confirme o estado ausente. Avalie a consulta sem ativar coleta nem conectar o frontend publicado.

A estimativa para 1.000 consultas, assumindo 3 segundos por consulta a 1 vCPU e 0,5 GiB, e de aproximadamente US$ 0,08 para computacao e ate 21 leituras de metricas por pagina. Somam-se as leituras de autorizacao e eventuais custos de Firebase Auth, rede, armazenamento e logs. Esse exemplo nao representa fatura ou teto.

## Controles exclusivos da janela temporária

A flag de leitura só funciona no serviço raytech-monitor-production-admin-trial, no projeto raytech-3d, com a identidade de execução aprovada confirmada pelos metadados do Cloud Run. O servidor usa início e término UTC absolutos e rejeita janelas acima de 20 minutos. Defina RAYTECH_MONITOR_TRIAL_ID, RAYTECH_MONITOR_TRIAL_START_UTC e RAYTECH_MONITOR_TRIAL_END_UTC somente no serviço temporário.

Prepare um bucket privado em us-central1 com acesso uniforme e objeto trials/<UUID>.json, inicializado uma vez com id, startsAt, expiresAt e used igual a zero. O bucket tem nome fixo raytech-3d-monitor-prod-trial-quota. Conceda storage.objects.get, storage.objects.create e storage.objects.delete à identidade existente somente para o nome exato desse objeto, com condição que expire no encerramento. O armazenamento de métricas conserva suas permissões de leitura. A substituição do objeto exige a geração lida. A concessão ocorre antes da autenticação e de qualquer consulta de métricas, inclusive para POSTS de origem errada ou rota inválida. A instância recusa a requisição se não confirmar a reserva.

Use trial-shutdown.mjs para gerar a configuração do Cloud Scheduler após reler o UID, a etiqueta da janela e o etag do serviço. Aplique o vínculo de exclusão somente na política desse serviço, com uma identidade sem chave dedicada ao agendamento e papel contendo apenas run.services.delete. Arme e confira o job antes de abrir o tráfego. Agende para o primeiro minuto UTC igual ou posterior ao término. O arredondamento acrescenta menos de um minuto ao horário nominal de exclusão. Arme o mesmo DELETE com etag para interrupção imediata. O servidor fecha no horário absoluto mesmo se o Scheduler atrasar. Se a configuração do serviço mudar depois de armado, releia o etag e confirme o agendamento antes de continuar.

Após a janela, confirme HTTP 404 para o serviço, remova somente job, vínculo de exclusão, identidade auxiliar e objeto de cota da janela e verifique a remoção. R$ 10 e o desligamento de R$ 8 existentes continuam exclusivos da configuração de homologação. A cota limita admissões à aplicação. POSTs recusados ainda podem consumir computação e operações de metadados, e o disparo do Scheduler depende da entrega do Google Cloud.

Validação local direcionada com node --test trial-controls.test.mjs. O teste usa armazenamento e metadados fictícios e não comprova permissões efetivas do Cloud Storage nem a entrega do Scheduler ao recurso de produção.

## Operação contínua de consulta

O modo contínuo vem desativado. Com autorização de implantação, configure exclusivamente o serviço `raytech-monitor-production-admin` com a identidade existente de leitura, cobrança por requisição, mínimo zero, máximo uma instância e timeout de dez segundos. Configure `RAYTECH_PRODUCTION_MONITOR_CONTINUOUS=1` e um `RAYTECH_MONITOR_MONTHLY_POST_LIMIT` positivo aprovado para o ambiente. A única origem é a oficial. A ativação simultânea do modo temporário e do contínuo é rejeitada.

Use um bucket privado dedicado `raytech-3d-monitor-prod-read-quota`. O objeto fixo `control/current.json` contém `period` (mês UTC), `enabled` e `used`. Inicialize-o suspenso com `used:0`. Restrinja o vínculo da identidade de leitura às operações de objeto necessárias apenas nesse caminho. As permissões de Firestore continuam de leitura. A cota é compartilhada e só admite um POST após confirmar a atualização por geração.

Suspenda novas admissões gravando `enabled:false` com a geração atual e preservando `used`. Releia o objeto e confira HTTP 410. Requisições já admitidas podem concluir. Para conter tráfego e custo de computação, retire a exposição HTTP somente desse serviço e verifique o bloqueio por uma chamada externa. O estado do mês anterior falha fechado. Na virada UTC, o operador prepara o novo mês suspenso antes de reabrir. Não zere o contador no mesmo mês. A cota limita consultas aceitas, mas requisições recusadas, Storage, Firestore, logs e rede ainda podem gerar cobrança. Confirme orçamento e alertas separados antes da ativação.

A URL definitiva, o bucket e a suspensão operacional ainda dependem de validação remota. Ao validar, prove a transição suspenso, ativo e suspenso antes de habilitar a URL do frontend.
