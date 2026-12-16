# CLAUDE.md

## ⚠️ Base de conhecimento central: D:\Gestao2027\Infra-IA

Antes de qualquer tarefa neste projeto, consulte `D:\Gestao2027\Infra-IA\INDICE_CENTRAL.md`
(documentação, skills, agentes e decisões arquiteturais vigentes). Em especial:
- Banco de dados: `Infra-IA/database/PADROES_BANCO.md` + skill `revisar-ddl.md` (obrigatório antes de DDL)
- Decisões vigentes (Fase 2): `Infra-IA/setes-api/prompt_fase2_gerenciamento_central.md` — JWT usa
  `institutionId` int (nunca `tenantId`), tabelas `tb_institution`/`tb_feature_flag`/`tb_sync_api_key`,
  schemas `setes_<nome>`.
Ao concluir tarefa que gere conhecimento novo, siga `Infra-IA/skills-genericas/atualizar-infra-ia.md`.



This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Quick Commands

```bash
# Development
npm run dev                 # Start with hot reload (tsx watch)
npm run build              # Build TypeScript to dist/
npm start                  # Run compiled JavaScript

# Testing
npm test                   # Run all tests
npm test -- specific.test  # Run specific test file
npm test -- --testNamePattern="pattern" # Run tests matching pattern

# Check
npx tsc --noEmit          # Type check without emitting
```

## Architecture Overview

**setes-api** is a modular multi-tenant Express.js API serving:
- **setes-app** (Flutter web client) via JWT authentication

⚠️ Sincronização com o legado NÃO vive aqui: é o projeto irmão **setes-sync**
(porta 3001) — regra canônica dos dois grupos (setes-app↔setes-api ×
Sincronizador↔setes-sync). Nada de rotas/módulos `/sync` neste projeto
(módulo legado removido em 2026-08-24 por decisão do Valdo).

### Request Flow

```
Health Check (no auth)
    ↓
├─→ /health → 200 OK (always open)
│
└─→ /api/* (Client app endpoints)
    ├─ JWT authentication
    ├─ Feature-flag middleware (per module)
    ├─ Rate limited
    └─ Routes by module (core, erp, admin, etc.)
```

## Code Structure

### Folder Organization

