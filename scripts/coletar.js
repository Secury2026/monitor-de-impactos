// ============================================================
// MONITOR DE IMPACTOS - COLETOR OPERACIONAL v4.7
// ============================================================
// Mudanças em relação à v4.6:
//   - Fix 1: Bypass IA para fontes oficiais (INMET, CEMADEN, Defesa Civil, CRH)
//            Fontes governamentais vêm estruturadas — categoria forçada 'clima',
//            score determinístico por severidade. Não chama Groq.
//            Resolve: CEMADEN alerts rejeitados pela IA no v4.6.
//   - Fix 2: Hard stop diferenciado por score
//            bloqueado + score < 20 → nao_publicar (não salva)
//            bloqueado + score >= 20 → painel_interno (salva, revisão humana)
//            Resolve: 14 itens lixo salvos no v4.6.
//   - Fix 3: parseURLComRetry via axios com User-Agent customizado
//            rss-parser usava http nativo (UA padrão) — INMET bloqueava.
//            axios + UA + Accept + responseEncoding utf8 resolve.
// ============================================================

const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const Parser = require('rss-parser');
const axios = require('axios');
const { Resend } = require('resend');
const { createHash } = require('node:crypto');
const { createQueueRepository } = require('./v5/queue_repository.cjs');

// ============================================================
// CONFIGURAÇÕES
// ============================================================

const DIAS_PADRAO = 2;
const SCORE_ALERTA = 70;
const MAX_NOTICIAS_POR_FONTE = 3;
const GROQ_BUDGET_DIARIO = 80;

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
// PEPISCO — exceção explícita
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
// PRÉ-FILTRO
// ============================================================

const PREFILTRO_DESCARTAR_REGEX = [
  /^Previsão do tempo hoje para /i,
  /^Previsao do tempo hoje para /i,
  /^VÍDEOS?:/i,
  /^Vídeo:/i,
  /^Vídeos:/i,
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
// PALAVRAS DE BLOQUEIO — ABSOLUTO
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

  'via foi liberada', 'pista foi liberada', 'trânsito liberado', 'transito liberado',
  'liberada às', 'liberada as', 'já foi liberada', 'ja foi liberada',
  'fim do bloqueio', 'normalizado', 'totalmente liberada',

  'briga de trânsito', 'briga de transito',
  'discussão de trânsito', 'discussao de transito',
  'desentendimento no trânsito', 'desentendimento no transito',
  'crime de trânsito', 'crime de transito',
  'esfaqueado', 'esfaqueada', 'facada',
  'agressão em via', 'agressao em via',
  'briga em via', 'discussão em via', 'discussao em via',

  'queda de avião', 'queda de aviao',
  'acidente aéreo', 'acidente aereo',
  'avião', 'aviao', 'aeronave',
  'aeroporto', 'voos', 'voo',
  'companhia aérea', 'companhia aerea',

  'mortes nas estradas', 'mortes no trânsito', 'mortes no transito',
  'estatística', 'estatistica', 'levantamento', 'balanço', 'balanco',
  'disse que', 'afirmou que', 'declarou',
  'segundo dados', 'de acordo com dados',


  'aves', 'pássaros', 'passaros', 'animais', 'enem', 'fórmula 1', 'formula 1', 'gp de',
  'racha', 'aposta', 'loteria', 'mega-sena', 'lotofácil', 'lotofacil',
  'droga', 'drogas', 'entorpecente', 'maconha', 'cocaína', 'cocaina', 'cadeirinha',

  'seguro cobre', 'regra dos', 'como trocar', 'dicas para', 'o que fazer se',
  'veja como', 'saiba como',

  'contrato de r$', 'licitação', 'vereadores', 'prefeito assina',

  'já estão sem água', 'estão sem luz', 'há dias sem água', 'há dias sem luz'
];

// ============================================================
// PALAVRAS DE BLOQUEIO — CONTEXTUAL (A3)
// ============================================================

