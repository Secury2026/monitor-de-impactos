// ============================================================
// MONITOR DE IMPACTOS - COLETOR OPERACIONAL v4.2
// ============================================================
// Mudanças em relação à v4.1:
//   - A1: hard rules reaplicadas depois da resposta da IA
//         A IA não pode mais sobrescrever restrições determinísticas
//         (transito 2 camadas, morte em acidente + PepsiCo, infraestrutura, etc.)
//   - Nova função validarHardRulesReaplicadas()
//   - analise.operacionalReal não é mais setado por IA sem validação
//   - Se hard rule rejeitar a categoria da IA → categoria='geral', score=0
// ============================================================

const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const Parser = require('rss-parser');
const axios = require('axios');
const { Resend } = require('resend');

// ============================================================
// CONFIGURAÇÕES
// ============================================================

const DIAS_PADRAO = 2;
const SCORE_ALERTA = 70;
const MAX_NOTICIAS_POR_FONTE = 3;   // era 8 — economiza RPD da IA

// ------------------------------------------------------------
// LIMIARES POR CATEGORIA
// ------------------------------------------------------------
const LIMIARES_POR_CATEGORIA = {
  clima:          25,
  policial:       30,
  transito:       25,
  greve:          35,
  infraestrutura: 30,
  abastecimento:  30,
  geral:          999,
  padrao:         40
};

const LIMIAR_EXCECAO_CRITICA = 20;
const FONTES_OFICIAIS = ['inmet', 'cemaden', 'defesa civil', 'defesa_civil', 'crh'];
const LIMIAR_FONTE_OFICIAL = 15;
const LIMIAR_PAINEL_INTERNO = 20;

// Localidades do RJ (pra destaque de risco alto)
const LOCALIDADES_RJ = [
  'rio de janeiro', 'niterói', 'niteroi', 'duque de caxias',
  'nova iguaçu', 'nova iguacu', 'são gonçalo', 'sao goncalo',
  'belford roxo', 'nilópolis', 'nilopolis', 'mesquita',
  'queimados', 'itaboraí', 'itaborai', 'maricá', 'marica',
  'magé', 'mage', 'guapimirim', 'seropédica', 'seropedica'
];

const TERMOS_SEVERIDADE_CRITICA = [
  'extrema', 'extremo', 'grave', 'graves', 'mortes', 'morto', 'morta',
  'vítimas fatais', 'vitimas fatais', 'risco de morte', 'risco iminente',
  'evacuação', 'evacuacao', 'estado de emergência', 'estado de emergencia',
  'desastre', 'catástrofe', 'catastrofe'
];

// ============================================================
// PEPISCO — exceção explícita para acidentes/mortes
// ============================================================

const TERMOS_PEPSICO = [
  'funcionário da pepsico', 'funcionario da pepsico',
  'colaborador da pepsico', 'colaboradora da pepsico',
  'motorista da pepsico', 'motorista pepsico',
  'vendedor da pepsico', 'preposto da pepsico',
  'promotor da pepsico', 'representante da pepsico',
  'entregador da pepsico', 'ajudante da pepsico',
  'equipe da pepsico',
  'frota da pepsico', 'frota pepsico',
  'caminhão da pepsico', 'caminhao da pepsico',
  'carreta da pepsico', 'veículo da pepsico', 'veiculo da pepsico',
  'caminhão pepsico', 'caminhao pepsico',
  'unidade da pepsico', 'unidade pepsico',
  'cd da pepsico', 'centro de distribuição da pepsico',
  'centro de distribuicao da pepsico',
  'fábrica da pepsico', 'fabrica da pepsico'
];

function ehPepsico(textoNormalizado) {
  return TERMOS_PEPSICO.some(t => textoNormalizado.includes(normalizar(t)));
}

// ============================================================
// PRÉ-FILTRO — descarta antes de chamar IA (economiza RPD)
// ============================================================

const PREFILTRO_DESCARTAR_REGEX = [
  /^Previsão do tempo hoje para /i,
  /^Previsao do tempo hoje para /i,
  /^VÍDEOS?:/i,
  /^Vídeo:/i,
  /^Vídeos:/i,
  /^Boletim\b/i,
  /\bBoletim de Impactos\b/i,
  /^Risco de Seca na Agricultura Familiar/i,
  /^Monitoramento de Secas/i,
  /^SITUAÇÃO ATUAL E PROJEÇÃO HIDROLÓGICA/i,
  /^Situação Atual e Projeção Hidrológica/i,
  /^MONITORAMENTO DE SECAS/i,
  /^RISCO DE SECA/i
];

function deveDescartarAntesDeIA(titulo) {
  return PREFILTRO_DESCARTAR_REGEX.some(re => re.test(titulo));
}

// ============================================================
// RESEND
// ============================================================

const RESEND_API_KEY = process.env.RESEND_API_KEY;
if (!RESEND_API_KEY) console.error('❌ RESEND_API_KEY não configurada.');
const resend = RESEND_API_KEY ? new Resend(RESEND_API_KEY) : null;

const EMAIL_REMETENTE = 'Monitor PepsiCo <onboarding@resend.dev>';
const EMAIL_DESTINATARIOS = ['rapzxyok2019@gmail.com'];

// ============================================================
// PALAVRAS DE BLOQUEIO
// ============================================================