```
src/
├── gateway/           # Middlewares & entry point
│   ├── auth.middleware.ts          # JWT validation
│   ├── feature-flag.middleware.ts  # Module access control
│   ├── rate-limit.middleware.ts    # Per-tenant rate limiting
│   ├── super.guard.ts              # isSuper() — aplicado POR MÓDULO nos cadastros do catálogo central
│   └── router.ts                   # Routes registration (1 cadastro = /api/<modulo> + guard)
├── modules/           # Feature modules — 1 CADASTRO = 1 MÓDULO (simetria com o setes-app)
│   ├── countries/     # countries.{interface,dto,repository,service,controller,routes}.ts
│   ├── states/        # idem (JOIN devolve countryName)
│   ├── cities/        # idem (JOIN devolve stateName)
│   ├── interfaces/    # SÓ LEITURA do registro (tb_interface_has_privilege é escrito pela auth-api — AUTH.E7.P2); a config
│   │                  # da tela segue aqui (o CONFIGURAR é DERIVADO de ter config/campo — D-AU29)
│   ├── privileges/    # SÓ LEITURA (o registro é da auth-api — AUTH.E7.P2)
│   ├── institutions/  # cadeia de entidade fiscal (skill cadastro-entidade-fiscal.md):
│   │                  # cascade em transação única; POST absorveu o onboarding
│   │                  # (cadeia → runMigrationsForSchema → active='N', sem admin nem estruturais — AUTH.E7.P2;
│   │                  # a passagem N→S exige vínculo admin ativo ou convite pendente, senão 422 INSTITUTION_WITHOUT_ADMIN)
│   ├── taxes-ibscbs/  # Registro da reforma tributária do estabelecimento (IBS.E10.P2, migration 090): tb_taxes_ibscbs +
│   │                  # diferimento por tributo (tb_taxes_ibscbs_deferral); a regra aponta por tb_tax_rule.tb_taxes_ibscbs_id
│   │                  # (só registro vivo do mesmo estabelecimento — 422); com regra viva ligada não exclui (409)
│   ├── admin/         # Admin operations (POST /institutions APOSENTADO 2026-07-11 —
│   │                  # onboarding vive no módulo institutions; GET/interfaces/flags ficam)
│   ├── core/          # Tenant info & setup (GET /api/core/menus lê tb_interface)
│   └── erp/           # ERP module stub
├── feature-flags/     # Feature flag system
│   ├── flag.service.ts      # In-memory cache with TTL
│   └── flag.repository.ts   # DB queries
├── migrations/        # Database schema management
├── shared/
│   ├── db/connection.ts     # MySQL pool (decimalNumbers: true — NUNCA remover)
│   ├── address/             # peça independente: tb_address (types/dto/repository —
│   │                        # syncAddresses/listAddresses; recebe conn + entityId)
│   ├── phone/               # peça independente: tb_phone (syncPhones/listPhones)
│   ├── social-media/        # peça independente: tb_social_media
│   ├── fiscal/              # peça independente: tb_person × tb_company (upsertFiscal,
│   │                        # getPerson/getCompany)
│   ├── entity/              # tb_entity + entity-fiscal.ts (COMPOSIÇÃO da cadeia de
│   │                        # entidade fiscal: saveEntityFiscalChain, getEntityFiscalFull,
│   │                        # entityFiscalBody+withFiscalRefinements) + index.ts (barrel
│   │                        # '@shared/entity'); peças NUNCA importam entity/ — só a
│   │                        # composição importa as peças; concretos consomem o barrel
│   ├── ibscbs-calculation/  # peça PURA: motor próprio de IBS/CBS do item de mercadoria (D-IB132;
│   │                        # regular por fora/por dentro, Simples no DAS, totais). Centavos inteiros e
│   │                        # milionésimos; sem banco/relógio/import de outra peça (cerca
│   │                        # ibscbs-calculation-fence); vetores neutros em __tests__/vectors/ibscbs.
│   │                        # Chamam: ibscbs-simples-das/-rate (Simples), ibscbs-rate e ibscbs-regular (regular) e taxes-ibscbs
│   │                        # (o cadastro do registro da reforma converte o percentual de diferimento — IBS.E10.P2, Q-CLS14)
│   │                        # IBS.E9.P3 (D-IB133 a D-IB136): a regra de tributação traz a classificação
│   │                        # (peça `ibscbs` em tax-rule, tb_tax_rule_ibscbs, só o cClassTrib) e o
│   │                        # faturamento a grava por item (tb_order_item_ibscbs, migration 083) — sem
│   │                        # valor. Mercadoria com regra sem classificação vigente NÃO fatura (422)
│   │                        # IBS.E10.P2: o elo da regra com o registro da reforma é tb_tax_rule.tb_taxes_ibscbs_id (migration
│   │                        # 090, campo selector.taxesIbscbsId); a peça `ibscbs` segue até o IBS.E10.P3/P5
│   │                        # IBS.E9.P5 (D-IB138 a D-IB141): o Simples no DAS de 2027 em diante — `ibscbs-simples-rate`
│   │                        # (percentual do mês por estabelecimento, tb_establishment_simples_rate), `ibscbs-simples-activity`
│   │                        # (cAtivSN: padrão em tb_entity_tax, exceção em tb_merchandise) e `ibscbs-simples-das` (quando vale
│   │                        # e a declaração do item, tb_order_item_ibscbs_simples, migration 084). Piso 2027-01-01 no código
│   │                        # (a config `billing/ibscbs_simples_start` só adia); sem o percentual do mês o faturamento RECUSA (422)
│   │                        # IBS.E9.P4 (D-IB143 a D-IB145): o regime regular (CRT 3) calcula já em 2026, por fora — `ibscbs-rate`
│   │                        # (alíquotas datadas, setes_central.tb_tax_ibscbs_rate, script sql/81) e `ibscbs-regular` (quando vale,
│   │                        # o que recusa e a declaração do item: base em tb_order_item_ibscbs.base_value e uma linha por tributo
│   │                        # U/M/C em tb_order_item_ibscbs_tax, migration 085). Recusa (422) CST fora de 000/200, sem presença no
│   │                        # modelo 55, redução desconhecida e sem alíquota vigente (a CBS de 2027 não tem linha); a redução vem do
│   │                        # catálogo (pRedIBS/pRedCBS); a carga do catálogo passa a gerir o modelo 55
│   ├── tax-rule/            # regra de tributação de mercadoria: seletor (tb_tax_rule) + 6 peças 1:1 (pieces.ts) e o match.
│   │                        # GRUPO.E7.P2 (PM-30): chave (id, institution) na regra e nas peças, migration 086 — matriz e
│   │                        # filial no mesmo schema com o mesmo id (TRB_CODIGO pelo setes-sync); toda leitura e escrita de
│   │                        # peça leva o par, e o id novo do cadastro nasce por institution
│   ├── taxes-ibscbs/        # peça do registro da reforma (IBS.E10.P2): os CHECK conferidos no boot, deferralRateText (o
│   │                        # percentual de diferimento pelo motor), a leitura travante do registro vivo (o elo da regra) e a
│   │                        # contagem das regras ligadas (409 na exclusão). Só lê e trava; o escritor é o módulo taxes-ibscbs
│   ├── product-kind/        # tipo do produto (tb_product.kind): P, M, C (uso e consumo) e S; mercadoria = P/M/C
│   │                        # (PROD.E11.P1 — ERP-DESKTOP-SINCRONIZADOR#8, D-PR79/D-PR80). Lista, guardas e o predicado
│   │                        # SQL merchandiseKindSql() saem do MESMO array; CHECK binário ck_product_kind (migration 087)
│   │                        # conferido no boot (assertProductKindChecks). Peça pura (não importa outra peça)
│   ├── field-config/        # adaptador FINO do motor de campos (CAMPO.E10.P1 — D-CF6/D-CF10): a regra pura (catálogo × ajuste do
│   │                        # cliente e a conferência do salvar) é a biblioteca `auth-api/fields` (pacote `vendor/auth-api-X.Y.Z.tgz`,
│   │                        # cerca auth-api-package-fence; desde o AUTH.E7.P1); aqui só a leitura, o cache TTL e o 400 REQUIRED_FIELDS
│   ├── errors/http-error.ts # Custom HTTP error class
│   ├── http/controller-utils.ts # handleError + parseId (todo controller usa)
│   ├── logger/logger.ts     # Simple console logger with timestamps
│   └── types/express.d.ts   # TypeScript augmentation for req.tenant
├── app.ts            # Express app configuration
└── server.ts         # Server bootstrap
```

