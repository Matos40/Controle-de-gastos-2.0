# Smart Admin oficial

Porte do commit `ad21327` sobre o Raytech CG oficial `8c49637`. O painel oficial ganha a seção **Presença e capturas** com visão geral, presença por conta, histórico geral e histórico por usuário. O Smart AI Monitor existente conserva o próprio histórico. Os novos totais começam na ativação do gateway.

A presença usa a sessão e o cadastro do Smart Login. O servidor usa o plano de `raytechAccountsV334` e o papel ativo de `raytechAdminRolesV334`. O leitor oficial continua aceitando imagens PNG/JPEG/WebP e PDFs de até 10 MB. O fluxo passa pela revisão do Raytech, com os lançamentos simulados disponíveis apenas para conferência.

## Validação isolada

Com Firebase CLI, Java, Node.js 22+ e Playwright instalados, instale as dependências em `server` com `npm ci` e em `validation/production-browser` com `npm install`. Use o Chromium do Playwright ou aponte `RAYTECH_BROWSER_PATH` para um navegador Chromium local. Execute em `server`:

```text
firebase emulators:exec --only auth,firestore --project demo-raytech-smart-admin-oficial "npm run test:emulator"
firebase emulators:exec --only auth,firestore --project demo-raytech-smart-admin-oficial "node --test ../validation/production-browser/smart-admin-oficial.test.mjs"
```

Os ensaios usam as portas 9189 e 8180 e mantêm as métricas no emulador. O teste de navegador usa contas fictícias, a interface oficial e o gateway com o Gemini simulado.

## Resultados do porte

- O teste do leitor oficial no Edge processou um PNG e um PDF com IA simulada. A revisão mostrou os itens fictícios sem oferecer importação. O Smart Admin mostrou duas capturas, duas tentativas concluídas e ambos os custos como indisponíveis.
- A suíte do gateway confirmou presença, autorização, deduplicação, histórico por formato e proteção dos dados brutos. As duas suítes usaram Auth e Firestore nos emuladores e não enviaram chamadas ao Gemini.
- A suíte ampla produziu os mesmos 151 testes aprovados e as mesmas 42 falhas na base oficial e no porte. O inventário do service worker foi verificado para os sete recursos alterados ou acrescentados.

## Configuração do gateway

O cliente lê a origem HTTPS do gateway em `telemetryOrigin` no módulo `js/productionV2/smartAdminTelemetryClient.mjs`. Alterações nessa origem exigem atualizar o inventário do service worker. Configure o gateway com o projeto Firebase e a origem exata do cliente. Para o projeto `raytech-cg-producao`, a origem aceita é `https://matos40.github.io`. O gateway usa o Firebase Admin SDK, o índice em `server/firestore.indexes.json` e coleções de métricas privadas. As regras de `server/firestore.rules` servem aos emuladores.

O gateway registra contagens e metadados operacionais, incluindo o formato do arquivo e as tentativas por captura. Em modo Gemini real, a chave do usuário e o arquivo são encaminhados em memória. Mantenha corpos e cabeçalhos fora dos logs. O provedor padrão é simulado. O modo Gemini exige seleção explícita de até três modelos de visão e usa a tabela de referência configurada para estimar custos quando houver contagens de tokens compatíveis. Custos cobrados pelo provedor exigem uma fonte de faturamento por chamada para aparecer como confirmados.

## Operação em produção

O gateway usa uma identidade exclusiva no Cloud Run do projeto `raytech-3d`. O cadastro e a verificação de sessão ficam no Firebase oficial `raytech-cg-producao`. O gateway lê o cadastro oficial e grava somente em `raytech-3d/smart-admin-production-v1`. As regras de `server/firebase.telemetry.json` bloqueiam clientes diretos apenas nesse banco de métricas.

A admissão mensal no gateway tem limites de 30.000 renovações de presença, 150 capturas e 800 consultas administrativas. Os contadores ficam no banco de métricas e separam os meses em UTC. O Cloud Run tem mínimo zero e máximo de uma instância. O alerta de referência de R$ 5/mês filtra o rótulo `raytech-purpose=smart-admin-prod` e avisa a 50%, 80% e 100% do gasto observado. O alerta não interrompe o serviço automaticamente e pode não incluir custos auxiliares sem o rótulo.

Para suspender novas operações, defina `SMART_ADMIN_ENABLED=false` apenas no gateway da telemetria e confira a resposta HTTP 410. Para retirar a integração do app oficial, volte a origem do cliente para `null` e publique o inventário atualizado do service worker. Ambos os procedimentos preservam o histórico existente. A verificação de lançamento usa o provedor simulado nos emuladores e consultas autenticadas ou de autorização na produção, sem extração paga.

## Captura de teste no app oficial

O botão **Simular captura de teste** em **Smart Admin → Presença e capturas** aparece apenas para Owner quando o gateway recebe SMART_ADMIN_OWNER_SIMULATION=true. O leitor abre em modo de teste e usa uma rota dedicada, sem encaminhar o arquivo ou uma chave à API Gemini. O teste usa um extrato fictício, gera uma tentativa marcada como simulação e impede a importação de lançamentos. Em produção há admissão de uma captura simulada por mês UTC. Defina SMART_ADMIN_OWNER_SIMULATION=false ao terminar o teste para ocultar a ação e suspender novas simulações.
