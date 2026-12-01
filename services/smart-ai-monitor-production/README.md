# Consulta administrativa do Smart AI Monitor em producao

O endpoint fica desativado quando RAYTECH_PRODUCTION_MONITOR_READ estiver ausente ou diferente de 1. A rota e POST /api/workspaceInvoiceMonitorAdmin. O navegador deve usar a origem HTTPS exata https://matos40.github.io e uma sessao Google Firebase de raytech-cg-producao. O servidor verifica revogacao, audiencia, emissor e UID antes de ler o papel ativo e a conta desbloqueada. A verificacao usa o proprio token do operador, com mascaras restritas aos campos de autorizacao nos dois documentos do UID autenticado. O corpo aceita apenas period e uids, com ate 20 seletores de linha. Os seletores nunca determinam a identidade ou o papel do operador.

## Dados e operacao

O leitor aceita apenas projects/raytech-3d/databases/ai-monitor-production-v1, destino proposto e ainda nao verificado. Os agregados usam invoiceMonitorProductionTotalsV1 e invoiceMonitorProductionUsersV1, com origem verified-production-monitor-v1, ambiente production e periodo correspondente. As chaves por usuario usam o namespace de hash invoice-monitor-production-v1. Documentos incompatíveis permanecem desconhecidos. Um mes sem registros permanece ausente. Nao ha escritor, coleta, migracao ou chamadas a provedores de IA.

Para futura implantacao, use uma identidade exclusiva sem chaves, verificacao de revogacao no projeto Firebase de producao e IAM somente leitura no banco de metricas nomeado. Comprove o acesso efetivo aos metadados de autorizacao pelas regras atuais usando o proprio token do operador, e a negacao efetiva aos bancos de homologacao e financeiros pela identidade de execucao. CORS e uma restricao de navegador. A autorizacao depende sempre do servidor.

Use Cloud Run dedicado em us-central1, cobranca por requisicao, minimo zero, maximo um no servico e na revisao, concorrencia um e timeout de 10 segundos. O controle atual de R$ 8 se limita aos dois servicos da homologacao. A protecao de gasto restrita ao novo servico precisa ser comprovada antes de mantê-lo ativo. Preserve o orçamento existente e os alvos atuais.

## Validacao controlada futura

Autorize um ensaio isolado com identidade exclusiva e um destino nomeado exclusivo. Teste uma sessao Owner/Admin legitima de producao e recusas de token de homologacao, sessao revogada, origem indevida e conta sem papel. Sem dados de origem comprovada, confirme o estado ausente. Avalie a consulta sem ativar coleta nem conectar o frontend publicado.

A estimativa para 1.000 consultas, assumindo 3 segundos por consulta a 1 vCPU e 0,5 GiB, e de aproximadamente US$ 0,08 para computacao e ate 21 leituras de metricas por pagina. Somam-se as leituras de autorizacao e eventuais custos de Firebase Auth, rede, armazenamento e logs. Esse exemplo nao representa fatura ou teto.