### Module Pattern (Routes → Controller → Service → Repository)

**Cadastros seguem o padrão simétrico com o setes-app** — regras completas e
checklist em `D:\Gestao2027\Infra-IA\setes-api\ARQUITETURA_MODULOS_API.md`
(LER antes de criar/alterar módulo de cadastro). Resumo:

- `<m>.interface.ts` tipos Row/Input · `<m>.dto.ts` Zod · `<m>.repository.ts` SQL
  · `<m>.service.ts` regra (404/409/MAX+1) · `<m>.controller.ts` HTTP ↔ service
  · `<m>.routes.ts` router fino + Swagger
- "Super" NÃO é módulo — nem pasta, nem URL: é só agrupador de menu no app. A URL
  segue o módulo: `/api/<modulo>` espelha `/home/<modulo>` (ex.: /api/countries).
  Guard POR MÓDULO no gateway: `router.use('/countries', superGuard, countriesRoutes)`
- Módulo nunca importa módulo; compartilhado vai para `shared/`
- Módulos legados (admin, core, erp) ainda usam Repository → Service → Routes
  sem controller/dto separados — migrar quando forem tocados

## Authentication & Authorization

### JWT (Client Apps)

All `/api/*` routes require JWT in header:
```
Authorization: Bearer <jwt_token>
```

**Payload shape** (`InstitutionPayload` em `src/shared/types/express.d.ts`; PADROES_BANCO §7):
```typescript
{ institutionId: number, userId: number, role: string, schemaName: string }   // role: super | admin | user …
```

**Assinatura RS256 com `kid`** (D-F13 — F2a, etapa A2, 2026-10-12): peça ÚNICA `@shared/auth/product-token`
(assina e verifica; token FINAL × token de SELEÇÃO com marca própria; `exp` obrigatório). O setes-api tem a chave
PRIVADA; nfse-api/nfe-api só a PÚBLICA. HS256/`JWT_SECRET` aposentados — sem a chave o boot NÃO sobe. Testes assinam
pelo `testToken` (`src/test-setup/test-token.ts`; par de TESTE gerado pelo setup do jest). NUNCA segredo em script versionado.

**Licença × privilégio** (D-F37, revista pela A-PV1 e pela D-PV62): as guardas de ação (`@shared/auth/require-privilege`) conferem a
interface CONTRATADA para todos menos o super (A-PV1); super e admin dispensam a CONCESSÃO (o admin, menos nas telas delegáveis do Super —
D-PV11), mas NUNCA o REGISTRO: só passam em par que existe em `tb_interface_has_privilege` (D-PV62 — verbo conferido sem seed = negado a
todos até o seed; a cerca da D-PV51 e o `check:privileges` barram antes de publicar).