const PALAVRAS_BLOQUEIO = [
  'eleição', 'eleicoes', 'eleições', 'votação', 'votacao', 'partido político', 'partido politico',
  'deputado', 'senador', 'vereador', 'ministro', 'governador',
  'inflação', 'inflacao', 'ibovespa', 'dólar', 'dolar', 'bolsa de valores', 'mercado financeiro',
  'futebol', 'campeonato', 'jogador', 'olimpíada', 'olimpiada',
  'celebridade', 'famoso', 'novela', 'cinema', 'filme', 'série', 'serie', 'música', 'musica',
  'cantor', 'influenciador', 'bbb', 'reality show', 'horóscopo', 'horoscopo',
  'moda', 'fofoca', 'receita', 'entretenimento',
  'safra', 'soja', 'milho', 'trigo', 'café', 'cafe', 'plantio', 'colheita', 'agronegócio',
  'vacina', 'hospital', 'câncer', 'cancer', 'pandemia', 'covid',
  'viralizou', 'viraliza', 'internautas', 'curiosidade',

  // Protestos civis (não são greves de caminhoneiros)
  'protesto', 'protestam', 'manifestantes', 'manifestação', 'manifestacao',
  'moradores bloqueiam', 'ato público', 'ato publico',

  // Eventos que JÁ ACABARAM / via liberada
  'via foi liberada', 'pista foi liberada', 'trânsito liberado', 'transito liberado',
  'liberada às', 'liberada as', 'já foi liberada', 'ja foi liberada',
  'fim do bloqueio', 'normalizado', 'totalmente liberada',

  // Crimes que só mencionam trânsito de passagem (não é operacional)
  'briga de trânsito', 'briga de transito',
  'discussão de trânsito', 'discussao de transito',
  'desentendimento no trânsito', 'desentendimento no transito',
  'crime de trânsito', 'crime de transito',
  'esfaqueado', 'esfaqueada', 'facada',
  'agressão em via', 'agressao em via',
  'briga em via', 'discussão em via', 'discussao em via',

  // Aviação civil (não operacional)
  'queda de avião', 'queda de aviao',
  'acidente aéreo', 'acidente aereo',
  'avião', 'aviao', 'aeronave',
  'aeroporto', 'voos', 'voo',
  'companhia aérea', 'companhia aerea',

  // Estatísticas e declarações
  'mortes nas estradas', 'mortes no trânsito', 'mortes no transito',
  'estatística', 'estatistica', 'levantamento', 'balanço', 'balanco',
  'disse que', 'afirmou que', 'declarou',
  'segundo dados', 'de acordo com dados',

  // Internacional (não afeta operação no Brasil)
  'japão', 'japao', 'eua', 'irã', 'ira', 'flórida', 'florida', 'rússia', 'russia',
  'ucrânia', 'ucrania', 'israel', 'china',

  // Aleatórios / Não operacionais
  'aves', 'pássaros', 'passaros', 'animais', 'enem', 'fórmula 1', 'formula 1', 'gp de',
  'racha', 'aposta', 'loteria', 'mega-sena', 'lotofácil', 'lotofacil',
  'droga', 'drogas', 'entorpecente', 'maconha', 'cocaína', 'cocaina', 'cadeirinha',

  // Dicas, seguros e artigos irrelevantes
  'seguro cobre', 'regra dos', 'como trocar', 'dicas para', 'o que fazer se',
  'veja como', 'saiba como',

  // Política / contratos (Não é risco operacional de rua)
  'contrato de r$', 'licitação', 'vereadores', 'prefeito assina',

  // Consumo já ocorrido (se já estão sem, não ajuda prever)
  'já estão sem água', 'estão sem luz', 'há dias sem água', 'há dias sem luz'
];

// ============================================================
// TERMOS DE BAIXA UTILIDADE
// ============================================================

const TERMOS_BAIXA_UTILIDADE = [
  'passageiros comemoram', 'passageiros celebram', 'passageiros se emocionam',
  'passageiros ficam aliviados', 'passageiros relatam', 'passageiros contam',
  'vídeo mostra', 'video mostra', 'vídeo revela', 'video revela',
  'imagens mostram', 'imagens revelam', 'veja o vídeo', 'veja o video',
  'veja imagens', 'repercute nas redes', 'nas redes sociais',
  'momento emocionante', 'momento de tensão', 'momento de tensao',
  'momento de alivio', 'momento de alívio', 'história', 'historia',
  'relato de passageiro', 'relato de passageiros'
];

// ============================================================
// EVENTOS OPERACIONAIS
// ============================================================

