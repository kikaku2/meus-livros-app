# Meus Livros

App pessoal (pt-BR) para anotar livros **lidos**, **lendo** e **quero
ler** — capa, autor, nota de 0 a 10, gêneros com filtro, progresso de
páginas e estatísticas. Nos moldes do Meus Jogos, mas para livros, e
rodando em **dois aparelhos com acervos separados** (sem conta, sem
sincronização, sem nuvem): o Redmi Note 12S do Vinicius (Android) e um
iPhone 12 de outra pessoa.

## Arquitetura: um núcleo web, duas cascas

- **Núcleo único** em `web/` (HTML/CSS/JS puro, sem dependências).
  Dados só no aparelho, em **IndexedDB** (fallback `localStorage`).
  Internet só na busca de capa/dados, quando o usuário pede.
- **Android (Redmi):** APK com WebView e os assets embutidos
  (`assets/www`, copiados de `web/` pelo `build.sh`).
  Package próprio `com.vinicius.meuslivros`, keystore próprio em
  `debug.keystore` (**não apagar** — é ele que permite instalar as
  próximas versões por cima preservando a biblioteca).
  Ponte nativa mínima em `MainActivity.java`: salvar backup pelo
  seletor de arquivos do Android (SAF) e seletor de arquivos para
  importar JSON / foto da galeria. minSdk 26, targetSdk 34.
  Única permissão: INTERNET (busca de capas).
- **iPhone 12:** o mesmo `web/` como **PWA instalável** (manifest,
  service worker, `apple-touch-icon`, safe-area/notch, inputs com
  fonte ≥16px para o Safari não dar zoom, `100dvh`). Para instalar:
  abrir o endereço HTTPS no Safari → Compartilhar → **Adicionar à
  Tela de Início**. Depois do primeiro acesso funciona offline
  (service worker), exceto a busca de capas.
  **Publicada** em https://kikaku2.github.io/meus-livros-app/
  (GitHub Pages, repo público `kikaku2/meus-livros-app`, arquivos em
  `deploy/`). A origem **não pode mudar**: é ela que guarda o acervo
  do iPhone. O snapshot do GitHub não aceita binário, então os PNGs
  de ícone não sobem como arquivo: desde a v2.3 o `apple-touch-icon`
  (180×180) e os ícones 192/512 do manifest vão **embutidos em data
  URI** no HTML/manifest (o iOS ignora SVG no apple-touch-icon).
  Para o ícone novo aparecer num atalho já criado, pode ser preciso
  remover o atalho da Tela de Início e adicionar de novo pelo Safari
  (o acervo fica na origem e não se perde nisso).

Por que não Android nativo + PWA separada? O núcleo único evita manter
duas UIs e dois formatos de dados; a casca WebView se mostrou viável
para import/export (SAF + file chooser) e a busca de capas funciona
via `fetch` porque o Open Library responde com CORS liberado
(`access-control-allow-origin: *`, verificado em 2026-12-28).

## Estado atual: v2.5 (2026-12-28, visual clean)

Proposta visual aprovada pelo Vinicius antes de programar; mudança
só de apresentação/organização, nenhum recurso removido:

- **Cabeçalho de uma linha**: ☰ à esquerda, "Meus Livros" discreto
  no centro, ▦ e ◐ à direita. Sem título gigante, sem kicker e sem
  resumo de contagens na home (o resumo continua no menu ☰ e nas
  estatísticas).
- **Busca em pílula** e **abas em texto com sublinhado** na ativa
  (roláveis, contagens discretas), sem pílulas pesadas.
- **Meta do ano em uma linha** ("Meta de 2026 · 29 de 50 livros")
  com barrinha fina; sem meta, convite discreto de uma linha.
  Toque leva às estatísticas/meta.