**Veredito de acesso = UMA peça (costura A1 da frente auth-api — D-AU3/D-AU6/D-AU8, 2026-10-31)**: a regra "usuário U pode o verbo V
na interface I" mora numa pilha de VIEWS (`setes_central.vw_user_link`/`vw_interface_catalog` — script `sql/70`; `<schema>.vw_user_reach`
/`vw_user_access` — migration 075), lida VIVA (sem cache) pela biblioteca `fiscal-api/access`; aqui só o adaptador `@shared/access`
(o único que importa o subpath — cerca `f2a-fiscal-api-fence`). `require-privilege`, `module-privilege-gate`, políticas e o MENU leem por
ele; nenhum SQL próprio de `tb_user_has_privilege`/`tb_institution_has_interface` para decidir. O `authMiddleware` lê a SESSÃO viva em
toda rota (401 `SESSION_REVOKED`; o `role` do token é trocado pelo perfil vivo — D-UC9). Boot recusa subir sem as views do `sql/70`
(`assertAccessViews`). Prova da semântica: `scripts/prove-user-access-views.ts` (banco descartável). Na suíte, a leitura da sessão é
dublada globalmente (`src/test-setup/access-session.mock.ts`) e o veredito responde por `src/test-setup/access-model.ts`.

**Desde o AUTH.E7.P2 (T6)** o texto das views POR SCHEMA (`vw_user_reach`/`vw_user_access`) é da auth-api: o runner aplica o
`tenantViewStatements` de `auth-api/access-views` em TODO schema a CADA execução (`CREATE OR REPLACE`, depois das `.sql`, também sem
migration pendente — `applyTenantViews`), e o boot (`assertAccessSchemaViews`) confere as colunas pelo `VIEW_COLUMNS` do pacote. As
migrations 075/076 ficam no histórico; o vetor `auth-api/access-views-vector.json` é o texto de referência (provas em
`auth-e7-p2-tenant-views.test.ts` e `.live.test.ts`).

**Privilégio POR ESTABELECIMENTO (D-GE3, migration 076 — setes-api:GRUPO.E3.P1)**: `tb_user_has_privilege` tem `tb_institution_id` na
chave (usuário, institution, interface, privilégio) e a `vw_user_access` só aceita a concessão da MESMA institution do alcance: com o
grupo (filial no mesmo schema), o privilégio da matriz NÃO vale na filial. Todo SQL de produto que toca a tabela nomeia a institution
(cerca `grupo-e3-privilegio-por-estabelecimento.test.ts`). A 076 preenche a concessão antiga com a ÚNICA institution viva do schema e
PARA (erro 1242) se houver duas — escolher seria decisão do Valdo.

### A escrita de acesso é da auth-api (setes-api:AUTH.E7.P2 — janela A2; D-AU25…D-AU41)

- **Escritores fora (T1)**: o setes-api não grava o registro (`tb_interface`, `tb_privilege`, `tb_interface_has_privilege`), o vínculo
  (`tb_institution_has_user`), a licença (`tb_institution_has_interface`) nem a concessão (`tb_user_has_privilege`); as rotas de
  LEITURA ficam. O cadastro de usuário grava só a pessoa e o e-mail de login (D-AU33). A cerca `auth-e7-p2-access-write-fence.test.ts`
  reprova SQL do `src` que escreva nessas tabelas; a exceção é `src/modules/auth/` até a janela (o aceite do convite no 1º login — o
  `/auth/*` sai no `auth-api:AUTH.E2.P7.T4`), com os escritores de hoje contados (um novo ali também é vermelho).
- **CONFIGURAR derivado (T2, D-AU29)**: salvar/apagar config não toca o registro; o par vem da `vw_interface_privilege` (config ou campo
  vivo ⇒ CONFIGURAR).
- **Duas contas (T3)**: o app conecta com `DB_USER`; migrations, gatilhos e scripts de banco pela conta de MIGRAÇÃO
  (`DB_MIGRATION_USER`/`DB_MIGRATION_PASSWORD`, só em `src/migrations/migration-pool.ts` — sem ela o boot NÃO sobe, nunca cai para
  `DB_USER`). O GRANT documentado é `ops/grants.sql` (por schema de cliente e por tabela no central; o schema novo recebe o GRANT no
  onboarding; os que já existem, por `scripts/grant-tenant-schemas.ts` no ato da janela). A migration `091_access_write_freeze.sql`
  cria em cada schema os gatilhos de lista POSITIVA (`auth_api`, `setes_migration`) na licença e na concessão (errno 1644
  `AUTH_A2_ACCESS_FROZEN` para as outras contas); o boot confere o corpo (`assertAccessFreezeTriggers`) pela conta de migração.
