# Janela sob demanda

O fluxo administra somente a política IAM do gateway. A API de serviço Cloud Run é usada somente para conferir o UID e se a verificação de invocação está ativa.

A reserva usa escrita condicional por geração e mantém ID, estado, prazo e intervalo mínimo de 30 minutos. O Scheduler precisa estar armado e verificado antes da preparação IAM. A preparação grava um marcador `roles/run.invoker` com condição sempre falsa e guarda o etag resultante na reserva. A abertura usa esse etag exclusivamente, em uma tentativa. Um HTTP 409 não permite renovar o etag da abertura.

O encerramento remove o vínculo exato da janela e substitui seu marcador por outro marcador sempre falso com um ID único. Isso evita voltar à mesma política durante o protocolo. O marcador de encerramento deve permanecer até sua substituição pela preparação da próxima janela. Uma política nova é sempre obtida antes de tentar encerrar novamente, e o estado persistente é relido para descartar callbacks antigos. Outros vínculos e condições são preservados.

O adaptador permite apenas uma identidade de teste fixa e exige configuração explícita mesmo para essa identidade. Ele não implementa abertura pública. Uma prova com marcadores inativos demonstra a concorrência da política sem conceder acesso. Ela não comprova o Scheduler e o armazenamento realizando juntos um encerramento efetivo.

Antes do primeiro ensaio real, conecte o adaptador a um runtime independente com estado durável, Scheduler autenticado e identidade restrita a getIamPolicy e setIamPolicy no gateway, além da leitura necessária do serviço. Valide o encerramento automático e a recuperação sem o processo de abertura ativo. A janela real requer autorização posterior. O Monitor, sua suspensão e sua cota permanecem independentes desse controlador.

## Runtime de encerramento

O Dockerfile inclui somente o servidor de encerramento e seus módulos. O serviço dedicado deve iniciar com RAYTECH_MONITOR_CLOSER=enabled, autenticação IAM obrigatória, mínimo zero e máximo um. O Scheduler envia POST /internal/close-window via OIDC com audiência da URL base e identidade sem chave com roles/run.invoker somente nesse serviço. O corpo contém somente o ID da janela.

O runtime usa credenciais do workload em memória. Limite getIamPolicy, setIamPolicy e leitura do serviço ao gateway exato. Restrinja acesso de objetos no bucket privado existente a control/on-demand-window-v1.json, com get, create e delete para sobrescrita condicional, sem acesso ao objeto de cota. O armazenamento lê a geração exata e escreve com ifGenerationMatch. Vincular o Scheduler exige actAs somente na conta usada para invocação. Nenhuma dessas concessões faz parte do commit.

O job temporário tem custo de aproximadamente US$ 0,003 por dia faturável, antes da franquia. Serviço com cobrança por requisição, armazenamento do objeto, operações, logs, build e imagem são medidos separadamente. Remova o job, a imagem de prova se criada, o serviço temporário e os vínculos específicos após o ensaio.

## Ligação com o Smart Admin

O contrato de navegador aceita somente POST /api/monitorWindow com {action} e token Firebase em memória. O Owner reautentica pelo Google antes de abrir. Owner e Admin ativos podem ler o estado, e somente Owner pode abrir ou fechar. O servidor ainda precisa receber o verificador Firebase de produção com revogação e o adaptador de papel efetivo e perfil ativo. Os controles permanecem inativos enquanto monitorWindowEndpoint for nulo.

O gateway fica privado fora da janela e o encerrador recebe apenas o Scheduler. Para servir o controlador remotamente, falta um endereço HTTPS protegido e alcançável pelo navegador enquanto o gateway estiver privado. A rota não deve ser instalada no encerrador nem exposta com invocação pública sem a proteção de tráfego acordada. Autorização Firebase e o cooldown de 30 minutos protegem a operação de abertura, mas não limitam requisições antes da execução do servidor.

A primeira consulta autenticada requer autorização específica para liberar temporariamente o Monitor. Após validar a proteção do endereço de controle, arme o encerramento independente, abra uma janela e confirme o Monitor suspenso. Em seguida, com a liberação autorizada, submeta uma única consulta Owner/Admin, confirme HTTP 200 e incremento unitário da cota, restaure a suspensão e confirme o fechamento e a cota final.