- **Home com 2 prateleiras na frente** (Continuar lendo, com
  progresso e ▶ de sessão; Próximos da fila, com 🎲 sortear
  discreto no título). Top notas, Favoritos, Lidos recentes e
  Citações ficam em **"Mais da biblioteca" recolhível** (fechada
  por padrão, lembra a escolha entre aberturas nas configurações),
  cada uma com "ver tudo" como antes. A citação em destaque
  (favorita primeiro) aparece discreta acima da seção e não se
  repete na prateleira de citações.
- **Banner de backup fino**, de uma linha dispensável ("Agora não"
  continua adiando 7 dias); com o backup automático do Android ele
  praticamente não aparece.
- **Filtros, ordenação e Capas/Grade/Planilha só nas listas**,
  nunca na home; nas listas, chips menores e cartões sem moldura
  (a capa manda), com respiro maior.
- **FAB circular "+"** simples; menos selos sobre as capas da home
  (só progresso, #N da fila e ★ nota em Top notas).
- Mesma estrutura nos 3 temas; detalhe hero, menu ☰ recolhível,
  sessão, citações, diagnóstico e backup automático intactos.
  Alvos de toque ≥40px, foco visível, `prefers-reduced-motion`.

Testes da lógica pura: **135 verificações** (inclui o layout da
home clean). Harness de 1.000 livros sem regressão estrutural
(home = prateleiras+meta+citações via `homeLayout`).

### v2.4 (caminho do nota 10)

Três frentes aprovadas pelo Vinicius:

- **🩺 Diagnóstico + teste guiado** no menu ☰ (seção expansível):
  versão, aparelho genérico, nº de livros, último backup,
  armazenamento persistente, aberto como app instalado ou no
  navegador, sessão em andamento; checklist marcável (ícone na
  Tela de Início, abrir pelo ícone, livro de teste, backup, fechar
  e reabrir) e botão **Copiar diagnóstico** com resuminho sem
  títulos nem dados pessoais, pra mandar pra quem cuida do app.
- **Backup automático**: até **3 cópias internas datadas**
  (snapshots) nos dois aparelhos, criadas ao abrir quando algo
  mudou e a última tem >24h, restauráveis na seção de backup
  (restaurar guarda a situação atual antes). No Android, ainda
  **exportação automática semanal** para `Downloads/MeusLivros`
  via MediaStore, sem permissão ampla (Android 8/9: pasta de
  Downloads do próprio app), mantendo os 4 arquivos mais recentes,
  com interruptor na seção de backup. No iPhone o iOS não deixa
  gravar arquivo silenciosamente: cópias internas + lembrete +
  exportação manual em 1 toque (explicado na tela). A data do
  último backup reflete manual ou automático.
- **Desempenho com acervo grande**: harness sintético de 1.000
  livros em `tests/perf-harness.js`. Medido neste ambiente
  (mediana): home (prateleiras+meta+citações) ~4 ms, ordenar
  1.000 por título ~2,3 ms (antes ~5,5), busca repetida ~1–1,4 ms
  (antes ~5,5–5,9, com cache do texto pesquisável), estatísticas
  ~0,4 ms, backup JSON de 1.000 livros ~1,7 MB. O gargalo real era
  renderizar 1.000 cards de uma vez: as listas agora renderizam
  em **levas de 60** com botão "Mostrar mais" (rolagem preservada;
  busca/filtros/ordenação reiniciam a leva). Capas preguiçosas em
  todos os modos.

Testes da lógica pura: **131 verificações**.

### v2.3 (sessão cronometrada, citações, ícone iPhone)

Três melhorias aprovadas pelo Vinicius:

- **Sessão de leitura com cronômetro**: botão **▶ Ler agora** no
  detalhe de livro em Lendo e atalho ▶ na prateleira Continuar
  lendo. Uma sessão por vez, persistida (fechar o app não perde:
  ao reabrir, banner "Retomar" com o tempo real, pausas
  descontadas). Ao encerrar, pergunta a página final, registra no
  diário, atualiza o progresso e mostra tempo/páginas/ritmo
  (pág./hora). Histórico de sessões por livro no detalhe;
  estatísticas ganham tempo total e ritmo; com ritmo confiável
  (≥3 sessões, ≥30 min) o detalhe estima as horas que faltam.
- **Citações**: por livro (texto + página opcional + favorita),
  com editar/apagar, prateleira Citações na home, seção expansível
  ❝ no menu ☰, cartão compartilhável em imagem (canvas, tons do
  tema; Web Share ou download) e copiar texto. Entram no
  backup/importação/merge (campos novos opcionais; backup antigo
  continua válido; CSV ignora).
- **Ícone de verdade no iPhone**: PNG 180×180 embutido em data URI
  no `apple-touch-icon` e ícones 192/512 em data URI no manifest
  (além do SVG), porque o snapshot de publicação só aceita texto e
  o iOS ignora SVG como ícone da Tela de Início. Se o atalho já
  existia com ícone genérico, remover e readicionar pelo Safari.

Backup novo é `version: 3` (citações/sessões); versões antigas
importam normalmente. Testes da lógica pura: **116 verificações**.

### v2.2 (backup oculto em seção expansível do menu)

Reteste da v2.1 aprovado no menu, com um pedido: as **opções de
backup ficam ocultas** dentro do menu lateral, exibidas só ao tocar
no item **💾 Backup e importação** (seção expansível, recolhida por
padrão, com a data do último backup como subtítulo) — ele quer
adicionar outras coisas ao menu no futuro, então o drawer virou uma
lista de itens simples + seções expansíveis reutilizáveis
(`.menu-section`). Exceção: chegando pelo banner "Fazer backup" ou
pelo "Importar backup/lista" da home vazia, o menu já abre com a
seção expandida. Resumo da biblioteca e atalho de Estatísticas
continuam visíveis; animação curta respeita `prefers-reduced-motion`.

### v2.1 (correções do teste real + menu lateral)

Teste real da v2.0 no Redmi achou 3 bugs, corrigidos na v2.1:
**cabeçalho bugado ao rolar** (a recolhida mudava a altura do
sticky e oscilava; agora o título rola com a página e só
abas+busca+chips ficam fixos, altura estável, sem listener de
scroll), **"Agora não" do banner de backup sem efeito** (o CSS
`display:flex` vencia o atributo `hidden`, então banner, seletor
de tema e linha da roleta nunca sumiam; agora `[hidden]` sempre
vence) e **folhas cortadas à esquerda** (overflow horizontal dos
segmentados `nowrap`; botões encolhem com reticências e a página
não rola de lado). A pedido do Vinicius, **backup/importação/CSV
moram num menu lateral** aberto pelo botão **☰** no canto superior
esquerdo (com atalho para Estatísticas/meta e data do último
backup; fecha tocando fora, com Esc e com o voltar do Android).
O banner continua como aviso discreto, com adiamento de 7 dias
funcionando. Testes da lógica pura: **98 verificações**.

### v2.0 (Pacote C da revisão)

Revisão completa em `REVISAO-2026-12-28.md` (nota 7,5/10); Vinicius
aprovou os pacotes A+B+C e a proposta visual do C. A v1.2 foi o
Pacote A, a v1.3 o Pacote B (recursos) e a v2.0 é o **Pacote C
(visual)**, preservando proteções e recursos anteriores:

- **Tela inicial em prateleiras** (aba **Início**, abre nela):
  cartão da **meta do ano** com barra de progresso e fileiras
  horizontais **Continuar lendo** (página + progresso), **Próximos
  da fila** (selo #N), **Favoritos**, **Top notas** e **Lidos
  recentes** — prateleira vazia não aparece, toque abre o detalhe e
  "ver tudo" leva à lista completa. Acervo vazio mostra caminho para
  cadastrar/importar. As 5 abas de situação e os modos
  Capas/Grade/Planilha continuam.
- **Favoritos** (★ no detalhe ou no formulário), independentes de
  nota, persistidos e incluídos em backup/importação/merge (merge
  nunca desmarca; CSV usa a prateleira `favorites`).
- **Detalhe hero:** faixa com fundo borrado derivado da capa (capa
  inteira, nunca cortada), voltar/favoritar, chips de
  gêneros/etiquetas/fila/série, cartões de nota/páginas/estimativa
  (ou progresso/streak conforme a situação), sinopse e ação
  principal por situação, mantendo diário, empréstimo, editar etc.
- ~~Cabeçalho recolhível ao rolar~~ (removido na v2.1: oscilava
  no Redmi; virou título que rola + barra fixa de abas/busca),
  rolagem preservada ao voltar do detalhe,
  Planilha do Quero ler mostrando gêneros, estatísticas com
  **donut de gêneros** além dos gráficos da v1.3 — tudo nos 3 temas.

Recursos do Pacote B (v1.3), mantidos:

- **Modelo de leitura completo:** situações **Pausado** e
  **Abandonei** (abas próprias), **relendo** com histórico de
  leituras ("lido 2×"), data de início; merge só avança situação.
- **Meta anual** (livros e/ou páginas) com barra de progresso;
  estatísticas com **gráficos** próprios (terminados por mês,
  distribuição de notas, gênero/autor) e lista de emprestados.
- **Fila de prioridade** no Quero ler (↑↓ no detalhe, selo #N,
  ordenação "Fila") + **roleta "O que ler agora?"** com filtros de
  gênero/páginas e peso maior para o topo da fila.
- **Diário de leitura leve:** registrar a página atual (detalhe ou
  formulário) alimenta páginas/dia, **streak** e **estimativa de
  término** pelo ritmo dos últimos 30 dias.
- **Séries** (nome + volume, autocomplete, ordenação, "próximo da
  série" no detalhe) e **etiquetas livres** com filtro em chips.
- **Acervo físico:** formato, tenho/não tenho, localização,
  empréstimo (para quem/desde quando) com selo discreto.
- **Sinopse da Open Library** no detalhe (chave da obra guardada,
  cache local, editável) e busca por **ISBN digitado**.
- **CSV Goodreads/Skoob:** importar juntando (situação, nota ×2,
  série do título, prateleiras→etiquetas, releituras) e exportar
  CSV compatível. Backup JSON vira `version: 2` com a meta;
  arquivos v1 continuam entrando.
- Scanner de código de barras **fora** por ora: ao vivo na PWA do
  iPhone é frágil (recomendação do relatório); ISBN digitado cobre.
- Testes da lógica pura: **83 verificações**.

### v1.2 (Pacote A) — proteções preservadas


- **Dados blindados:** leitura do IndexedDB distingue vazio de erro
  (erro nunca abre vazio em silêncio nem sobrescreve), cópia interna
  `books.bak` da última gravação boa com recuperação automática,
  gravação que falha avisa e desfaz a mudança em vez de fingir
  sucesso, migração de volta do `localStorage` se ele tiver acervo.
- **Backup de verdade:** além de "Importar juntando", há "Restaurar
  substituindo tudo" com confirmação forte. Tetos de importação
  (25 MB / 5.000 livros), aviso de arquivo de outra versão e resumo
  com campos suspeitos ajustados.
- **XSS fechado:** escape em gênero/id e demais campos renderizados;
  `coverUrl` só `https:`, `coverData` só raster com teto (sem SVG),
  id validado, limites de tamanho nos campos importados.
- **iPhone protegido:** `navigator.storage.persist()`, data do
  último backup guardada e banner discreto lembrando backup se
  passar de ~30 dias (com "agora não" de 7 dias); cancelar o
  compartilhamento avisa que nada foi salvo.
- **Voltar do Android** fecha a folha do topo (pilha de folhas;
  candidatos sobre o formulário não órfãos mais); Esc idem no
  navegador. `allowBackup=false` (acervo fora do backup do Google).
- **Datas locais** ("Terminei!" e nome do backup não viram amanhã
  depois das 21h); aviso antes de apagar nota/data/página ao mudar
  situação ou reler; `updatedAt` atualizado nas ações rápidas.
- **Busca de capas educada:** timeout de 8s, até 4 consultas em
  paralelo parando na primeira leva boa, aviso de falha parcial,
  autor no ranking, idioma no candidato, ISBN do formulário usado
  na busca, trocar de candidato substitui dados/gêneros sem acumular.
- **Service worker** stale-while-revalidate para HTML/JS/CSS e só
  cacheia resposta `ok` (nada de 404 nem versão velha para sempre).
- **Dedupe/validações:** ISBN-10→13 na chave, título sem autor não
  mescla, aviso de duplicado no cadastro manual, status inválido
  ignorado e contado (não vira "lido"), data/nota estritas, ids
  únicos. Busca interna por tokens incluindo ISBN/editora/ano.
- Higiene: `build.sh` sem argumentos usa a versão do manifesto
  (sem downgrade), capa quebrada cai para a gerada, foco visível,
  toast com `aria-live`, cópia do keystore fora do projeto
  (`~/workspace/user/keys/meus-livros-debug.keystore`).

Histórico: v1.0 (2026-12-28) estreou nos dois aparelhos; v1.1
corrigiu a busca multi-estratégia (algarismo↔extenso, caso "O livro
dos 5 anéis" → "Gorin no sho").  **Ainda não testado em
aparelho real** — nem Redmi, nem iPhone 12.

- **3 temas selecionáveis** (botão ◐, escolha salva):
  Biblioteca Clássica, Leitura Noturna e Editorial Moderno.
- **Abas Lidos / Lendo / Quero ler / Pausado / Abandonei** com contagem; busca por tokens
  (título/autor/gênero/comentário/editora/ISBN, sem acento);
  **filtro por gênero** em chips com contagem; ordenação salva.
- **3 modos de visualização** (salvos): Capas, Grade e Planilha.
- **Cadastro/edição/exclusão** com nota 0–10 (vírgula ok), gêneros
  múltiplos (25 presets + personalizado), progresso %, data de
  término, comentário, editora/ano/ISBN. Card abre o detalhe com
  ações rápidas (Comecei a ler / Terminei! / Ler de novo).
- **Busca automática no Open Library** com candidatos; capa baixada
  é reduzida e guardada no aparelho; fallbacks foto da galeria e
  capa gerada; capa nunca cortada (inteira sobre fundo borrado).
- **Estatísticas**: contagens, páginas, nota média, maior nota,
  por gênero/autor (lidos e lendo).
- Estado vazio amigável por aba, sem livros de exemplo.

### Fonte de capas/dados: evidência dos testes (2026-12-28)

Testado de verdade, sem conta/chave, com títulos famosos:

- **Open Library** (`search.json` + `covers.openlibrary.org`):
  funcionou em todas as consultas (HTTP 200), com
  `access-control-allow-origin: *` (CORS ok para PWA e WebView).
  - "Dom Casmurro": 39 resultados; 1º Machado de Assis, capa
    `covers.openlibrary.org/b/id/647501-L.jpg` (333×500 retrato,
    ~38 KB), 269 pág. (mediana), ISBNs e editoras presentes;
    assuntos em inglês ("Fiction", "Adultery"…) mapeados para
    gêneros pt-BR por dicionário no app.
  - "O Hobbit": edição em português (WMF Martins Fontes, ISBN
    9788533615540) com capa 334×500; sem páginas/assuntos nessa edição.
  - "1984" (ambíguo): 24.555 resultados — por isso candidatos para o
    usuário escolher, nunca o primeiro cego; 1º é o Orwell, capa
    330×500, 314 pág.
  - "Oração para Desaparecer" (Socorro Acioli, lançamento BR recente):
    achou, capa 333×500, 208 pág., ISBN 9786559215706, editora
    divergente entre registros (Particular/Companhia das Letras) —
    campo editável cobre isso.
  - "Torto Arado": achou, capa 329×500, 280 pág., assuntos em inglês.
  - Capas `-M` têm 180×~270 e `-L` ~333×500 (retrato ~2:3), boas para
    os modos Capas/Grade. Gêneros são o ponto fraco: assuntos vêm em
    inglês e nem sempre; o app mapeia os conhecidos e o resto é
    marcado na mão.
- **Google Books API sem chave**: retornou **HTTP 429** (cota) em
  todas as consultas a partir deste ambiente, mesmo sendo a primeira
  do dia — sem chave, a cota anônima por IP não é confiável para o
  app. (Ela tem CORS liberado, mas o 429 inviabiliza como fonte.)
- **Decisão:** Open Library como fonte primária e única automática;
  fallback manual = foto da galeria ou capa gerada. Se um dia houver
  chave do Google Books, dá para somar como segunda fonte sem mudar
  o formato de dados.

## Hospedagem da PWA (publicada)

GitHub Pages no repo público `kikaku2/meus-livros-app`, endereço
estável https://kikaku2.github.io/meus-livros-app/ — **não mudar a
origem**, ou o acervo do iPhone fica para trás (só migra via backup
JSON). Atualizar = push dos 7 arquivos de texto de `deploy/` na
branch `main` (manifesto `deploy-paths.bin`; workflow e PNG binário
não sobem pelo snapshot — push com workflow retorna 403) e subir o
`CACHE` do `sw.js`. Código público, acervo só no aparelho.

### Limites honestos por plataforma

- **Sem sincronização**: cada aparelho tem seu acervo local. Levar
  livros de um para o outro = exportar backup JSON num e importar no
  outro (junta sem duplicar).
- **iOS/PWA**: dados no IndexedDB do Safari/PWA instalada. O iOS pode
  apagar dados de sites pouco usados; app adicionado à Tela de Início
  é bem mais persistente, mas **backup periódico é essencial**.
  Exportar no iPhone usa compartilhar/baixar do Safari (Arquivos,
  AirDrop, WhatsApp…). Não há notificações nem acesso à galeria além
  do seletor de foto.
- **Android/WebView**: dados no armazenamento privado do app;
  desinstalar apaga (backup antes). Atualizar por cima preserva.
- **Nativo iOS** não é viável a partir deste ambiente Linux: exige
  Mac com Xcode, assinatura e conta Apple Developer (paga para
  distribuição fora da loja/TestFlight, com validade). A PWA entrega
  a experiência de app sem isso.
- Busca automática depende do Open Library (público, sem chave):
  pode mudar/limitar um dia; capas já baixadas continuam salvas.

## Como gerar uma nova versão

```bash
cd ~/workspace/apps/meus-livros
node tests/logic.test.js        # lógica: dedupe, progresso, nota, merge
./build.sh                      # APK: versão vem do AndroidManifest.xml
                                # (subir versionCode/Name lá a cada versão)
cp build/meus-livros.apk ~/workspace/your_files/MeusLivros.apk
```

- **Android:** mesmo package + mesmo `debug.keystore` = instala por
  cima preservando biblioteca, tema e modo de visualização.
- **PWA:** republicar `web/` **na mesma origem** e subir o número do
  cache em `sw.js` (`meus-livros-v3`…); os dados no aparelho ficam.
- Mudanças no núcleo `web/` valem para os dois lados de uma vez —
  rebuild do APK + republicação da PWA.

## Estrutura

```
web/            núcleo do app (PWA + assets do APK)
src/            casca Android (WebView + ponte SAF/file chooser)
res/            ícone e tema Android
tests/          testes da lógica pura (Node)
build.sh        build manual do APK (sem Gradle)
IMPORT_FORMAT.md formato JSON de importação/backup
exemplo-importacao.json exemplo válido
```