- **A declaração do que o código opera é da auth-api (T7, D-AU38)**: `CONSUMED_PRIVILEGES`, `RESERVED_PRIVILEGES` e
  `APP_INTERFACE_ROUTE_KEYS` SÃO o `auth-api/registry-declaration.json` do pacote (lido só por `src/shared/auth/registry-declaration.ts`).
  Par novo, consumidor novo ou tela nova no app = a auth-api regera a declaração e publica o pacote; aqui só se troca o `vendor/`. A
  cerca `privilege-catalog-fence` confere o código (a tabela do roteador, as primitivas, a nfse-api e o app) CONTRA a declaração, par a
  par e com os consumidores `api`/`nfse`/`app` exatos (o `nfe` é da cerca da auth-api); o CONFIGURAR da engrenagem do app é `derivedBy`
  (D-AU39): o registro não o exige (`registryRequires`).
- **Testes AO VIVO** (`*.live.test.ts`, fora do `npm test`): `npm run test:live -- <arquivo>` e `npm run test:grants`, só em
  descartáveis (`setes_adv_e7p2_*`, `auth_api_adv_e7p2`, conta `setes_adv_e7p2_app`) — o servidor do dev é o mesmo do banco vivo.

### Recuperação de senha, aviso ao dono e SMTP (Q-PV38 / D-RS4 / D-RS5 — 2026-10-18/21)

`POST /auth/recovery-password` + `/auth/change-password` com o PEDIDO DE TROCA DE SENHA em `setes_central.tb_user_password_reset`
(sql/67 — o boot NÃO sobe sem a tabela): 5 erradas esgotam o código, 3/h e 10/24 h por conta, resposta neutra com piso de 700 ms (D-EA43),
código como HMAC. **D-RS4**: quando um código esgota ou o teto é atingido, o DONO recebe e-mail neutro (no máximo 1/h — fato na irmã
`tb_user_password_reset_notice`, também do sql/67). **D-RS5**: em PRODUÇÃO (`NODE_ENV=production`) o SMTP é OBRIGATÓRIO — o boot
recusa subir sem `SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASSWORD/SMTP_FROM` completos (`assertMailerReady`); em dev sem SMTP o código vai
ao LOG. Valores reais só no `.env` vivo (Valdo). Pré-voo: `scripts/pre-deploy-tz-check.ts` confere config + conexão SMTP sem enviar.
**D-EA21**: o DESTINATÁRIO de todo e-mail da casa nunca vai inteiro ao log — todo log que cita destinatário usa `maskEmail` (que
mascara TODO endereço, inclusive de valor gravado em lista) e todo erro de envio passa por `mailErrorForLog` (ambos da `@shared/mailer`;
o nodemailer põe o endereço na mensagem e em `response`/`rejected`); as três rotas públicas de `/auth` também nunca logam o `err` cru
(o erro do mysql2 traz o `sql` com o e-mail digitado). FORA da regra, por ora: o remetente (`SMTP_FROM`/`SMTP_USER`, mostrado no boot e
no ensaio para conferência) e o erro de banco das demais telas (`handleError` — D-EA25: frente própria "dado pessoal no log").
**D-EA26**: a `sendMail` só manda para UM endereço válido — o valor APARADO (só o espaço do FIM — D-EA27, a mesma igualdade do login; outro branco nas pontas = recusa) passa no `z.string().email()` do cadastro e é ele que vai ao
transporte (`singleMailAddress`); lista, nome + endereço, quebra de linha ou não-texto = `MailRecipientRejectedError`
(`MAIL_RECIPIENT_INVALID`), ANTES do transporte e do modo dev, para TODO e-mail da casa. Quem chama trata como falha de envio (a
recuperação segue neutra; em produção o código não vai a lugar nenhum). Nenhuma outra regra de endereço: quem precisa decidir antes usa
o mesmo predicado (a escolha do e-mail de login do Super — `pickLoginEmail` — já usa).
Detalhes: `Infra-IA/prompts/prompt_privilegios_interfaces.md` §13 (§13.8 publicação, §13.10 execução de 2026-10-21).

### Login com limite POR CONTA, resposta única e alarme (Ondas 1+2 do endurecer — D-EA1…D-EA4/D-EA6/D-EA11/D-EA14/D-EA15, 2026-11-05)