const PALAVRAS_BLOQUEIO_CONTEXTUAL = [
  {
    termo: 'protesto',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-', 'pe-', 'ce-', 'go-', 'ms-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao', 'piquete',
      'rodoviários', 'rodoviarios',
      'transportadoras', 'transportadora',
      'bloqueio de rodovia', 'bloqueio de pista', 'bloqueio de avenida',
      'interdição de rodovia', 'interdição de pista'
    ]
  },
  {
    termo: 'protestam',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-', 'pe-', 'ce-', 'go-', 'ms-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao', 'piquete',
      'rodoviários', 'rodoviarios',
      'transportadoras', 'transportadora'
    ]
  },
  {
    termo: 'manifestantes',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-', 'pe-', 'ce-', 'go-', 'ms-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao', 'piquete',
      'rodoviários', 'rodoviarios',
      'transportadoras', 'transportadora',
      'bloqueio de rodovia', 'bloqueio de pista',
      'interdição de rodovia'
    ]
  },
  {
    termo: 'manifestação',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-', 'pe-', 'ce-', 'go-', 'ms-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao', 'piquete',
      'rodoviários', 'rodoviarios',
      'transportadoras', 'transportadora'
    ]
  },
  {
    termo: 'manifestacao',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-', 'pe-', 'ce-', 'go-', 'ms-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao', 'piquete',
      'rodoviários', 'rodoviarios',
      'transportadoras', 'transportadora'
    ]
  },
  {
    termo: 'moradores bloqueiam',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao'
    ]
  },
  {
    termo: 'ato público',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao',
      'rodoviários', 'rodoviarios'
    ]
  },
  {
    termo: 'ato publico',
    liberaSe: [
      'rodovia', 'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-',
      'caminhoneiros', 'caminhoneiro',
      'greve', 'paralisação', 'paralisacao',
      'rodoviários', 'rodoviarios'
    ]
  }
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
      'previsão para hoje', 'previsao para hoje',
      'risco hidrológico', 'risco hidrologico',
      'movimento de massa',
      'enxurrada'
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
  { nome: 'G1 - Geral (inclui Segurança)', url: 'https://g1.globo.com/rss/g1/', categoria: 'policial' },
  { nome: 'G1 - São Paulo', url: 'https://g1.globo.com/rss/g1/sp/sao-paulo/', categoria: 'geral' },
  { nome: 'G1 - Campinas', url: 'https://g1.globo.com/rss/g1/sp/campinas-regiao/', categoria: 'geral' },
  { nome: 'G1 - Minas Gerais', url: 'https://g1.globo.com/rss/g1/mg/minas-gerais/', categoria: 'geral' },
  { nome: 'G1 - Paraná', url: 'https://g1.globo.com/rss/g1/pr/parana/', categoria: 'geral' },
  { nome: 'G1 - Rio de Janeiro', url: 'https://g1.globo.com/rss/g1/rj/rio-de-janeiro/', categoria: 'geral' },
  { nome: 'CNN Brasil', url: 'https://www.cnnbrasil.com.br/feed/', categoria: 'geral' },
  { nome: 'Agência Brasil', url: 'https://agenciabrasil.ebc.com.br/rss/geral/feed.xml', categoria: 'geral' },
  { nome: 'INMET - Alertas', url: 'https://apiprevmet3.inmet.gov.br/avisos/rss', categoria: 'clima' },
  { nome: 'CEMADEN - Alertas', url: 'https://painelalertas.cemaden.gov.br/wsAlertas2', categoria: 'clima' },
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

  for (const bloqueio of PALAVRAS_BLOQUEIO) {
    if (texto.includes(normalizar(bloqueio))) {
      score -= 60;
      bloqueadoPorPalavraChave = true;
      motivos.push(`bloqueio: ${bloqueio}`);
      break;
    }
  }

  if (!bloqueadoPorPalavraChave) {
    for (const item of PALAVRAS_BLOQUEIO_CONTEXTUAL) {
      if (texto.includes(normalizar(item.termo))) {
        const temLiberacao = item.liberaSe.some(c => texto.includes(normalizar(c)));
        if (!temLiberacao) {
          score -= 60;
          bloqueadoPorPalavraChave = true;
          motivos.push(`bloqueio contextual: ${item.termo}`);
          break;
        } else {
          motivos.push(`contextual liberado: ${item.termo}`);
        }
      }
    }
  }

  const ancorasEncontradas = [];
  for (const [tema, config] of Object.entries(EVENTOS_OPERACIONAIS)) {
    const palavrasQueBateram = config.palavras.filter(p => texto.includes(normalizar(p)));
    if (palavrasQueBateram.length > 0) {
      ancorasEncontradas.push(tema);
      score += config.peso;
      motivos.push(`âncora: ${tema} (${palavrasQueBateram.slice(0, 2).join(', ')})`);
    }
  }
  // Fix C (Round 2): países/regiões usam word boundary
  // (evita "interdita" casar com "ira" do Irã)
  const PAISES_REGEX = /\b(japao|japão|eua|ira|irã|florida|flórida|russia|rússia|ucrania|ucrânia|israel|china)\b/i;

  if (PAISES_REGEX.test(`${titulo} ${resumo}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
    score -= 60;
    bloqueadoPorPalavraChave = true;
    motivos.push('bloqueio: país/região (word boundary)');
  }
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

  const baixaUtilidade = detectarBaixaUtilidade(texto);
  if (baixaUtilidade.length > 0) {
    score -= 5 * baixaUtilidade.length;
    motivos.push(`conteúdo secundário: ${baixaUtilidade.join(', ')}`);
  }

  const fonteNormalizada = normalizar(fonte);
  if (fonteNormalizada.includes('seguranca') || fonteNormalizada.includes('policia')) {
    score += 10;
    motivos.push('fonte especializada');
  }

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
// CATEGORIA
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

  const climaEmCurso = [
    'chuva forte', 'temporal', 'tempestade', 'vendaval',
    'alagamento em', 'alagou em', 'enchente em', 'inundacao em', 'inundação em',
    'deslizamento em', 'desmoronamento em', 'transbordamento',
    'granizo', 'ciclone', 'tornado', 'furacão', 'furacao',
    'alerta meteorológico', 'alerta meteorologico',
    'alerta de chuva', 'alerta de tempestade',
    'aviso de tempestade', 'aviso meteorológico', 'aviso meteorologico',
    'defesa civil alerta', 'defesa civil emite',
    'risco hidrológico', 'risco hidrologico',
    'movimento de massa'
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

  // Fix A (Round 2): detectar negação — "não há interdição", "não foi interditada"
  const negacaoInterdicao = [
    'nao ha interdicao', 'nao houve interdicao',
    'nao foi interditada', 'nao foi interditado',
    'nao esta interditada', 'nao esta interditado',
    'sem interdicao', 'sem interdição',
    'nao ha bloqueio', 'sem bloqueio',
    'via nao foi interditada', 'pista nao foi interditada'
  ].some(t => t2.includes(normalizar(t)));

  const interditouVia = verboBloqueio && termoVia && !negacaoInterdicao;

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

  if (pontos.infraestrutura > 0 && !infraReal) {
    pontos.infraestrutura = 0;
  }

  const temViaReal = [
    'rodovia', 'avenida', 'rua', 'pista', 'estrada', 'via',
    'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-'
  ].some(t => t2.includes(normalizar(t)));

  const ehPrevisaoOuAlerta = [
    'previsão', 'previsao', 'alerta', 'aviso', 'defesa civil'
  ].some(t => t2.includes(normalizar(t)));

  if (pontos.clima > 0 && !temViaReal && !ehPrevisaoOuAlerta) {
    pontos.clima = 0;
  }

  const temAlgumaCategoria = Object.values(pontos).some(p => p > 0);
  if (!temAlgumaCategoria) return 'geral';

  let melhor = 'geral';
  let maior = 0;
  for (const cat in pontos) {
    if (pontos[cat] > maior) {
      maior = pontos[cat];
      melhor = cat;
    }
  }
  if (maior === 0) return 'geral';

  if (pontos.abastecimento > 0 && pontos.abastecimento >= maior - 3) {
    return 'abastecimento';
  }

  if (pontos.clima > 0 && pontos.clima >= maior - 3 &&
      pontos.clima >= pontos.transito - 3 && pontos.clima >= pontos.policial - 3) {
    return 'clima';
  }

    // Fix B (Round 2): infraestrutura tem precedência sobre transito
  // quando há evidência específica de infraestrutura
  const temEvidenciaInfraEspecifica = [
    'ponte interditada', 'ponte desabou', 'queda de ponte',
    'rompimento de barragem', 'barragem rompeu',
    'desabamento de estrutura', 'vazamento de gas',
    'vazamento de agua', 'explosao em'
  ].some(t => t2.includes(normalizar(t)));

  if (temEvidenciaInfraEspecifica && pontos.infraestrutura > 0) {
    return 'infraestrutura';
  }

  return melhor;
}

// ============================================================
// SEVERIDADE CRÍTICA
// ============================================================

function detectarSeveridadeCritica(texto, analise) {
  if (analise.nivel === 'CRÍTICO') return true;
  if (analise.baixaUtilidade && analise.baixaUtilidade.length > 0) return false;
  return TERMOS_SEVERIDADE_CRITICA.some(t => texto.includes(normalizar(t)));
}

// ============================================================
// A1 — HARD RULES REAPLICADAS
// ============================================================

function validarHardRulesReaplicadas(categoriaIA, t2, analise) {
  const cat = (categoriaIA || '').toLowerCase();
  const tem = (arr) => arr.some(t => t2.includes(normalizar(t)));

  if (cat === 'irrelevante' || cat === 'geral') {
    return { ok: true, motivo: null };
  }

  if (cat === 'clima') {
    const climaEmCurso = tem([
      'chuva forte', 'temporal', 'tempestade', 'vendaval',
      'alagamento em', 'alagou em', 'enchente em', 'inundacao em', 'inundação em',
      'deslizamento em', 'desmoronamento em', 'transbordamento',
      'granizo', 'ciclone', 'tornado', 'furacão', 'furacao',
      'alerta meteorológico', 'alerta meteorologico',
      'alerta de chuva', 'alerta de tempestade',
      'aviso de tempestade', 'aviso meteorológico', 'aviso meteorologico',
      'defesa civil alerta', 'defesa civil emite',
      'risco hidrológico', 'risco hidrologico',
      'movimento de massa'
    ]);

    const climaPrevisto = tem([
      'previsão de chuva', 'previsao de chuva',
      'previsão do tempo', 'previsao do tempo',
      'previsão de temporal', 'previsao de temporal',
      'previsão de tempestade', 'previsao de tempestade',
      'pode chover forte', 'chuvas previstas',
      'risco de temporal', 'risco de chuva',
      'frente fria chega', 'massa de ar frio',
      'onda de calor', 'onda de frio'
    ]);

    const temViaReal = tem([
      'rodovia', 'avenida', 'rua', 'pista', 'estrada', 'via',
      'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-'
    ]);

    const ehPrevisaoOuAlerta = tem([
      'previsão', 'previsao', 'alerta', 'aviso', 'defesa civil'
    ]);

    if (!climaEmCurso && !climaPrevisto) {
      return { ok: false, motivo: 'clima sem evidência de evento/aviso' };
    }
    if (!temViaReal && !ehPrevisaoOuAlerta) {
      return { ok: false, motivo: 'clima sem via ou alerta oficial' };
    }
    return { ok: true, motivo: null };
  }

  if (cat === 'transito') {
    const verboBloqueio = tem([
      'interdição', 'interdicao', 'interditado', 'interditada',
      'interditou', 'interdita',
      'bloqueio', 'bloqueado', 'bloqueada', 'bloqueou', 'bloqueia',
      'fechado', 'fechada', 'fechou', 'fecha'
    ]);

    const termoVia = tem([
      'via', 'rodovia', 'pista', 'avenida', 'rua', 'estrada',
      'br-', 'sp-', 'mg-', 'pr-', 'rs-', 'sc-', 'ba-'
    ]);

     // Fix A (Round 2): detectar negação — "não há interdição", "não foi interditada"
  const negacaoInterdicao = [
    'nao ha interdicao', 'nao houve interdicao',
    'nao foi interditada', 'nao foi interditado',
    'nao esta interditada', 'nao esta interditado',
    'sem interdicao', 'sem interdição',
    'nao ha bloqueio', 'sem bloqueio',
    'via nao foi interditada', 'pista nao foi interditada'
  ].some(t => t2.includes(normalizar(t)));

  const interditouVia = verboBloqueio && termoVia && !negacaoInterdicao;

    const transitoTier1 = tem([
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
    ]) || interditouVia;

    const transitoPrevisto = tem([
      'rodovia será interditada', 'rodovia sera interditada',
      'avenida será interditada', 'avenida sera interditada',
      'obra na rodovia', 'obras na rodovia',
      'interdição programada', 'interdicao programada',
      'interdição prevista', 'interdicao prevista',
      'bloqueio programado'
    ]);

    const pepsicoEnvolvida = ehPepsico(t2);

    const morteEmAcidente = tem([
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
    ]);

    if (morteEmAcidente && !pepsicoEnvolvida && !transitoTier1) {
      return { ok: false, motivo: 'morte em acidente sem PepsiCo nem interdição de via' };
    }

    if (!pepsicoEnvolvida && !transitoTier1 && !transitoPrevisto) {
      return { ok: false, motivo: 'transito sem interdição explícita de via nem PepsiCo' };
    }

    return { ok: true, motivo: null };
  }

  if (cat === 'greve') {
    const greveEmCurso = tem([
      'greve em andamento', 'greve começou', 'greve comecou',
      'greve geral', 'greve de caminhoneiros', 'greve dos caminhoneiros',
      'greve em fábrica', 'greve em fabrica', 'greve em indústria', 'greve em industria',
      'greve no transporte',
      'paralisação de caminhoneiros', 'paralisacao de caminhoneiros',
      'paralisação de transporte', 'paralisacao de transporte',
      'piquete', 'caminhoneiros bloqueiam', 'caminhoneiros fecham',
      'caminhoneiros paralisam'
    ]);

    const grevePrevista = tem([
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
    ]);

    if (!greveEmCurso && !grevePrevista) {
      return { ok: false, motivo: 'greve sem evidência de evento/ameaça' };
    }
    return { ok: true, motivo: null };
  }

  if (cat === 'abastecimento') {
    const abastecimentoEmCurso = tem([
      'falta de combustível', 'falta de combustivel',
      'falta de água', 'falta de agua',
      'posto sem combustível', 'posto sem combustivel',
      'crise de combustível', 'crise de combustivel',
      'crise hídrica', 'crise hidrica',
      'desabastecimento'
    ]);

    const abastecimentoPrevisto = tem([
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
    ]);

    if (!abastecimentoEmCurso && !abastecimentoPrevisto) {
      return { ok: false, motivo: 'abastecimento sem evidência de falta/risco' };
    }
    return { ok: true, motivo: null };
  }

  if (cat === 'policial') {
    const policialReal = tem([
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
    ]);

    if (!policialReal) {
      return { ok: false, motivo: 'policial sem evidência real de risco operacional' };
    }
    return { ok: true, motivo: null };
  }

  if (cat === 'infraestrutura') {
    const infraReal = tem([
      'falta de energia', 'apagão', 'apagao',
      'queda de energia', 'interrupção de energia', 'interrupcao de energia',
      'queda de ponte', 'ponte interditada', 'ponte desabou',
      'rompimento de barragem', 'barragem rompeu',
      'explosão em', 'explosao em',
      'vazamento de gás', 'vazamento de gas',
      'vazamento de produto químico', 'vazamento de produto quimico',
      'desabamento de estrutura', 'queda de torre', 'queda de poste'
    ]);

    if (!infraReal) {
      return { ok: false, motivo: 'infraestrutura sem evidência real' };
    }
    return { ok: true, motivo: null };
  }

  return { ok: true, motivo: null };
}

// ============================================================
// FIX 1 (v4.7) — SCORE DETERMINÍSTICO PARA FONTE OFICIAL
// ============================================================
// Fontes oficiais (INMET, CEMADEN, Defesa Civil, CRH) vêm estruturadas.
// Não precisa de IA — severidade é extraível do texto.
// Retorna score 0-100 baseado em padrões conhecidos.
function calcularScoreFonteOficial(textoNormalizado) {
  // Default: fonte oficial reconhecida, sem padrão específico
  let score = 65;

  // INMET — Severidade Grau
  if (textoNormalizado.includes('severidade grau: grande perigo')) return 90;
  if (textoNormalizado.includes('severidade grau: perigo potencial')) return 70;
  if (textoNormalizado.includes('severidade grau: perigo')) return 80;

  // CEMADEN — Risco Hidrológico / Movimento de Massa
  if (textoNormalizado.includes('risco hidrologico - muito alto')) return 90;
  if (textoNormalizado.includes('risco hidrologico - severo')) return 90;
  if (textoNormalizado.includes('risco hidrologico - alto')) return 85;
  if (textoNormalizado.includes('risco hidrologico - moderado')) return 70;
  if (textoNormalizado.includes('risco hidrologico - baixo')) return 50;
  if (textoNormalizado.includes('movimento de massa - muito alto')) return 90;
  if (textoNormalizado.includes('movimento de massa - alto')) return 85;
  if (textoNormalizado.includes('movimento de massa - moderado')) return 70;
  if (textoNormalizado.includes('movimento de massa - baixo')) return 50;

  return score;
}

// ============================================================
// DECIDIR PUBLICAÇÃO
// ============================================================

function decidirPublicacao(texto, analise, categoria, fonte) {
  // FIX 2 (v4.7) — hard stop diferenciado por score
  // Bloqueado + score baixo → nao_publicar (não salva)
  // Bloqueado + score alto → painel_interno (salva para revisão)
  if (analise.bloqueadoPorPalavraChave) {
    if (analise.score < LIMIAR_PAINEL_INTERNO) {
      return {
        status: 'nao_publicar',
        motivo: 'Bloqueada por palavra-chave — score baixo, descartada',
        limiarUsado: LIMIAR_PAINEL_INTERNO,
        severidadeCritica: false,
        riscoAlto: false
      };
    }
    return {
      status: 'painel_interno',
      motivo: 'Bloqueada por palavra-chave — painel interno (não publica)',
      limiarUsado: 0,
      severidadeCritica: false,
      riscoAlto: false
    };
  }

  const cat = (categoria || 'geral').toLowerCase();
  const limiar = LIMIARES_POR_CATEGORIA[cat] ?? LIMIARES_POR_CATEGORIA.padrao;
  const fonteNorm = normalizar(fonte);
  const fonteOficial = FONTES_OFICIAIS.some(f => fonteNorm.includes(normalizar(f)));
  const severidadeCritica = detectarSeveridadeCritica(texto, analise);
  const riscoAlto = (cat === 'policial' && ehLocalidadeRJ(analise.localidade));

  if (!analise.operacionalReal && !fonteOficial && !severidadeCritica && !riscoAlto) {
    if (analise.score >= LIMIAR_PAINEL_INTERNO) {
      return {
        status: 'painel_interno',
        motivo: 'Sem contexto operacional — fica no painel interno.',
        limiarUsado: LIMIAR_PAINEL_INTERNO,
        severidadeCritica,
        riscoAlto
      };
    }
    return {
      status: 'nao_publicar',
      motivo: 'Sem âncora ou contexto operacional.',
      limiarUsado: limiar,
      severidadeCritica,
      riscoAlto
    };
  }

  if (analise.score >= limiar) {
    return {
      status: 'publicar',
      motivo: `Score ${analise.score} >= limiar ${limiar} (${cat}).`,
      limiarUsado: limiar,
      severidadeCritica,
      riscoAlto
    };
  }

  if (severidadeCritica && analise.score >= LIMIAR_EXCECAO_CRITICA) {
    return {
      status: 'publicar_atencao',
      motivo: `Evento crítico com score ${analise.score}.`,
      limiarUsado: LIMIAR_EXCECAO_CRITICA,
      severidadeCritica,
      riscoAlto
    };
  }

  if (fonteOficial && analise.score >= LIMIAR_FONTE_OFICIAL) {
    return {
      status: 'publicar_atencao',
      motivo: `Fonte oficial "${fonte}" com score ${analise.score}.`,
      limiarUsado: LIMIAR_FONTE_OFICIAL,
      severidadeCritica,
      riscoAlto
    };
  }

  if (riscoAlto && analise.score >= LIMIAR_EXCECAO_CRITICA) {
    return {
      status: 'publicar_atencao',
      motivo: `Policial no RJ — risco alto pra operação.`,
      limiarUsado: LIMIAR_EXCECAO_CRITICA,
      severidadeCritica,
      riscoAlto
    };
  }

  if (analise.score >= LIMIAR_PAINEL_INTERNO) {
    return {
      status: 'painel_interno',
      motivo: `Score ${analise.score} abaixo do limiar público.`,
      limiarUsado: LIMIAR_PAINEL_INTERNO,
      severidadeCritica,
      riscoAlto
    };
  }

  return {
    status: 'nao_publicar',
    motivo: `Score ${analise.score} abaixo de todos os limiares.`,
    limiarUsado: limiar,
    severidadeCritica,
    riscoAlto
  };
}

// ============================================================
// GEOCODIFICAÇÃO
// ============================================================

async function geocodificar(cidade) {
  try {
    const response = await axios.get('https://nominatim.openstreetmap.org/search', {
      params: { q: `${cidade}, Brasil`, format: 'json', limit: 1 },
      headers: { 'User-Agent': 'Monitor-Impactos-PepsiCo/4.7' },
      timeout: 10000
    });
    if (response.data && response.data.length > 0) {
      return {
        lat: parseFloat(response.data[0].lat),
        lng: parseFloat(response.data[0].lon),
        cidade: response.data[0].display_name
      };
    }
  } catch (error) {
    console.log(`⚠️ Erro ao geocodificar "${cidade}":`, error.message);
  }
  return null;
}

// ============================================================
// EXPIRAÇÃO
// ============================================================

function calcularDataExpiracao(categoria, severidadeCritica) {
  const agora = new Date();
  const expira = new Date(agora);

  let dias = DIAS_PADRAO;
  if (categoria === 'greve') dias = 20;
  else if (categoria === 'policial' || categoria === 'transito') dias = 15;
  else if (categoria === 'clima') dias = 7;
  if (severidadeCritica) dias = Math.max(dias, 15);

  expira.setDate(expira.getDate() + dias);
  return expira;
}

// ============================================================
// ENVIAR RESUMO
// ============================================================

async function enviarResumo(noticiasCriticas) {

  if (noticiasCriticas.length === 0) {
    console.log('📧 Nenhuma notícia de alto impacto.');
    return;
  }

  if (!resend) {
    console.error('❌ E-mail não enviado: RESEND_API_KEY não configurada.');
    return;
  }

  const dataHora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const total = noticiasCriticas.length;

  const contagemCategorias = {};
  for (const noticia of noticiasCriticas) {
    const categoria = noticia.categoria || 'geral';
    contagemCategorias[categoria] = (contagemCategorias[categoria] || 0) + 1;
  }

  const emojis = {
    clima: '🌧️', policial: '🚔', transito: '🚧',
    greve: '🚛', infraestrutura: '🏗️', abastecimento: '⛽', geral: '📌'
  };

  let listaCategorias = '';
  for (const [categoria, quantidade] of Object.entries(contagemCategorias)) {
    const emoji = emojis[categoria] || '📌';
    listaCategorias += `<li><strong>${emoji} ${categoria}</strong>: ${quantidade}</li>`;
  }

  const linkSite = 'https://secury2026.github.io/monitor-de-impactos/';
  const assunto = `🚨 ${total} alerta(s) operacional(is) - Monitor PepsiCo`;

  const mensagemHtml = `
    <h2 style="color:#003da5;">🚛 Monitor de Impactos - PepsiCo</h2>
    <p><strong>Data/Hora:</strong> ${dataHora}</p>
    <p style="font-size:1.3rem;"><strong>📊 Total de alertas:</strong> ${total}</p>
    <div style="background:#eef2f6; padding:12px; border-radius:8px; margin:12px 0;">
      <h4 style="margin:0;">📋 Resumo por categoria</h4>
      <ul style="margin:8px 0 0 0; padding-left:20px;">${listaCategorias}</ul>
    </div>
    <p style="margin:16px 0;">
      <a href="${linkSite}" target="_blank"
         style="background:#003da5; color:white; padding:10px 20px; border-radius:8px; text-decoration:none; font-weight:bold;">
        🔍 Ver no Monitor
      </a>
    </p>
    <hr style="margin:24px 0; border:none; border-top:1px solid #e2e6ee;">
    <p style="color:#6b7a93; font-size:0.8rem;">Enviado automaticamente pelo Monitor de Impactos.</p>
  `;

  try {
    for (const destinatario of EMAIL_DESTINATARIOS) {
      const resultado = await resend.emails.send({
        from: EMAIL_REMETENTE,
        to: [destinatario],
        subject: assunto,
        html: mensagemHtml
      });
      if (resultado.error) {
        console.error(`❌ Erro ao enviar para ${destinatario}:`, resultado.error.message);
      } else {
        console.log(`📧 Alerta enviado para ${destinatario} (${total} notícias)`);
      }
    }
  } catch (error) {
    console.error('❌ Erro no envio:', error.message);
  }
}

// ============================================================
// A8 — RESERVA TRANSACIONAL GROQ
// ============================================================

async function reservarChamadaGroq(db, hoje, budget) {
  const ref = db.collection('metrics').doc(hoje);
  let reservado = false;
  let motivo = null;

  try {
    await db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      const d = doc.exists ? doc.data() : {};
      const callsTotal = d.groq_callsTotal || 0;
      const erros = d.groq_errosConsecutivos || 0;
      const ultimoErro = d.groq_ultimoErroEm?.toDate?.() || null;
      const remaining = d.groq_remainingAtLastCall;

      if (callsTotal >= budget) {
        motivo = 'budget_diario_atingido';
        return;
      }

      if (erros >= 3 && ultimoErro) {
        const diffMin = (new Date() - ultimoErro) / (1000 * 60);
        if (diffMin < 60) {
          motivo = 'circuit_breaker_aberto';
          return;
        }
      }

      if (remaining !== null && remaining !== undefined && remaining < 10) {
        motivo = 'quota_header_baixa';
        return;
      }

      tx.set(ref, {
        groq_callsTotal: FieldValue.increment(1),
        groq_reservasAbertas: FieldValue.increment(1),
        groq_lastReservaAt: new Date()
      }, { merge: true });

      reservado = true;
    });
  } catch (err) {
    console.log(`   ⚠️ Erro na reserva Groq: ${err.message}`);
    return { reservado: false, motivo: 'erro_transacao' };
  }

  return { reservado, motivo };
}

async function resolverChamadaGroq(db, hoje, sucesso, headers, status) {
  const ref = db.collection('metrics').doc(hoje);

  const update = {
    groq_reservasAbertas: FieldValue.increment(-1),
    groq_lastResolvedAt: new Date()
  };

  if (sucesso) {
    update.groq_callsSuccess = FieldValue.increment(1);
    update.groq_errosConsecutivos = 0;
    update.groq_ultimoErroEm = null;
  } else {
    update.groq_callsError = FieldValue.increment(1);
    update.groq_errosConsecutivos = FieldValue.increment(1);
    update.groq_ultimoErroEm = new Date();
  }

  if (status === 429) {
    update.groq_callsQuotaExceeded = FieldValue.increment(1);
  }

  if (headers) {
    if (headers.remaining !== -1 && headers.remaining !== undefined && headers.remaining !== null) {
      update.groq_remainingAtLastCall = headers.remaining;
    }
    if (headers.limit !== -1 && headers.limit !== undefined && headers.limit !== null) {
      update.groq_limitRequests = headers.limit;
    }
    if (headers.resetRequests) {
      update.groq_resetRequests = headers.resetRequests;
    }
  }

  try {
    await ref.set(update, { merge: true });
  } catch (err) {
    console.log(`   ⚠️ Erro ao resolver reserva Groq: ${err.message}`);
  }
}

// ============================================================
// ANÁLISE IA (GROQ)
// ============================================================

async function analisarNoticiaComIA(titulo, resumo) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return { data: null, headers: null, status: null, error: 'GROQ_API_KEY ausente' };
  }

  try {
    const response = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
      model: 'openai/gpt-oss-20b',
      messages: [
        {
          role: 'system',
          content: `Você é um analista de risco logístico da PepsiCo. Classifica notícias por RISCO FUTURO ou IMPACTO ATUAL em rotas, entregas, CD/fábrica, frota e segurança de funcionários.

CATEGORIAS: clima, transito, greve, policial, infraestrutura, abastecimento, irrelevante.

REGRA DA PERGUNTA ÚNICA (aplica primeiro):
"Essa notícia bloqueia, muda ou põe em risco concreto uma rota, entrega, unidade ou funcionário da PepsiCo nas próximas 72h?"
- Se NÃO → categoria="irrelevante", impacto=0, PARE.

REGRAS DE ACIDENTE (OBRIGATÓRIO):
1. Acidente com caminhão/carreta/ônibus SÓ é "transito" se a notícia disser EXPLICITAMENTE que a via foi INTERDITADA ou BLOQUEADA (rodovia, avenida, pista, rua).
   - "Caminhão tomba e interdita a Rodovia X" → transito, impacto 70-90
   - "Caminhão com soro tomba na Rodovia X" (sem menção a interdição) → irrelevante, impacto 0
   - "Carreta capota na BR-XXX" (sem interdição) → irrelevante, impacto 0
   - "Acidente com caminhão deixa trânsito lento" → transito, impacto 40-60
   - "Acidente com caminhão" (sem interdição nem lentidão) → irrelevante
2. Acidente de carro de passeio SEM bloqueio de via → irrelevante, sempre.

REGRAS DE MORTE EM ACIDENTE (OBRIGATÓRIO):
- Morte em acidente é SEMPRE "irrelevante", EXCETO se a notícia mencionar EXPLICITAMENTE:
  * funcionário/colaborador/motorista/vendedor da PepsiCo
  * veículo/caminhão/carreta da frota PepsiCo
  * unidade/CD/fábrica da PepsiCo
- Exemplos:
  * "Motorista da PepsiCo morre em acidente na BR-XXX" → transito, impacto 85-100
  * "Motociclista morre em acidente" → irrelevante
  * "Caminhão da PepsiCo envolvido em colisão" → transito, impacto 80+

REGRAS DE TRÂNSITO (além de acidentes):
- "Via interditada", "rodovia fechada", "pista bloqueada" → transito, impacto 70+
- "Obra na rodovia", "interdição programada" → transito, impacto 40-60
- "Trânsito intenso", "fluxo lento" sem interdição → irrelevante

REGRAS DE GREVE (crítico):
- Greve/paralisação de CAMINHONEIROS, rodoviários, portuários, fábrica, transporte → greve, impacto 70+
- Ameaça de greve, "pode começar", "assembleia decide" → greve, impacto 50-60
- Greve JÁ ENCERRADA ("aceitam acordo", "greve acabou") → irrelevante

REGRAS DE CLIMA:
- Temporal, chuvas fortes, alagamento, deslizamento, granizo, vendaval → clima, impacto 70+
- Alerta laranja/vermelho do INMET → clima, impacto 80+
- "Previsão de chuva leve", "sol com nuvens" → irrelevante
- Reportagem sobre estrago JÁ OCORRIDO (sem risco futuro) → irrelevante

REGRAS DE POLICIAL:
- Roubo de carga, facção/milícia, operação policial em comunidade, tiroteio com vítimas, ônibus/carro queimado, arrastão → policial, impacto 60-90
- Crime isolado (homicídio doméstico, briga, assalto a pedestre), prisão de político → irrelevante

REGRAS DE INFRAESTRUTURA:
- Queda de energia em região industrial, apagão, ponte interditada, rompimento de barragem → infraestrutura, impacto 60+
- "Nova estação de esgoto inaugurada" (evento positivo) → irrelevante

REGRAS DE ABASTECIMENTO:
- "Risco de racionamento", "reservatório em nível crítico", "risco de falta de combustível" → abastecimento, impacto 60+
- "Moradores JÁ estão sem água/luz há dias" → irrelevante

BLOQUEIO FORTE (irrelevante, impacto 0):
- Futebol, política (deputado/senador/vereador), celebridade, moda, gastronomia, receita
- Economia macro (dólar, bolsa, inflação), concursos
- Previsão do tempo genérica (sol/nublado/chuva leve)
- Artigos "como fazer", "dicas para", seguros
- Crimes domésticos, feminicídios, brigas, discussões de trânsito

IMPACTO (0-100):
- 80-100: bloqueio total / greve ativa / risco direto confirmado
- 60-79: interdição parcial / evento severo / previsão de risco alto
- 40-59: risco confirmado / alerta oficial / obra programada
- 20-39: relevância marginal
- 0-19: irrelevante

Responda APENAS JSON válido:
{"categoria": "nome", "impacto": 0-100, "motivo": "frase curta citando rota/unidade/frota"}
Se não conseguir, retorne: {"erro": "motivo"}`
        },
        {
          role: 'user',
          content: `Título: ${titulo}\nResumo: ${resumo}`
        }
      ],
      temperature: 0.1,
      response_format: { type: "json_object" }
    }, {
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 10000
    });

    const headers = {
      remaining: parseInt(response.headers['x-ratelimit-remaining-requests'] ?? '-1'),
      limit: parseInt(response.headers['x-ratelimit-limit-requests'] ?? '-1'),
      resetRequests: response.headers['x-ratelimit-reset-requests'] || null
    };

    try {
      let content = response.data.choices[0].message.content;
      content = content.replace(/```json/g, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(content);
      return { data: parsed, headers, status: response.status, error: null };
    } catch (parseErr) {
      console.log(`   ⚠️ Erro parse JSON da IA: ${parseErr.message}`);
      return { data: null, headers, status: response.status, error: 'JSON parse: ' + parseErr.message };
    }

  } catch (error) {
    let headers = null;
    if (error.response?.headers) {
      try {
        headers = {
          remaining: parseInt(error.response.headers['x-ratelimit-remaining-requests'] ?? '-1'),
          limit: parseInt(error.response.headers['x-ratelimit-limit-requests'] ?? '-1'),
          resetRequests: error.response.headers['x-ratelimit-reset-requests'] || null
        };
      } catch (e) { /* ignore */ }
    }
    console.log(`   ⚠️ Erro na IA: ${error.message}`);
    if (error.response && error.response.data) {
      console.log(`   Detalhe: ${JSON.stringify(error.response.data)}`);
    }
    return {
      data: null,
      headers,
      status: error.response?.status || null,
      error: error.message
    };
  }
}