const EVENTOS_OPERACIONAIS = {

  clima: {
    palavras: [
      'chuva forte', 'chuvas intensas', 'chuvas fortes',
      'temporal', 'tempestade', 'tempestade severa',
      'alagamento', 'alagamentos', 'alagou', 'alaga',
      'enchente', 'inundação', 'inundacao', 'transbordamento',
      'cheia do rio', 'cheia', 'nível do rio', 'nivel do rio',
      'rio subiu', 'rio transbordou', 'rio cheio',
      'deslizamento', 'desmoronamento', 'desabamento',
      'queda de barreira', 'queda de encosta',
      'vendaval', 'ventania', 'ciclone', 'tornado', 'furacão', 'furacao',
      'granizo', 'chuva de granizo',
      'ressaca', 'ressaca marítima', 'ressaca maritima',
      'onda de calor', 'onda de frio', 'calor extremo', 'frio extremo',
      'geada', 'frente fria', 'frente quente',
      'terremoto', 'tremor de terra', 'tsunami',
      'seca', 'estiagem', 'queimada', 'incêndio florestal', 'incendio florestal',
      'neblina densa', 'névoa densa', 'nevoa densa',
      'alerta meteorológico', 'alerta meteorologico',
      'alerta de chuva', 'alerta de tempestade',
      'aviso de tempestade', 'aviso de tempestades',
      'aviso meteorológico', 'aviso meteorologico',
      'defesa civil',
      'previsão do tempo', 'previsao do tempo',
      'previsão para hoje', 'previsao para hoje'
    ],
    peso: 32
  },

  risco_abastecimento: {
    palavras: [
      'risco de falta de água', 'risco de falta de agua',
      'risco de desabastecimento de água', 'risco de desabastecimento de agua',
      'pode faltar água', 'pode faltar agua',
      'pode haver racionamento', 'racionamento pode',
      'racionamento de água', 'racionamento de agua',
      'reservatório em nível crítico', 'reservatorio em nivel critico',
      'reservatório no limite', 'reservatorio no limite',
      'nível do reservatório caiu', 'nivel do reservatorio caiu',
      'sistema em alerta', 'sistema em estado crítico', 'sistema em estado critico',
      'previsão de racionamento', 'previsao de racionamento',
      'ameaça de racionamento', 'ameaca de racionamento',
      'abastecimento em risco',
      'crise hídrica', 'crise hidrica',
      'risco de apagão', 'risco de apagao',
      'risco de falta de energia',
      'pode faltar energia', 'pode faltar luz',
      'racionamento de energia',
      'bandeira vermelha', 'bandeira vermelha na conta de luz',
      'crise energética', 'crise energetica',
      'risco de falta de combustível', 'risco de falta de combustivel',
      'pode faltar combustível', 'pode faltar combustivel',
      'pode faltar diesel', 'pode faltar gasolina',
      'risco de desabastecimento de combustível',
      'risco de desabastecimento de combustivel',
      'crise de combustível', 'crise de combustivel',
      'caminhoneiros ameaçam', 'caminhoneiros ameacam',
      'greve pode começar', 'greve prevista'
    ],
    peso: 40
  },

  policial: {
    palavras: [
      'roubo de carga', 'carga roubada', 'furto de carga',
      'assalto a caminhão', 'assalto a caminhao',
      'assalto a carreta', 'roubo de caminhão', 'roubo de caminhao',
      'roubo de carreta', 'desvio de carga', 'carga desviada',
      'facção', 'faccao', 'milícia', 'milicia',
      'pcc', 'comando vermelho', 'crime organizado',
      'guerra do tráfico', 'guerra do trafico',
      'domínio de comunidade', 'dominio de comunidade',
      'operação policial', 'operacao policial',
      'operação da prf', 'operacao da prf',
      'blitz', 'barreira policial', 'perseguição', 'perseguicao',
      'confronto', 'tiroteio',
      'operação em comunidade', 'operacao em comunidade',
      'arrastão', 'arrastao', 'saque', 'saques',
      'depredação', 'depredacao',
      'ônibus queimado', 'onibus queimado',
      'veículo queimado', 'veiculo queimado',
      'carro queimado', 'caminhão queimado', 'caminhao queimado',
      'barricada', 'tumulto',
      'incêndio em galpão', 'incendio em galpao',
      'incêndio em depósito', 'incendio em deposito',
      'incêndio em caminhão', 'incendio em caminhao',
      'incêndio em carreta', 'incendio em carreta'
    ],
    peso: 30
  },

  transito: {
    palavras: [
      'interdição', 'interdicao', 'interditada', 'interditado',
      'bloqueio de pista', 'pista fechada', 'pista bloqueada',
      'faixa bloqueada', 'faixa interditada',
      'rodovia fechada', 'rodovia interditada',
      'avenida fechada', 'avenida interditada',
      'rua fechada', 'rua interditada',
      'trânsito parado', 'transito parado',
      'trânsito bloqueado', 'transito bloqueado',
      'trânsito interditado', 'transito interditado',
      'congestionamento intenso', 'congestionamento severo',
      'engavetamento',
      'acidente na rodovia', 'acidente na br',
      'acidente na avenida', 'acidente na pista',
      'acidente com caminhão', 'acidente com caminhao',
      'acidente com carreta', 'acidente com ônibus', 'acidente com onibus',
      'carreta tombou na', 'caminhão tombou na', 'caminhao tombou na',
      'carreta capotou na', 'caminhão capotou na', 'caminhao capotou na',
      'carreta bloqueia', 'caminhão bloqueia', 'caminhao bloqueia',
      'carreta interdita', 'caminhão interdita', 'caminhao interdita'
    ],
    peso: 30
  },

  greve: {
    palavras: [
      'greve', 'greve geral',
      'greve de caminhoneiros', 'greve dos caminhoneiros',
      'greve de funcionários', 'greve de funcionarios',
      'greve em fábrica', 'greve em fabrica',
      'greve em indústria', 'greve em industria',
      'greve no transporte',
      'paralisação de caminhoneiros', 'paralisacao de caminhoneiros',
      'paralisação de transporte', 'paralisacao de transporte',
      'paralisação em fábrica', 'paralisacao em fabrica',
      'paralisação geral', 'paralisacao geral',
      'piquete',
      'caminhoneiros bloqueiam', 'caminhoneiros fecham',
      'caminhoneiros paralisam'
    ],
    peso: 30
  },

  infraestrutura: {
    palavras: [
      'falta de energia', 'apagão', 'apagao',
      'queda de energia', 'interrupção de energia', 'interrupcao de energia',
      'queda de ponte', 'ponte interditada', 'ponte desabou',
      'rompimento de barragem', 'barragem rompeu',
      'explosão', 'explosao',
      'vazamento de gás', 'vazamento de gas',
      'vazamento de produto químico', 'vazamento de produto quimico',
      'queda de torre', 'queda de poste',
      'desabamento de estrutura'
    ],
    peso: 25
  },

  abastecimento: {
    palavras: [
      'falta de combustível', 'falta de combustivel',
      'crise de combustível', 'crise de combustivel',
      'desabastecimento',
      'greve de combustível', 'greve de combustivel',
      'aumento do diesel', 'aumento da gasolina',
      'posto sem combustível', 'posto sem combustivel'
    ],
    peso: 25
  }

};