`POST /auth/login` (`auth.service.ts` `login` → `judgeLoginAttempt`; `Infra-IA/prompts/prompt_endurecer_autenticacao.md`, protocolo do §P.3):
- **Limite por conta (D-EA1/D-EA2)**: 10 senhas erradas em 15 min (janela DESLIZANTE) bloqueiam a conta até a falha mais velha envelhecer —
  sem botão de desbloquear; durante o bloqueio até a senha CERTA é recusada; vale para todo perfil, Super inclusive. O fato é
  `setes_central.tb_user_login_failure` (script `sql/74` — o boot NÃO sobe sem ela: `assertLoginLockReady`), só falhas, append-only,
  `seq` MAX+1 sob a trava da linha do usuário (`lockUserCredential` — o serializador de TODO fato da credencial, ex-`lockUserForPasswordReset`).
  Trocar a senha (código, script do Super) NÃO desbloqueia — a contagem nunca filtra por `password_set_at` (conhecimento negativo).
- **Protocolo**: busca da conta → PRÉ-FILTRO sem trava (bloqueada = recusa sem conferir a senha e sem travar) → senha conferida FORA da
  trava (`checkPassword`, scrypt assíncrono, tempo constante — `@shared/auth/password`) → transação: trava (WAIT 5) → hash travado ≠ conferido = reconfere →
  contagem refeita → errada grava a falha; certa: inativo/sem vínculo = recusa sem gravar, senão o token é ASSINADO com a trava segura. 1205
  = recusa neutra (nunca 409); 1213 reexecuta e, esgotado, recusa + alarme com ref. Conta sem credencial e e-mail inexistente: nenhuma linha.

### Hash da senha = scrypt (Onda 4 do endurecer — D-EA9/D-EA17/D-EA18, 2026-11-07)

- A ÚNICA peça que grava e confere senha é `@shared/auth/password`: `hashPassword` (todo escritor — cadastro de usuário, admin do onboarding,
  troca pelo código, script do Super) e `checkPassword` (login, "igual à atual" da troca). Formato `scrypt$N=…,r=…,p=…$<sal b64>$<hash b64>`
  (≤ 93 caracteres, cabe no `varchar(100)`); peso VIGENTE só em `SCRYPT_CURRENT` (`N=2^15,r=8,p=3` — provisório até a medição no servidor
  real, D-EA17); `maxmem` explícito (sem ele o Node recusa o peso). Valor gravado fora das formas = recusa neutra + alarme, nunca cálculo.
- **NUNCA `scryptSync`** e nunca o hash sob a trava da linha nem com conexão do pool presa: o scrypt leva centenas de ms no pool do libuv —
  calcula-se ANTES da transação (cercas no `password-scrypt-d-ea9.test.ts`).
- **MD5 legado**: só conferido; o login CERTO e ADMITIDO regrava em scrypt (e senha de peso antigo no peso vigente) na MESMA transação, por
  compare-and-set (`rehashPassword` — a exceção nomeada da cerca D-EA7: NÃO grava `password_set_at`, a sessão não cai). A regravação mata o
  código de recuperação aberto daquela conta (HMAC amarrado ao hash). A suíte grava no peso leve `N=2^14,p=1` (`test-setup/scrypt-weight.ts`).
- **Piso das recusas = 700 ms** (D-EA43 — login, troca pelo código e pedido do código; acima do p99 de uma conferência scrypt no dev); a
  conta inexistente NÃO calcula hash falso. Sob carga (inclusive provocada pelo atacante) o tempo volta a distinguir — LIMITE CONHECIDO até
  a medição no servidor real (D-EA45).
- **Quem paga scrypt**: no login, só a conta com falhas gravadas + tentativas EM ANDAMENTO < 10 (D-EA44 — contagem em memória por
  processo; acima, a recusa sem calcular); na troca pelo código, só a conta com código ABERTO, no prazo e não esgotado (D-EA46 — leitura
  sem trava antes dos dois cálculos).
- Medição: `scripts/measure-scrypt.ts` (rodar no SERVIDOR REAL antes de fechar o peso e o piso das recusas — H11); prova em schema
  descartável: `scripts/prove-scrypt-migration.ts`.
- **Uma resposta (D-EA6)**: toda recusa = a MESMA 401 `{ error: 'Email ou senha inválidos' }` (o "Usuário inativo" e o 403 morreram), depois
  do piso `LOGIN_REFUSAL_FLOOR_MS` (só nas recusas — A-EA4); `email`/`password` que não são texto = 400. O motivo real vai só ao LOG: UMA
  linha `Login recusado (D-EA11)` por recusa, com e-mail MASCARADO, IP, motivo e instante — nunca a senha.
