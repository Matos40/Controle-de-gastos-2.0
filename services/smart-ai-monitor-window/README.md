# Janela sob demanda

O fluxo administra somente a política IAM do gateway. A API de serviço Cloud Run é usada somente para conferir o UID e se a verificação de invocação está ativa.

A reserva usa escrita condicional por geração e mantém ID, estado, prazo e intervalo mínimo de 30 minutos. O Scheduler precisa estar armado e verificado antes da preparação IAM. A preparação grava um marcador `roles/run.invoker` com condição sempre falsa e guarda o etag resultante na reserva. A abertura usa esse etag exclusivamente, em uma tentativa. Um HTTP 409 não permite renovar o etag da abertura.

O encerramento remove o vínculo exato da janela e substitui seu marcador por outro marcador sempre falso com um ID único. Isso evita voltar à mesma política durante o protocolo. O marcador de encerramento deve permanecer até sua substituição pela preparação da próxima janela. Uma política nova é sempre obtida antes de tentar encerrar novamente, e o estado persistente é relido para descartar callbacks antigos. Outros vínculos e condições são preservados.

O adaptador permite apenas uma identidade de teste fixa e exige configuração explícita mesmo para essa identidade. Ele não implementa abertura pública. Uma prova com marcadores inativos demonstra a concorrência da política sem conceder acesso. Ela não comprova o Scheduler e o armazenamento realizando juntos um encerramento efetivo.

Antes do primeiro ensaio real, conecte o adaptador a um runtime independente com estado durável, Scheduler autenticado e identidade restrita a getIamPolicy e setIamPolicy no gateway, além da leitura necessária do serviço. Valide o encerramento automático e a recuperação sem o processo de abertura ativo. A janela real requer autorização posterior. O Monitor, sua suspensão e sua cota permanecem independentes desse controlador.