// ============================================================
// TERMOS DE IMPACTO
// ============================================================

const TERMOS_IMPACTO = [
  'interdição', 'interdicao', 'interditado', 'interditada',
  'bloqueio', 'bloqueada', 'bloqueado',
  'evacuação', 'evacuacao', 'desvio', 'congestionamento',
  'lentidão', 'lentidao', 'pista fechada', 'pista interditada',
  'trânsito parado', 'transito parado',
  'trânsito intenso', 'transito intenso',
  'sem acesso', 'acesso bloqueado', 'rota alternativa',
  'paralisação', 'paralisacao',
  'operação suspensa', 'operacao suspensa',
  'operações suspensas', 'operacoes suspensas',
  'atividade suspensa', 'atividades suspensas',
  'serviço interrompido', 'servico interrompido',
  'serviços interrompidos', 'servicos interrompidos',
  'acesso restrito', 'acesso interditado',
  'circulação interrompida', 'circulacao interrompida',
  'circulação proibida', 'circulacao proibida'
];

const TERMOS_IMPACTO_FORTE = [
  'interdição total', 'interdicao total', 'bloqueio total',
  'pista totalmente bloqueada',
  'operações suspensas', 'operacoes suspensas',
  'fábrica parada', 'fabrica parada',
  'produção parada', 'producao parada',
  'evacuação', 'evacuacao', 'rompimento'
];

// ============================================================
// LOCALIDADES MONITORADAS
// ============================================================

const LOCALIDADES_MONITORADAS = [
  'são paulo', 'sao paulo', 'campinas', 'itu', 'sorocaba', 'jundiaí', 'jundiai',
  'santos', 'indaiatuba', 'salto', 'itupeva', 'americana', 'limeira',
  'piracicaba', 'sumaré', 'sumare', 'hortolândia', 'hortolandia',
  'guarulhos', 'osasco', 'barueri', 'são bernardo do campo', 'sao bernardo do campo',
  'santo andré', 'santo andre', 'diadema', 'mauá', 'maua',
  'são caetano', 'sao caetano', 'ribeirão preto', 'ribeirao preto',
  'são josé dos campos', 'sao jose dos campos', 'bauru', 'marília', 'marilia',
  'presidente prudente',
  'belo horizonte', 'contagem', 'betim', 'uberlândia', 'uberlandia',
  'nova lima', 'juiz de fora', 'montes claros', 'governador valadares',
  'curitiba', 'são josé dos pinhais', 'sao jose dos pinhais',
  'londrina', 'maringá', 'maringa', 'ponta grossa', 'cascavel',
  'foz do iguaçu', 'foz do iguacu',
  'rio de janeiro', 'niterói', 'niteroi', 'duque de caxias',
  'nova iguaçu', 'nova iguacu',
  'porto alegre', 'canoas', 'caxias do sul', 'florianópolis', 'florianopolis',
  'joinville', 'blumenau',
  'brasília', 'brasilia', 'goiânia', 'goiania', 'cuiabá', 'cuiaba', 'campo grande',
  'salvador', 'feira de santana', 'recife', 'caruaru', 'fortaleza',
  'juazeiro do norte', 'natal', 'joão pessoa', 'joao pessoa',
  'maceió', 'maceio', 'aracaju', 'teresina', 'são luís', 'sao luis',
  'campina grande',
  'manaus', 'belém', 'belem', 'palmas', 'porto velho', 'rio branco',
  'macapá', 'macapa', 'boa vista'
];

// ============================================================
// RODOVIAS MONITORADAS
// ============================================================

const RODOVIAS_MONITORADAS = [
  'castello branco', 'castelo branco', 'anhanguera', 'bandeirantes',
  'raposo tavares', 'régis bittencourt', 'regis bittencourt',
  'imigrantes', 'anchieta', 'rodoanel', 'dom pedro',
  'washington luís', 'washington luis', 'marechal rondon',
  'carvalho pinto', 'ayrton senna', 'jacú pêssego', 'jacu pessego',
  'sp-021', 'sp-160', 'sp-270', 'sp-280', 'sp-330', 'sp-348',
  'sp-150', 'sp-099', 'sp-055', 'sp-065',
  'br-101', 'br-116', 'br-040', 'br-050', 'br-060', 'br-070', 'br-080',
  'br-153', 'br-158', 'br-163', 'br-210', 'br-222', 'br-226', 'br-230',
  'br-232', 'br-235', 'br-242', 'br-251', 'br-259', 'br-262', 'br-265',
  'br-267', 'br-277', 'br-280', 'br-282', 'br-290', 'br-304', 'br-307',
  'br-316', 'br-317', 'br-319', 'br-324', 'br-356', 'br-364', 'br-365',
  'br-369', 'br-373', 'br-376', 'br-381', 'br-386', 'br-392', 'br-402',
  'br-403', 'br-404', 'br-407', 'br-408', 'br-414', 'br-415', 'br-418',
  'br-420', 'br-422', 'br-423', 'br-424', 'br-425', 'br-428', 'br-429',
  'br-430', 'br-432', 'br-436', 'br-448', 'br-452', 'br-454', 'br-459',
  'br-463', 'br-465', 'br-467', 'br-469', 'br-470', 'br-471', 'br-472',
  'br-476', 'br-480', 'br-481', 'br-482', 'br-483', 'br-484', 'br-485',
  'br-486', 'br-487', 'br-488', 'br-489', 'br-490', 'br-491', 'br-492',
  'br-493', 'br-494', 'br-495', 'br-496', 'br-497', 'br-498', 'br-499',
  'fernão dias', 'fernao dias', 'mg-050', 'mg-030', 'mg-010',
  'pr-092', 'pr-151', 'pr-323',
  'rs-118', 'rs-122', 'rs-239', 'rs-240',
  'sc-108', 'sc-401', 'sc-405',
  'ba-093', 'ba-099', 'ba-148', 'ba-156',
  'pe-001', 'pe-008', 'pe-015',
  'ce-010', 'ce-040', 'ce-085',
  'go-010', 'go-020', 'go-060',
  'ms-040', 'ms-060', 'ms-112'
];