- **Aviso ao dono (D-EA3/D-EA14/D-EA15)**: na falha que leva a janela a 10, vaga horária em `tb_user_login_block_notice` (sob SAVEPOINT — a
  falha do aviso nunca desfaz a 10ª falha) e e-mail neutro ao e-mail de login GRAVADO depois do COMMIT, em segundo plano.
- **Alarme global (D-EA4, `login-watch.ts`)**: contador em MEMÓRIA de toda recusa (inclusive e-mail inexistente): > 100/min ou > 30 contas
  distintas em 5 min → `[ALARME LOGIN]` no log + `recordCrash` + e-mail à operação, no máximo 1 a cada 15 min; NUNCA bloqueia. **`OPS_ALERT_EMAIL`
  é OBRIGATÓRIO em produção** (o boot recusa subir sem ele válido — `assertOpsAlertReady`; o pré-voo confere); fora de produção vazio = só log.
- Prova ao vivo em schema descartável: `scripts/prove-login-lock.ts` (50 erradas paralelas = 10 linhas; contas em paralelo sem deadlock;
  EXPLAIN da janela; trava S das FKs de negócio — o login da conta espera até 5 s e, passado isso, recusa: limite aceito até a A2).

### Senha perdida do SUPER — procedimento do OPERADOR (D-PV46 + D-RS7/D-RS13/D-RS14/D-RS16; exceção explícita — PADROES §3.1)

Nenhuma porta HTTP redefine a senha do Super — nem de ninguém com credencial: D-PV48 (2026-10-27) — depois de criada a credencial, só o
titular troca, pela recuperação (o `PUT /api/users/:id` recusa `password` com 409 `PASSWORD_OWNER_ONLY`; conta SEM senha vinda do sync
recebe a 1ª uma vez — A-PV23). Ninguém define a senha de OUTRO pela tela — nem um Super a de outro Super. Este script é a ÚNICA exceção
(A-PV22): quando o Super perdeu a senha e o e-mail de recuperação não resolve, o operador roda NO SERVIDOR, com o `.env` do destino:

```bash
npx tsx --require tsconfig-paths/register scripts/reset-super-password.ts                     # ENSAIO: lista o(s) Super(s), nada gravado
npx tsx --require tsconfig-paths/register scripts/reset-super-password.ts --vai               # redefine o ÚNICO Super ativo
npx tsx --require tsconfig-paths/register scripts/reset-super-password.ts --user-id 7 --vai   # 2+ Supers ativos: nomeie o alvo (ou --email <login>)
```

- **Alvo (D-RS7)**: com um só Super ativo, ele é o alvo implícito; com 2+ ativos o script só redefine o alvo NOMEADO por `--user-id` ou
  `--email` — sem nome, recusa (nunca escolhe sozinho).
- **Quem pode ser alvo (D-RS14/D-RS16)**: só Super = vínculo `kind='super'` na institution 1, com usuário E vínculo ativos (o mesmo
  predicado do login). Admin, outra conta e Super inativo são recusados sem escrita; o script NUNCA reativa (reativar é ato de outro Super
  pela tela de Usuários; o ÚNICO Super inativo só sai por SQL manual do operador — limite conhecido). Super SEM e-mail de login também é
  recusado sem escrita (D-EA20 — o login é pelo e-mail: a senha nova não serviria; cadastre o e-mail antes), conferido sob a trava.
  **O e-mail de login é UM, por UMA regra** (D-EA23 — peça `pickLoginEmail`): o 1º e-mail de login vivo que, aparado, é um endereço válido
  pelo `z.email()` do cadastro; a lista, o ensaio e o ATO (sob a trava) usam a peça, e o aviso vai ao e-mail que o ato escolheu.
- **O ato**: senha inicial aleatória (16 caracteres) gravada pela MESMA peça do login (sob a trava da linha do usuário — mata o código de
  recuperação aberto; grava `password_set_at` — D-EA7, as sessões abertas do Super caem), **impressa UMA vez** no terminal (nunca em
  log/arquivo/banco); o LOG do script registra quem rodou (usuário do SO + host), quando, o id e o e-mail mascarado — como TODO log de
  e-mail da casa (D-EA21: `maskEmail`/`mailErrorForLog` da `@shared/mailer`; o transporte recebe o endereço inteiro); `tb_user` não ganha
  `kind`/`updated_by` (D-RS15). O ENSAIO mostra o estado do SMTP e diz se o alvo está INATIVO (o `--vai` recusa, com a saída real).