// ============================================================
// A2 — REPROCESSAR QUARENTENA
// ============================================================

async function reprocessarQuarentena(db, MAX_REPROCESSAMENTO = 5) {
  console.log('\n🔄 Verificando quarentena (notícias com iaFalhou=true)...');

  const recuperadas = [];
  const agora = new Date();
  const hoje = agora.toISOString().split('T')[0];

  try {
    const snapshot = await db.collection('noticias')
      .where('iaFalhou', '==', true)
      .limit(50)
      .get();

    if (snapshot.empty) {
      console.log('   ✅ Nenhuma notícia em quarentena.');
      return recuperadas;
    }

    const candidatas = snapshot.docs
      .filter(d => {
        const dd = d.data();
        const tentativas = dd.tentativasQuarentena || 0;
        if (tentativas >= 5) return false;
        const prox = dd.proximaTentativaEm;
        if (prox) {
          const proxDate = prox.toDate ? prox.toDate() : new Date(prox);
          if (proxDate > agora) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const da = a.data().dataColeta?.toDate?.() || new Date(0);
        const db_ = b.data().dataColeta?.toDate?.() || new Date(0);
        return da - db_;
      })
      .slice(0, MAX_REPROCESSAMENTO);

    if (candidatas.length === 0) {
      console.log('   ✅ Nenhuma notícia elegível (cooldown ou tentativas esgotadas).');
      return recuperadas;
    }

    console.log(`   📋 ${candidatas.length} notícia(s) para reprocessar.`);

    for (const doc of candidatas) {
      const data = doc.data();
      const titulo = data.titulo || '';
      const resumo = data.resumo || '';
      const tentativasAtuais = data.tentativasQuarentena || 0;

      console.log(`   🔄 ${titulo.slice(0, 60)} (tentativa ${tentativasAtuais + 1}/5)`);

      try {
        const reserva = await reservarChamadaGroq(db, hoje, GROQ_BUDGET_DIARIO);
        if (!reserva.reservado) {
          console.log(`      ⏭️ Pulando — ${reserva.motivo}`);
          continue;
        }

        const iaResult = await analisarNoticiaComIA(titulo, resumo);
        const ia = iaResult.data;

        await resolverChamadaGroq(db, hoje, !!ia, iaResult.headers, iaResult.status);

        if (ia) {
          const textoCompleto = normalizar(`${titulo} ${resumo}`);
          const analise = calcularRelevancia(titulo, resumo, data.fonte || '');

          let categoria = ia.categoria;
          let scoreFinal = ia.categoria === 'irrelevante' ? 0 : ia.impacto;

          if (ia.categoria === 'irrelevante') {
            categoria = 'irrelevante';
            scoreFinal = 0;
            analise.operacionalReal = false;
            analise.motivos.push('IA declarou irrelevante (reprocessamento)');
          } else {
            const hard = validarHardRulesReaplicadas(categoria, textoCompleto, analise);
            if (!hard.ok) {
              categoria = 'geral';
              scoreFinal = 0;
              analise.operacionalReal = false;
              analise.motivos.push(`hard rule sobrepõe IA (reprocessamento): ${hard.motivo}`);
            } else {
              if (scoreFinal >= 40) {
                analise.operacionalReal = true;
                analise.motivos.push(`operacionalReal: IA confirmou (${categoria}/${scoreFinal})`);
              }
            }
          }

          analise.score = scoreFinal;
          let nivelFinal = 'DESCARTAR';
          if (scoreFinal >= 85) nivelFinal = 'CRÍTICO';
          else if (scoreFinal >= 70) nivelFinal = 'ALTO';
          else if (scoreFinal >= 40) nivelFinal = 'MONITORAR';
          analise.nivel = nivelFinal;

          const decisao = decidirPublicacao(textoCompleto, analise, categoria, data.fonte || '');

          const update = {
            iaFalhou: false,
            reprocessadoEm: agora,
            categoria,
            score: scoreFinal,
            nivel: nivelFinal,
            statusPublicacao: decisao.status,
            motivoPublicacao: decisao.motivo,
            limiarUsado: decisao.limiarUsado,
            severidadeCritica: decisao.severidadeCritica,
            riscoAlto: decisao.riscoAlto || false,
            operacionalReal: analise.operacionalReal,
            motivos: analise.motivos,
            tentativasQuarentena: tentativasAtuais + 1,
            ultimaTentativaEm: agora
          };

          await doc.ref.update(update);

          console.log(`      ✅ Recuperada: cat=${categoria} score=${scoreFinal} status=${decisao.status}`);

          if (decisao.status !== 'painel_interno' && decisao.status !== 'nao_publicar') {
            const noticiaRecuperada = {
              titulo,
              resumo,
              link: data.link,
              fonte: data.fonte,
              categoria,
              score: scoreFinal,
              nivel: nivelFinal,
              severidadeCritica: decisao.severidadeCritica,
              riscoAlto: decisao.riscoAlto || false,
              statusPublicacao: decisao.status
            };
            recuperadas.push(noticiaRecuperada);
          }
        } else {
          const novasTentativas = tentativasAtuais + 1;

          if (novasTentativas >= 5) {
            await doc.ref.update({
              tentativasQuarentena: novasTentativas,
              ultimaTentativaEm: agora,
              quarentenaEsgotada: true,
              motivoPublicacao: 'Quarentena esgotada após 5 tentativas — requer revisão manual'
            });
            console.log(`      ❌ Quarentena esgotada (${novasTentativas}/5)`);
          } else {
            const backoffMin = [30, 120, 360, 720, 1440][novasTentativas] || 1440;
            const proximaTentativa = new Date(agora.getTime() + backoffMin * 60 * 1000);
            await doc.ref.update({
              tentativasQuarentena: novasTentativas,
              ultimaTentativaEm: agora,
              proximaTentativaEm: proximaTentativa
            });
            console.log(`      ⏳ Falhou — próxima tentativa em ${backoffMin}min`);
          }
        }
      } catch (err) {
        console.error(`      💥 Erro no reprocessamento: ${err.message}`);
      }
    }

    console.log(`\n   📊 Recuperadas: ${recuperadas.length}`);
  } catch (err) {
    console.error(`❌ Erro ao verificar quarentena: ${err.message}`);
  }

  return recuperadas;
}

// ============================================================
// FIX 3 (v4.7) — PARSE COM RETRY VIA AXIOS
// ============================================================
// Antes usava rss-parser.parseURL (http nativo, UA padrão) — INMET
// bloqueava com ECONNRESET. Agora usa axios (UA custom + Accept +
// responseEncoding utf8) + parseString.
async function parseURLComRetry(parser, url, maxTentativas = 3) {
  const delays = [5000, 15000, 30000];
  let ultimoErro = null;

  for (let i = 0; i < maxTentativas; i++) {
    try {
      const response = await axios.get(url, {
        timeout: 20000,
        responseEncoding: 'utf8',
        headers: {
          'User-Agent': 'Monitor-Impactos-PepsiCo/4.7 (+https://github.com/secury2026/monitor-de-impactos)',
          'Accept': 'application/rss+xml, application/xml, text/xml, application/json, */*'
        }
      });
      const rawData = typeof response.data === 'string'
        ? response.data
        : response.data.toString();
      return await parser.parseString(rawData);
    } catch (err) {
      ultimoErro = err;
      console.log(`   ⚠️ Tentativa ${i + 1}/${maxTentativas} falhou: ${err.message}`);
      if (i < maxTentativas - 1) {
        const delay = delays[i] || 30000;
        console.log(`      Aguardando ${Math.round(delay / 1000)}s...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }

  throw ultimoErro;
}

// ============================================================
// CEMADEN — API JSON (wsAlertas2)
// ============================================================

async function buscarAlertasCemadenComRetry(maxTentativas = 3) {
  const delays = [5000, 15000, 30000];
  let ultimoErro = null;

  for (let i = 0; i < maxTentativas; i++) {
    try {
      const response = await axios.get('https://painelalertas.cemaden.gov.br/wsAlertas2', {
        timeout: 15000,
        headers: { 'User-Agent': 'Monitor-Impactos-PepsiCo/4.7' }
      });

      const alertas = response.data?.alertas || [];
      const ativos = alertas.filter(a => a.status === 1);
      console.log(`   📋 CEMADEN retornou ${alertas.length} alertas (${ativos.length} ativos)`);

      const severityOrder = { 'muito alto': 4, 'severo': 4, 'alto': 3, 'moderado': 2, 'baixo': 1 };

      return ativos
        .sort((a, b) => {
          const sevDiff = (severityOrder[b.nivel?.toLowerCase()] || 0) - (severityOrder[a.nivel?.toLowerCase()] || 0);
          if (sevDiff !== 0) return sevDiff;
          try {
            return new Date(b.datahoracriacao) - new Date(a.datahoracriacao);
          } catch (e) {
            return 0;
          }
        })
        .map(a => ({
          title: `CEMADEN: ${a.evento || 'Alerta'} em ${a.municipio || 'município'} (${a.uf || 'N/A'})`,
          link: `https://painelalertas.cemaden.gov.br/?cod=${a.cod_alerta}`,
          contentSnippet: `Nível: ${a.nivel || 'N/A'}. Município: ${a.municipio || 'N/A'}/${a.uf || 'N/A'}. Evento: ${a.evento || 'N/A'}.`,
          pubDate: (() => {
            if (!a.datahoracriacao) return new Date().toISOString();
            const d = new Date(a.datahoracriacao);
            return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
          })()
        }));

    } catch (err) {
      ultimoErro = err;
      console.log(`   ⚠️ CEMADEN tentativa ${i + 1}/${maxTentativas} falhou: ${err.message}`);
      if (i < maxTentativas - 1) {
        const delay = delays[i] || 30000;
        console.log(`      Aguardando ${Math.round(delay / 1000)}s...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }

  throw ultimoErro;
}

// ============================================================
// COLETA PRINCIPAL
// ============================================================

async function coletarNoticias() {

  console.log('📡 Iniciando Monitor de Impactos v4.7...');

if (getApps().length === 0) initializeApp();

const db = getFirestore();
const parser = new Parser();

const queueRepository = createQueueRepository(db);

function hashTexto(valor) {
  return createHash('sha256')
    .update(String(valor))
    .digest('hex');
}

  const hoje = new Date().toISOString().split('T')[0];

  try {
    const metricDoc = await db.collection('metrics').doc(hoje).get();
    if (metricDoc.exists) {
      const d = metricDoc.data();
      const erros = d.groq_errosConsecutivos || 0;
      const ultimoErro = d.groq_ultimoErroEm?.toDate?.();
      const circuitMsg = erros >= 3 && ultimoErro
        ? ` | circuit aberto (${Math.round((new Date() - ultimoErro) / 60000)}min atrás)`
        : '';
      console.log(`📊 Groq hoje: ${d.groq_callsTotal || 0}/${GROQ_BUDGET_DIARIO} chamadas, erros consecutivos: ${erros}${circuitMsg}`);
    } else {
      console.log(`📊 Groq hoje: 0/${GROQ_BUDGET_DIARIO} chamadas (primeiro run do dia)`);
    }
  } catch (e) {
    console.log(`⚠️ Não foi possível ler estado Groq: ${e.message}`);
  }

  let total = 0;
  const noticiasCriticas = [];

  const recuperadas = await reprocessarQuarentena(db);

  for (const r of recuperadas) {
    const deveAlertar =
      r.score >= SCORE_ALERTA ||
      r.severidadeCritica === true ||
      r.riscoAlto === true;
    if (deveAlertar) {
      noticiasCriticas.push(r);
    }
  }

  for (const fonte of FONTES) {
    try {
      console.log(`\n📡 ${fonte.nome}`);

      const ehCemaden = fonte.nome.includes('CEMADEN');
      const ehInmet = fonte.nome.includes('INMET');
      const ehFonteOficial = FONTES_OFICIAIS.some(f => normalizar(fonte.nome).includes(normalizar(f)));

      let feed;
      if (ehCemaden) {
        const items = await buscarAlertasCemadenComRetry();
        feed = { items };
      } else {
        feed = await parseURLComRetry(parser, fonte.url);
      }

      for (const item of feed.items.slice(0, MAX_NOTICIAS_POR_FONTE)) {
        const titulo = item.title || 'Sem título';
        const resumo = item.contentSnippet || item.content || item.description || '';
        const link = item.link || '#';
        const dataPub = item.pubDate ? new Date(item.pubDate) : new Date();

        const agora = new Date();

        // Filtro de data condicional por fonte
        if (ehCemaden) {
          // CEMADEN: status=1 = ativo, não filtra por idade
        } else if (ehInmet) {
          const fimMatch = resumo.match(/Fim[\s:]+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)/i);
          if (fimMatch) {
            const fimStr = fimMatch[1].replace(' ', 'T').replace(/\.\d+$/, '');
            const fimDate = new Date(fimStr + '-03:00');
            if (fimDate < agora) {
              console.log(`📰 ${titulo.slice(0, 70)}`);
              console.log(`   ⏰ Aviso INMET expirado (Fim: ${fimMatch[1]}) — IGNORADO`);
              continue;
            }
          } else {
            const idadeHoras = (agora - dataPub) / (1000 * 60 * 60);
            if (idadeHoras > 48) {
              console.log(`📰 ${titulo.slice(0, 70)}`);
              console.log(`   ⏰ Antiga (sem Fim extraível, ${Math.round(idadeHoras)}h) — IGNORADA`);
              continue;
            }
          }
        } else {
          const idadeHoras = (agora - dataPub) / (1000 * 60 * 60);
          if (idadeHoras > 48) {
            console.log(`📰 ${titulo.slice(0, 70)}`);
            console.log(`   ⏰ Antiga (${Math.round(idadeHoras)}h) — IGNORADA`);
            continue;
          }
        }

                // ==========================================================
        // V5.0 — INGESTÃO BRUTA
        // Registra a notícia antes da classificação da v4.7.
        // A fila não publica nem altera a decisão do coletor antigo.
        // ==========================================================

        const sourceId = normalizar(fonte.nome)
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '');

        const sourceItemKey = link && link !== '#'
          ? link.trim()
          : `${titulo.trim()}|${dataPub.toISOString()}`;

        const newsId = `news_${hashTexto(
          `${sourceId}|${sourceItemKey}`
        )}`;

        const queueId = `ing_${hashTexto(
          `${sourceId}|${sourceItemKey}`
        )}`;

        const rawHash = hashTexto(JSON.stringify({
          title: titulo,
          summary: resumo,
          link,
          publishedAt: dataPub.toISOString()
        }));

        try {
          await queueRepository.enqueue('ingestion', {
            queueId,
            newsId,
            sourceId,
            sourceItemKey,
            rawHash,

            raw: {
              title: titulo,
              link,
              summary: resumo,
              publishedAt: dataPub.toISOString(),
              sourceName: fonte.nome
            },

            maxAttempts: 5
          });

          console.log('   📥 V5: notícia registrada na ingestion_queue');
        } catch (queueError) {
          console.error(
            `   ⚠️ V5: falha ao registrar na ingestion_queue: ${queueError.message}`
          );
        }

        // ==========================================================
        // V4.7 — PRÉ-FILTRO ORIGINAL
        // ==========================================================

        if (deveDescartarAntesDeIA(titulo)) {
          console.log(`📰 ${titulo.slice(0, 70)}`);
          console.log(`   ⏭️ Pré-filtro — não gasta IA`);
          continue;
        }

        console.log(`📰 ${titulo.slice(0, 70)}`);

        const analise = calcularRelevancia(titulo, resumo, fonte.nome);
        const textoCompleto = normalizar(`${titulo} ${resumo}`);
        let categoria = determinarCategoria(analise, textoCompleto);
        let scoreFinal = analise.score;
        let nivelFinal = analise.nivel;
        let iaFalhou = false;

        // ==========================================================
        // FIX 1 (v4.7) — BYPASS IA PARA FONTE OFICIAL
        // ==========================================================
        // Fontes governamentais (INMET, CEMADEN, Defesa Civil, CRH)
        // vêm com severidade estruturada. Não precisa de IA.
        // Categoria forçada = clima; score determinístico.
        if (ehFonteOficial) {
          analise.bloqueadoPorPalavraChave = false;  // fonte oficial é confiável
          categoria = 'clima';
          const scoreOficial = calcularScoreFonteOficial(textoCompleto);
          scoreFinal = scoreOficial;
          analise.operacionalReal = true;
          analise.motivos.push(`Fonte oficial ${fonte.nome} — bypass IA (score ${scoreOficial})`);
          console.log(`   🏛️ Fonte oficial — bypass IA: cat=clima | score=${scoreOficial}`);
        } else if (!analise.bloqueadoPorPalavraChave) {
          // Fluxo normal de IA para fontes não-oficiais
          const reserva = await reservarChamadaGroq(db, hoje, GROQ_BUDGET_DIARIO);

          if (!reserva.reservado) {
            iaFalhou = true;
            console.log(`   ⏭️ IA pausada (${reserva.motivo}) — quarentena`);
          } else {
            const iaResult = await analisarNoticiaComIA(titulo, resumo);
            const ia = iaResult.data;

            await resolverChamadaGroq(db, hoje, !!ia, iaResult.headers, iaResult.status);

            if (ia) {
              const categoriaIA = ia.categoria;
              const scoreIA = ia.categoria === 'irrelevante' ? 0 : ia.impacto;

              if (categoriaIA === 'irrelevante') {
                categoria = 'irrelevante';
                scoreFinal = 0;
                analise.operacionalReal = false;
                analise.motivos.push('IA declarou irrelevante — sobrescreve keyword');
              } else {
                const hard = validarHardRulesReaplicadas(categoriaIA, textoCompleto, analise);
                if (!hard.ok) {
                  categoria = 'geral';
                  scoreFinal = 0;
                  analise.operacionalReal = false;
                  analise.motivos.push(`hard rule sobrepõe IA: ${hard.motivo}`);
                } else {
                  categoria = categoriaIA;
                  scoreFinal = scoreIA;
                  if (scoreFinal >= 40) {
                    analise.operacionalReal = true;
                    analise.motivos.push(`operacionalReal: IA confirmou (${categoriaIA}/${scoreFinal})`);
                  }
                }
              }

              console.log(`   🤖 IA: Categoria=${categoria} | Impacto=${scoreFinal} (${ia.motivo})`);
            } else {
              iaFalhou = true;
              console.log(`   ⚠️ IA falhou — quarentena (painel_interno)`);
            }
          }
        }

        console.log(`   📊 Score Final: ${scoreFinal}/100`);
        console.log(`   🎯 Âncoras: ${analise.ancoras.join(', ') || '—'}`);
        console.log(`   🏷️ Categoria Final: ${categoria}`);

        analise.score = scoreFinal;
        if (scoreFinal >= 85) nivelFinal = 'CRÍTICO';
        else if (scoreFinal >= 70) nivelFinal = 'ALTO';
        else if (scoreFinal >= 40) nivelFinal = 'MONITORAR';
        else nivelFinal = 'DESCARTAR';
        analise.nivel = nivelFinal;

        let decisao;
        if (iaFalhou) {
          decisao = {
            status: 'painel_interno',
            motivo: 'IA falhou (429/400/timeout/budget) — quarentena para reprocessamento',
            limiarUsado: 0,
            severidadeCritica: false,
            riscoAlto: false,
            iaFalhou: true
          };
        } else {
          decisao = decidirPublicacao(textoCompleto, analise, categoria, fonte.nome);
          decisao.iaFalhou = false;
        }

        console.log(`   🚦 ${decisao.status} — ${decisao.motivo}`);

        if (decisao.status === 'nao_publicar') {
          console.log('   ❌ DESCARTADA');
          continue;
        }

        const existing = await db.collection('noticias').where('link', '==', link).get();
        if (!existing.empty) {
          const existingData = existing.docs[0].data();
          if (existingData.iaFalhou) {
            console.log('   ⏭️ Já em quarentena (será reprocessada em run futuro)');
          } else {
            console.log('   ⏭️ Duplicada');
          }
          continue;
        }

        let localizacao = null;
        if (analise.localidade) {
          localizacao = await geocodificar(analise.localidade);
        }

        const palavrasEncontradas = [];
        for (const [tema, config] of Object.entries(EVENTOS_OPERACIONAIS)) {
          for (const p of config.palavras) {
            if (textoCompleto.includes(normalizar(p))) {
              palavrasEncontradas.push(p);
            }
          }
        }

        const noticia = {
          titulo,
          resumo,
          link,
          fonte: fonte.nome,
          categoria,

          statusPublicacao: decisao.status,
          motivoPublicacao: decisao.motivo,
          limiarUsado: decisao.limiarUsado,
          severidadeCritica: decisao.severidadeCritica,
          riscoAlto: decisao.riscoAlto || false,
          iaFalhou: decisao.iaFalhou || false,

          score: analise.score,
          nivel: analise.nivel,
          ancoras: analise.ancoras,
          contextos: analise.contextos,
          operacionalReal: analise.operacionalReal,
          motivos: analise.motivos,
          localidade: analise.localidade || null,
          rodovia: analise.rodovia || null,
          localizacao,

          lidaPor: [],
          reacoes: { '👍': 0, '⚠️': 0, '🔥': 0 },
          palavrasChaveEncontradas: palavrasEncontradas.length > 0 ? palavrasEncontradas : ['geral'],

          dataPublicacao: dataPub,
          dataColeta: new Date(),
          dataExpiracao: calcularDataExpiracao(categoria, decisao.severidadeCritica)
        };

        if (decisao.iaFalhou) {
          noticia.tentativasQuarentena = 0;
          noticia.proximaTentativaEm = new Date(Date.now() + 30 * 60 * 1000);
          noticia.ultimaTentativaEm = new Date();
        }

        await db.collection('noticias').add(noticia);
        total++;
        console.log('   ✅ SALVA');

        const deveAlertar =
          noticia.score >= SCORE_ALERTA ||
          decisao.severidadeCritica === true ||
          decisao.riscoAlto === true;

        if (deveAlertar && decisao.status !== 'painel_interno') {
          noticiasCriticas.push(noticia);
        }
      }
    } catch (error) {
      console.error(`❌ Erro em ${fonte.nome}:`, error.message);
    }
  }

  console.log(`\n✅ Total salvo: ${total} notícia(s)`);
  await enviarResumo(noticiasCriticas);
}

// ============================================================
// EXECUÇÃO
// ============================================================

if (require.main === module) {
  coletarNoticias()
    .then(() => {
      console.log('🏁 Coleta finalizada.');
      process.exit(0);
    })
    .catch(err => {
      console.error('💥 Erro na coleta:', err);
      process.exit(1);
    });
}

module.exports = {
  coletarNoticias,
  calcularRelevancia,
  determinarCategoria,
  decidirPublicacao,
  normalizar,
  ehPepsico,
  validarHardRulesReaplicadas,
  reprocessarQuarentena,
  calcularScoreFonteOficial,
  deveDescartarAntesDeIA
};