// ============================================================
// FONTES DE NOTÍCIAS
// ============================================================

const FONTES = [
  { nome: 'G1 - Segurança Pública', url: 'https://g1.globo.com/rss/g1/seguranca/', categoria: 'policial' },
  { nome: 'G1 - São Paulo', url: 'https://g1.globo.com/rss/g1/sp/sao-paulo/', categoria: 'geral' },
  { nome: 'G1 - Campinas', url: 'https://g1.globo.com/rss/g1/sp/campinas-regiao/', categoria: 'geral' },
  { nome: 'G1 - Minas Gerais', url: 'https://g1.globo.com/rss/g1/mg/minas-gerais/', categoria: 'geral' },
  { nome: 'G1 - Paraná', url: 'https://g1.globo.com/rss/g1/pr/parana/', categoria: 'geral' },
  { nome: 'G1 - Rio de Janeiro', url: 'https://g1.globo.com/rss/g1/rj/rio-de-janeiro/', categoria: 'geral' },
  { nome: 'CNN Brasil', url: 'https://www.cnnbrasil.com.br/feed/', categoria: 'geral' },
  { nome: 'Agência Brasil', url: 'https://agenciabrasil.ebc.com.br/rss/geral/feed.xml', categoria: 'geral' },
  // TODO: URL quebrada (ECONNRESET / timeout). Descobrir endpoint atual do INMET.
  { nome: 'INMET - Alertas', url: 'https://apiprevmet3.inmet.gov.br/avisos/rss', categoria: 'clima' },
  // TODO: URL retornando arquivo de 2021. Corrigir para pegar boletins ativos.
  { nome: 'CEMADEN - Alertas', url: 'http://www.cemaden.gov.br/feed/', categoria: 'clima' },
  { nome: 'Portal do Trânsito', url: 'https://www.portaldotransito.com.br/feed/', categoria: 'transito' }
];

// ============================================================
// NORMALIZAÇÃO E UTILITÁRIOS
// ============================================================