- **Aviso ao Super (D-RS13)**: depois de gravar, e-mail NEUTRO ao e-mail de login gravado ("sua senha foi redefinida pelo operador em
  <instante na zona da Setes>; se não reconhece, avise") pela `@shared/mailer`, sem link e sem a senha, só para UM endereço válido;
  falha do envio = log, a troca fica. **O aviso sai ANTES de a senha aparecer** (D-EA19 — o sinal fora da máquina precede a entrega do
  segredo); a espera tem teto TOTAL de 60 s (D-EA24 — `SUPER_NOTICE_CAP_MS`; os tetos do SMTP contam só silêncio): estourado, "NÃO
  CONFIRMADO (pode ainda sair)" e a senha aparece — o envio segue em segundo plano e o desfecho tardio vai ao log (o processo só termina
  quando o servidor de e-mail responder ou desistir); Ctrl+C na espera deixa a senha trocada e desconhecida — rodar de novo.

Entregar a senha ao titular por canal seguro; ele define a própria em seguida. Roteiro de operação definitivo nasce com a Onda 4 (deploy) —
até lá, esta nota. Na A2 o script muda para a auth-api com os outros escritores da credencial (D-AU6/D-RS15).

### Chave do Sincronizador

O módulo `institutions` ADMINISTRA a `setes_central.tb_sync_api_key` (emissão da
chave por institution — D12), mas quem CONSOME a chave é o setes-sync. Nenhuma
rota deste projeto autentica por X-Api-Key.

## Feature Flags

Located in MySQL `feature_flags` table. Each tenant has per-module toggles.

**How it works**:
1. Feature flag middleware extracts module key from URL (e.g., `/api/erp/status` → `erp`)
2. Calls `isModuleEnabled(tenantId, moduleKey)`
3. If not enabled and user is not setes_admin, returns 403

**Cache**: In-memory with TTL (default 60s, configurable via `FLAG_CACHE_TTL_MS`)

## Multi-Tenant & Database Schemas

Each client has its own MySQL schema (e.g., `schema_tenant_001`, `schema_beta`).

**Connection flow**:
```typescript
const conn = await getConnection(schemaName) // Uses `USE schema_name`
const [rows] = await conn.query('SELECT * FROM table')
conn.release()
```

Central database (`setes_central`) holds:
- `tenants` table (schema names, client metadata)
- `feature_flags` table (per-tenant module toggles)

## Rate Limiting

Uses `express-rate-limit` with **per-tenant keying**:
- **Window**: 60 seconds
- **Max requests**: 300 per tenant
- **Anonymous/unauthenticated**: Falls back to IP address

## Environment Variables

```bash
PORT=3000
JWT_PRIVATE_KEY_PATH=./secrets/jwt/setes-api.private.pem   # RS256 (D-F13) — ver .env.example
JWT_KID=default
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=password
DB_MIGRATION_USER=setes_migration   # conta de MIGRAÇÃO (runner, gatilhos, scripts de banco) — AUTH.E7.P2; sem ela o boot não sobe
DB_MIGRATION_PASSWORD=...
DB_NAME=setes_central
FLAG_CACHE_TTL_MS=60000
```

## Testing Notes

- Jest preset configured in `package.json` with path alias mapping
- Tests use `supertest` for HTTP assertions
- `ts-jest` handles TypeScript compilation

Example test:
```typescript
import request from 'supertest'
import app from '../app'

describe('GET /health', () => {
  it('returns status ok', async () => {
    const res = await request(app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('ok')
  })
})
```

## Common Workflows

**Adding a new API endpoint**:
1. Create file in `src/modules/[module]/[module].routes.ts` (or edit existing)
2. Implement repository query in `[module].repository.ts`
3. Add service logic in `[module].service.ts`
4. Register route in `src/gateway/router.ts` if new module
5. If new module needs feature flag: add entry to `feature_flags` table

**Debugging requests**:
- Check `src/shared/logger/logger.ts` — log middleware calls and errors
- Verify `req.tenant` is set after auth middleware
- Check feature flags cache with `FLAG_CACHE_TTL_MS`

## Key Files to Know

| File | Purpose |
|------|---------|
| `src/app.ts` | Express setup, middleware order, JWT routing |
| `src/gateway/router.ts` | All `/api/*` route registrations |
| `src/shared/db/connection.ts` | MySQL pool and schema switching |
| `src/shared/types/express.d.ts` | `req.tenant` type definitions |
| `.env.example` | Template for all environment variables |