function normalizar(texto) {
  return (texto || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function contem(texto, palavras) {
  return palavras.some(p => texto.includes(normalizar(p)));
}

// ============================================================
// DETECTAR LOCALIDADE
// ============================================================

function detectarLocalidade(titulo, resumo) {
  const texto = normalizar(`${titulo} ${resumo}`);
  for (const local of LOCALIDADES_MONITORADAS) {
    if (texto.includes(normalizar(local))) return local;
  }
  return null;
}

function ehLocalidadeRJ(localidade) {
  if (!localidade) return false;
  const loc = normalizar(localidade);
  return LOCALIDADES_RJ.some(rj => loc.includes(normalizar(rj)));
}

// ============================================================
// DETECTAR RODOVIA
// ============================================================

function detectarRodovia(titulo, resumo) {
  const texto = normalizar(`${titulo} ${resumo}`);
  for (const rodovia of RODOVIAS_MONITORADAS) {
    if (texto.includes(normalizar(rodovia))) return rodovia;
  }
  return null;
}

// ============================================================
// DETECTAR BAIXA UTILIDADE
// ============================================================

function detectarBaixaUtilidade(texto) {
  const encontrados = [];
  for (const termo of TERMOS_BAIXA_UTILIDADE) {
    if (texto.includes(normalizar(termo))) encontrados.push(termo);
  }
  return encontrados;
}

// ============================================================
// CALCULAR RELEVÂNCIA
// ============================================================

function calcularRelevancia(titulo, resumo, fonte) {

  const texto = normalizar(`${titulo} ${resumo}`);
  let score = 0;
  const motivos = [];
  let bloqueadoPorPalavraChave = false;

  // ==========================================================
  // 1. BLOQUEIO
  // ==========================================================
  for (const bloqueio of PALAVRAS_BLOQUEIO) {
    if (texto.includes(normalizar(bloqueio))) {
      score -= 60;
      bloqueadoPorPalavraChave = true;
      motivos.push(`bloqueio: ${bloqueio}`);
      break;
    }
  }

  // ==========================================================
  // 2. ÂNCORAS
  // ==========================================================
  const ancorasEncontradas = [];
  for (const [tema, config] of Object.entries(EVENTOS_OPERACIONAIS)) {
    const palavrasQueBateram = config.palavras.filter(p => texto.includes(normalizar(p)));
    if (palavrasQueBateram.length > 0) {
      ancorasEncontradas.push(tema);
      score += config.peso;
      motivos.push(`âncora: ${tema} (${palavrasQueBateram.slice(0, 2).join(', ')})`);
    }
  }

  // ==========================================================
  // 3. CONTEXTOS
  // ==========================================================
  const contextos = {
    via: [
      'rodovia', 'avenida', 'rua', 'pista', 'estrada',
      'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-', 'pe-', 'ce-', 'go-', 'ms-',
      'castello branco', 'castelo branco', 'anhanguera', 'bandeirantes',
      'régis bittencourt', 'regis bittencourt', 'imigrantes', 'anchieta',
      'rodoanel', 'fernão dias', 'fernao dias'
    ],
    impacto: [
      'interdição', 'interdicao', 'interditada', 'interditado',
      'bloqueio', 'bloqueada', 'bloqueado', 'desvio',
      'evacuação', 'evacuacao',
      'paralisação', 'paralisacao',
      'operação suspensa', 'operacao suspensa',
      'serviço interrompido', 'servico interrompido',
      'circulação interrompida', 'circulacao interrompida',
      'circulação proibida', 'circulacao proibida'
    ],
    severidade: [
      'mortes', 'morto', 'morta', 'vítimas fatais', 'vitimas fatais',
      'grave', 'graves', 'extrema', 'extremo',
      'desastre', 'catástrofe', 'catastrofe', 'risco iminente'
    ]
  };

  const contextosEncontrados = [];
  for (const [tipo, palavras] of Object.entries(contextos)) {
    const bateu = palavras.some(p => texto.includes(normalizar(p)));
    if (bateu) {
      contextosEncontrados.push(tipo);
      score += 15;
      motivos.push(`contexto: ${tipo}`);
    }
  }

  // ==========================================================
  // 4. LOCALIDADE E RODOVIA
  // ==========================================================
  const localidade = detectarLocalidade(titulo, resumo);
  if (localidade) {
    score += 15;
    motivos.push(`localidade: ${localidade}`);
  }

  const rodovia = detectarRodovia(titulo, resumo);
  if (rodovia) {
    score += 20;
    motivos.push(`rodovia: ${rodovia}`);
  }

  // ==========================================================
  // 5. REGRA DE OPERACIONAL REAL
  // ==========================================================
  const temAncora = ancorasEncontradas.length > 0;
  const temLocalidadeOuRodovia = !!localidade || !!rodovia;
  const temContextoReal =
    contextosEncontrados.includes('via') ||
    contextosEncontrados.includes('impacto');

  const categoriaCritica =
    ancorasEncontradas.includes('clima') ||
    (ancorasEncontradas.includes('policial') && ehLocalidadeRJ(localidade));

  let operacionalReal = false;

  if (temAncora && temContextoReal) {
    operacionalReal = true;
  } else if (temAncora && categoriaCritica) {
    operacionalReal = true;
  } else if (temAncora && temLocalidadeOuRodovia && ancorasEncontradas.length >= 2) {
    operacionalReal = true;
  } else if (temAncora && !temContextoReal && !categoriaCritica) {
    score -= 20;
    motivos.push('âncora sem contexto real');
  }

  // ==========================================================
  // 6. BAIXA UTILIDADE
  // ==========================================================
  const baixaUtilidade = detectarBaixaUtilidade(texto);
  if (baixaUtilidade.length > 0) {
    score -= 5 * baixaUtilidade.length;
    motivos.push(`conteúdo secundário: ${baixaUtilidade.join(', ')}`);
  }

  // ==========================================================
  // 7. FONTE ESPECIALIZADA
  // ==========================================================
  const fonteNormalizada = normalizar(fonte);
  if (fonteNormalizada.includes('seguranca') || fonteNormalizada.includes('policia')) {
    score += 10;
    motivos.push('fonte especializada');
  }

  // ==========================================================
  // 8. LIMITAR + NÍVEL
  // ==========================================================
  score = Math.max(0, Math.min(100, score));

  let nivel = 'DESCARTAR';
  if (score >= 85) nivel = 'CRÍTICO';
  else if (score >= 70) nivel = 'ALTO';
  else if (score >= 40) nivel = 'MONITORAR';

  return {
    score,
    nivel,
    ancoras: ancorasEncontradas,
    contextos: contextosEncontrados,
    localidade,
    rodovia,
    operacionalReal,
    baixaUtilidade,
    motivos,
    bloqueadoPorPalavraChave
  };
}

// ============================================================
// CATEGORIA — por PONTUAÇÃO COM CONTEXTO
// ============================================================

function determinarCategoria(analise, texto) {

  const t2 = (texto || '').toLowerCase();

  const pontos = {
    clima: 0,
    policial: 0,
    transito: 0,
    greve: 0,
    infraestrutura: 0,
    abastecimento: 0,
    risco_abastecimento: 0
  };

  // ----------------------------------------------------------
  // 1. PESO POR ÂNCORA
  // ----------------------------------------------------------
  analise.ancoras.forEach(ancora => {
    const peso = EVENTOS_OPERACIONAIS[ancora] ? EVENTOS_OPERACIONAIS[ancora].peso : 0;
    if (ancora === 'clima')                    pontos.clima += peso;
    if (ancora === 'policial' || ancora === 'seguranca') pontos.policial += peso;
    if (ancora === 'transito')                 pontos.transito += peso;
    if (ancora === 'greve')                    pontos.greve += peso;
    if (ancora === 'infraestrutura')           pontos.infraestrutura += peso;
    if (ancora === 'abastecimento')            pontos.abastecimento += peso;
    if (ancora === 'risco_abastecimento')      pontos.abastecimento += peso;
  });

  // ----------------------------------------------------------
  // BÔNUS CLIMA / ABASTECIMENTO
  // ----------------------------------------------------------
  if (['alagamento', 'alagamentos', 'enchente', 'inundacao', 'inundação',
       'chuva', 'temporal', 'tempestade', 'rio subiu', 'rio transbordou',
       'vazão', 'vazao', 'nível do rio', 'nivel do rio', 'cheia'].some(p => t2.includes(normalizar(p)))) {
    pontos.clima += 15;
  }

  if (['torneira', 'reservatório', 'reservatorio', 'abastecimento',
       'racionamento', 'sem água', 'sem agua', 'crise hídrica', 'crise hidrica',
       'apagão', 'apagao', 'sem luz', 'sem energia'].some(p => t2.includes(normalizar(p)))) {
    pontos.abastecimento += 25;
  }

  // ----------------------------------------------------------
  // 2. BÔNUS POR CONTEXTO
  // ----------------------------------------------------------
  const ctx = analise.contextos || [];
  if (ctx.includes('via')) {
    pontos.transito += 20;
    pontos.greve += 10;
  }
  if (ctx.includes('impacto')) {
    pontos.transito += 15;
    pontos.infraestrutura += 10;
  }
  if (ctx.includes('severidade')) {
    let maior = 0;
    for (const c in pontos) if (pontos[c] > maior) maior = pontos[c];
    for (const c in pontos) if (pontos[c] === maior) pontos[c] += 15;
  }

  // ==========================================================
  // 3. HARD RULES — cada categoria só confirma com evidência real
  // ==========================================================

  // ---------------- CLIMA ----------------
  const climaEmCurso = [
    'chuva forte', 'temporal', 'tempestade', 'vendaval',
    'alagamento em', 'alagou em', 'enchente em', 'inundacao em', 'inundação em',
    'deslizamento em', 'desmoronamento em', 'transbordamento',
    'granizo', 'ciclone', 'tornado', 'furacão', 'furacao',
    'alerta meteorológico', 'alerta meteorologico',
    'alerta de chuva', 'alerta de tempestade',
    'aviso de tempestade', 'aviso meteorológico', 'aviso meteorologico',
    'defesa civil alerta', 'defesa civil emite'
  ].some(t => t2.includes(normalizar(t)));

  const climaPrevisto = [
    'previsão de chuva', 'previsao de chuva',
    'previsão do tempo', 'previsao do tempo',
    'previsão de temporal', 'previsao de temporal',
    'previsão de tempestade', 'previsao de tempestade',
    'pode chover forte', 'chuvas previstas',
    'risco de temporal', 'risco de chuva',
    'frente fria chega', 'massa de ar frio',
    'onda de calor', 'onda de frio'
  ].some(t => t2.includes(normalizar(t)));

  if (pontos.clima > 0 && !climaEmCurso && !climaPrevisto) {
    pontos.clima = 0;
  }

  // ---------------- TRANSIÇÃO (2 camadas) ----------------
  const verboBloqueio = [
    'interdição', 'interdicao', 'interditado', 'interditada',
    'interditou', 'interdita',
    'bloqueio', 'bloqueado', 'bloqueada', 'bloqueou', 'bloqueia',
    'fechado', 'fechada', 'fechou', 'fecha'
  ].some(t => t2.includes(normalizar(t)));

  const termoVia = [
    'via', 'rodovia', 'pista', 'avenida', 'rua', 'estrada',
    'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-'
  ].some(t => t2.includes(normalizar(t)));

  const interditouVia = verboBloqueio && termoVia;

  const transitoTier1 = [
    'interdição total', 'interdição parcial',
    'interdicao total', 'interdicao parcial',
    'via interditada', 'rodovia interditada', 'pista interditada',
    'avenida interditada', 'rua interditada',
    'via bloqueada', 'rodovia bloqueada', 'pista bloqueada',
    'bloqueio de pista', 'pista fechada', 'pista bloqueada',
    'faixa bloqueada', 'faixa interditada',
    'rodovia fechada', 'avenida fechada', 'rua fechada',
    'trânsito parado', 'transito parado',
    'trânsito bloqueado', 'transito bloqueado',
    'trânsito interditado', 'transito interditado',
    'congestionamento intenso', 'congestionamento severo',
    'engavetamento'
  ].some(t => t2.includes(normalizar(t))) || interditouVia;

  const transitoTier2 = [
    'acidente na rodovia', 'acidente na br',
    'acidente na avenida', 'acidente na pista',
    'acidente com caminhão', 'acidente com caminhao',
    'acidente com carreta', 'acidente com ônibus', 'acidente com onibus',
    'caminhão tombou', 'caminhao tombou',
    'carreta tombou', 'caminhão capotou', 'caminhao capotou',
    'carreta capotou', 'tombamento', 'capotamento',
    'colisão', 'colisao'
  ].some(t => t2.includes(normalizar(t)));

  const transitoPrevisto = [
    'rodovia será interditada', 'rodovia sera interditada',
    'avenida será interditada', 'avenida sera interditada',
    'obra na rodovia', 'obras na rodovia',
    'interdição programada', 'interdicao programada',
    'interdição prevista', 'interdicao prevista',
    'bloqueio programado'
  ].some(t => t2.includes(normalizar(t)));

  const pepsicoEnvolvida = ehPepsico(t2);

  const transitoValido = pepsicoEnvolvida || transitoTier1 || transitoPrevisto;

  if (pontos.transito > 0 && !transitoValido) {
    pontos.transito = 0;
  }

  // ---------------- MORTE EM ACIDENTE ----------------
  const morteEmAcidente = [
    'morre em acidente', 'morreu em acidente',
    'morte em acidente', 'mortes em acidente',
    'morre após acidente', 'morreu após acidente',
    'morre em colisão', 'morreu em colisão',
    'morre em capotamento', 'morreu em capotamento',
    'morre em tombamento', 'morreu em tombamento',
    'morre em batida', 'morreu em batida',
    'morre atropelado', 'morreu atropelado',
    'vítima fatal', 'vitima fatal',
    'vítimas fatais', 'vitimas fatais'
  ].some(t => t2.includes(normalizar(t)));

  if (morteEmAcidente && !pepsicoEnvolvida && !transitoTier1) {
    pontos.transito = 0;
  }

  // ---------------- GREVE ----------------
  const greveEmCurso = [
    'greve em andamento', 'greve começou', 'greve comecou',
    'greve geral', 'greve de caminhoneiros', 'greve dos caminhoneiros',
    'greve em fábrica', 'greve em fabrica', 'greve em indústria', 'greve em industria',
    'greve no transporte',
    'paralisação de caminhoneiros', 'paralisacao de caminhoneiros',
    'paralisação de transporte', 'paralisacao de transporte',
    'piquete', 'caminhoneiros bloqueiam', 'caminhoneiros fecham',
    'caminhoneiros paralisam'
  ].some(t => t2.includes(normalizar(t)));

  const grevePrevista = [
    'greve pode começar', 'greve pode comecar',
    'greve prevista', 'greve programada', 'aviso de greve',
    'ameaça de greve', 'ameaca de greve',
    'caminhoneiros ameaçam', 'caminhoneiros ameacam',
    'caminhoneiros podem parar', 'caminhoneiros planejam',
    'caminhoneiros articulam', 'caminhoneiros preparam',
    'paralisação prevista', 'paralisacao prevista',
    'paralisação dos caminhoneiros', 'paralisacao dos caminhoneiros',
    'sindicato ameaça', 'sindicato ameaca', 'sindicato convoca',
    'risco de greve', 'risco de paralisação', 'risco de paralisacao',
    'assembleia para decidir', 'assembleia decide sobre greve',
    'locautes', 'estado de greve'
  ].some(t => t2.includes(normalizar(t)));

  if (pontos.greve > 0 && !greveEmCurso && !grevePrevista) {
    pontos.greve = 0;
  }

  // ---------------- ABASTECIMENTO ----------------
  const abastecimentoEmCurso = [
    'falta de combustível', 'falta de combustivel',
    'falta de água', 'falta de agua',
    'posto sem combustível', 'posto sem combustivel',
    'crise de combustível', 'crise de combustivel',
    'crise hídrica', 'crise hidrica',
    'desabastecimento'
  ].some(t => t2.includes(normalizar(t)));

  const abastecimentoPrevisto = [
    'risco de falta de combustível', 'risco de falta de combustivel',
    'risco de falta de água', 'risco de falta de agua',
    'pode faltar combustível', 'pode faltar combustivel',
    'pode faltar água', 'pode faltar agua',
    'pode faltar diesel', 'pode faltar gasolina',
    'pode faltar energia', 'pode faltar luz',
    'risco de racionamento', 'racionamento pode',
    'risco de apagão', 'risco de apagao',
    'risco de desabastecimento',
    'reservatório em nível crítico', 'reservatorio em nivel critico',
    'reservatório no limite', 'reservatorio no limite',
    'bandeira vermelha'
  ].some(t => t2.includes(normalizar(t)));

  if (pontos.abastecimento > 0 && !abastecimentoEmCurso && !abastecimentoPrevisto) {
    pontos.abastecimento = 0;
  }

  // ---------------- POLICIAL ----------------
  const policialReal = [
    'roubo de carga', 'carga roubada', 'furto de carga',
    'assalto a caminhão', 'assalto a caminhao',
    'assalto a carreta', 'roubo de caminhão', 'roubo de caminhao',
    'roubo de carreta',
    'facção', 'faccao', 'milícia', 'milicia', 'pcc', 'comando vermelho',
    'guerra do tráfico', 'guerra do trafico',
    'domínio de comunidade', 'dominio de comunidade',
    'operação policial em comunidade', 'operacao policial em comunidade',
    'operação em comunidade', 'operacao em comunidade',
    'toque de recolher',
    'ônibus queimado', 'onibus queimado',
    'arrastão em', 'arrastao em'
  ].some(t => t2.includes(normalizar(t)));

  if (pontos.policial > 0 && !policialReal) {
    pontos.policial = 0;
  }

  // ---------------- INFRAESTRUTURA ----------------
  const infraReal = [
    'falta de energia', 'apagão', 'apagao',
    'queda de energia', 'interrupção de energia', 'interrupcao de energia',
    'queda de ponte', 'ponte interditada', 'ponte desabou',
    'rompimento de barragem', 'barragem rompeu',
    'explosão em', 'explosao em',
    'vazamento de gás', 'vazamento de gas',
    'vazamento de produto químico', 'vazamento de produto quimico',
    'desabamento de estrutura', 'queda de torre', 'queda de poste'
  ].some(t => t2.includes(normalizar(t)));

  if (pontos.in
