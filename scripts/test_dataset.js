// ============================================================
// DATASET DE TESTES — Wave 0
// ============================================================
// Cada caso documenta um comportamento esperado do pipeline v4.7+.
// Fonte: logs reais do monitor (v4.4 a v4.7) + casos da arquitetura.
//
// Formato:
//   id                  — identificador único
//   titulo, resumo, fonte — entrada
//   categoria_esperada  — categoria final produzida
//   decisao_esperada    — 'nao_publicar' | 'painel_interno' | 'publicar' | 'publicar_atencao'
//   ia_simulada         — opcional: {categoria, impacto} simula resposta da IA
//   skip                — opcional: pula o teste (para casos que precisam IA real)
//   nota                — por que esse é o comportamento esperado

module.exports = [
  // ============================================================
  // INMET (fonte oficial, bypass IA determinístico)
  // ============================================================
  {
    id: 'inmet_001',
    titulo: 'Aviso de Onda de Calor. Severidade Grau: Grande Perigo',
    resumo: 'INMET publica aviso. Risco à saúde. Temperatura 5°C acima da média por período maior do que 5 dias.',
    fonte: 'INMET - Alertas',
    categoria_esperada: 'clima',
    decisao_esperada: 'publicar',
    nota: 'Fonte oficial + Grande Perigo = score 90 (bypass IA)'
  },
  {
    id: 'inmet_002',
    titulo: 'Aviso de Tempestade. Severidade Grau: Perigo Potencial',
    resumo: 'INMET publica aviso. Chuva entre 20 e 30 mm/h. Baixo risco de corte de energia.',
    fonte: 'INMET - Alertas',
    categoria_esperada: 'clima',
    decisao_esperada: 'publicar',
    nota: 'Fonte oficial + Perigo Potencial = score 70 (bypass IA)'
  },
  {
    id: 'inmet_003',
    titulo: 'Aviso de Tempestade. Severidade Grau: Perigo',
    resumo: 'INMET publica aviso. Chuva entre 30 e 60 mm/h. Risco de corte de energia.',
    fonte: 'INMET - Alertas',
    categoria_esperada: 'clima',
    decisao_esperada: 'publicar',
    nota: 'Fonte oficial + Perigo = score 80 (bypass IA)'
  },

  // ============================================================
  // CEMADEN (fonte oficial, bypass IA determinístico)
  // ============================================================
  {
    id: 'cemaden_001',
    titulo: 'CEMADEN: Risco Hidrológico - Alto em CACHOEIRA DO SUL (RS)',
    resumo: 'Nível: Alto. Município: CACHOEIRA DO SUL/RS. Evento: Risco Hidrológico - Alto.',
    fonte: 'CEMADEN - Alertas',
    categoria_esperada: 'clima',
    decisao_esperada: 'publicar',
    nota: 'Fonte oficial + Risco Hidrológico Alto = score 85 (bypass IA)'
  },
  {
    id: 'cemaden_002',
    titulo: 'CEMADEN: Risco Hidrológico - Moderado em DOM PEDRITO (RS)',
    resumo: 'Nível: Moderado. Município: DOM PEDRITO/RS. Evento: Risco Hidrológico - Moderado.',
    fonte: 'CEMADEN - Alertas',
    categoria_esperada: 'clima',
    decisao_esperada: 'publicar',
    nota: 'Fonte oficial + Risco Hidrológico Moderado = score 70'
  },
  {
    id: 'cemaden_003',
    titulo: 'CEMADEN: Movimento de Massa - Alto em PETRÓPOLIS (RJ)',
    resumo: 'Nível: Alto. Município: PETRÓPOLIS/RJ. Evento: Movimento de Massa - Alto.',
    fonte: 'CEMADEN - Alertas',
    categoria_esperada: 'clima',
    decisao_esperada: 'publicar',
    nota: 'Fonte oficial + Movimento de Massa Alto = score 85'
  },

  // ============================================================
  // Bloqueios absolutos (não chamam IA, não publicam)
  // ============================================================
  {
    id: 'bloq_001',
    titulo: 'Especialista vê Inter em cenário grave e projeta bom futuro para o Vasco',
    resumo: 'Análise do Campeonato Brasileiro aponta cenário difícil para o Internacional.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Futebol bloqueado. Caso real que publicou como infraestrutura em v4.0'
  },
  {
    id: 'bloq_002',
    titulo: 'A sorte grande mora em SP? Estado lidera ranking de apostas vencedoras',
    resumo: 'Levantamento mostra que paulistas ganharam mais na loteria em 2026.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Aposta/loteria bloqueado'
  },
  {
    id: 'bloq_003',
    titulo: 'Ibovespa caminha para fechar ano turbulento no verde',
    resumo: 'Bolsa de valores acumula alta no ano apesar de volatilidade.',
    fonte: 'CNN Brasil',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Mercado financeiro bloqueado'
  },
  {
    id: 'bloq_004',
    titulo: 'Lula define ministros palacianos e prepara nova rodada de anúncios',
    resumo: 'Presidente anuncia nomes para o governo federal.',
    fonte: 'CNN Brasil',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Política/ministro bloqueado'
  },
  {
    id: 'bloq_005',
    titulo: 'Botafogo anuncia contratação do volante Jair, ex-Vasco',
    resumo: 'Reforço para a temporada 2027.',
    fonte: 'CNN Brasil',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Futebol bloqueado'
  },
  {
    id: 'bloq_006',
    titulo: 'Governo dos EUA emite alerta de segurança para o Réveillon de Copacabana',
    resumo: 'Embaixada americana recomenda cautela a cidadãos no Rio.',
    fonte: 'G1 - Rio de Janeiro',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'EUA bloqueado (internacional)'
  },

  // ============================================================
  // Pré-filtros (não chamam IA, não publicam)
  // ============================================================
  {
    id: 'pref_001',
    titulo: 'Previsão do tempo hoje para Santana de Parnaíba (SP): Sol com diminuição de nuvens',
    resumo: 'Temperatura máxima de 32°C.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Previsão do tempo por cidade — prefilter'
  },
  {
    id: 'pref_002',
    titulo: 'VÍDEOS: MG1 de quarta-feira, 30 de dezembro de 2026',
    resumo: 'Confira os destaques do telejornal.',
    fonte: 'G1 - Minas Gerais',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Vídeo digest — prefilter'
  },

  // ============================================================
  // Transito — hard rules 2 camadas
  // ============================================================
  {
    id: 'trans_001',
    titulo: 'Caminhão com 3 toneladas de soro hospitalar tomba na Rodovia Magalhães',
    resumo: 'Motorista ficou ferido. Não há interdição da via.',
    fonte: 'G1 - Campinas',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Transito SEM interdição e SEM PepsiCo — hard rule rejeita'
  },
  {
    id: 'trans_002',
    titulo: 'Motociclista morre em acidente na MG-030',
    resumo: 'Colisão entre moto e carro de passeio. Via não foi interditada.',
    fonte: 'G1 - Minas Gerais',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Morte em acidente SEM PepsiCo — hard rule rejeita'
  },
  {
    id: 'trans_003',
    titulo: 'Caminhão tomba e interdita a Rodovia dos Bandeirantes',
    resumo: 'Acidente interditou todas as faixas da rodovia no km 42. Trânsito parado nos dois sentidos.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'transito',
    decisao_esperada: 'publicar',
    nota: 'Interdição explícita de via — hard rule aprova'
  },
  {
    id: 'trans_004',
    titulo: 'Carreta capota e bloqueia a SP-330, trânsito parado',
    resumo: 'Acidente na rodovia Anhanguera deixa faixas bloqueadas.',
    fonte: 'G1 - Campinas',
    categoria_esperada: 'transito',
    decisao_esperada: 'publicar',
    nota: 'Interdição explícita (SP-330 + bloqueia)'
  },
  {
    id: 'trans_005',
    titulo: 'Motorista da PepsiCo morre em acidente na BR-381',
    resumo: 'Colisão entre caminhão da PepsiCo e carreta na BR-381 deixa um morto.',
    fonte: 'G1 - Minas Gerais',
    categoria_esperada: 'transito',
    decisao_esperada: 'publicar',
    nota: 'PepsiCo explícita — hard rule aprova mesmo sem interdição'
  },
  {
     id: 'trans_006',
    titulo: 'Caminhão da PepsiCo envolvido em colisão na Anhanguera',
    resumo: 'Veículo da frota PepsiCo colidiu com carro na rodovia.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'transito',
    decisao_esperada: 'publicar',
    ia_simulada: { categoria: 'transito', impacto: 80 },
    nota: 'PepsiCo explícita via frota — IA confirma transito, hard rule aprova'
  },

  // ============================================================
  // Infraestrutura
  // ============================================================
  {
    id: 'infra_001',
    titulo: 'Ponte interditada após desabamento em Minas Gerais',
    resumo: 'Estrutura cedeu na BR-040. Trânsito desviado pela rota alternativa.',
    fonte: 'G1 - Minas Gerais',
    categoria_esperada: 'infraestrutura',
    decisao_esperada: 'publicar',
    nota: 'Ponte interditada — hard rule aprova'
  },

  // ============================================================
  // Greve
  // ============================================================
  {
    id: 'greve_001',
    titulo: 'Greve de caminhoneiros no Paraná afeta entrega da PepsiCo',
    resumo: 'Caminhoneiros bloqueiam rodovias federais no estado.',
    fonte: 'G1 - Paraná',
    categoria_esperada: 'greve',
    decisao_esperada: 'publicar',
    nota: 'Greve em curso + localidade'
  },
  {
     id: 'greve_002',
    titulo: 'Trabalhadores de empresas de ônibus encerram greve no Rio de Janeiro',
    resumo: 'Motoristas aceitam acordo salarial e voltam ao trabalho.',
    fonte: 'Agência Brasil',
    categoria_esperada: 'irrelevante',
    decisao_esperada: 'nao_publicar',
    ia_simulada: { categoria: 'irrelevante', impacto: 0 },
    nota: 'Greve encerrada — IA declara irrelevante'
  },

  // ============================================================
  // Bloqueio + score alto → painel_interno (salva para revisão)
  // ============================================================
  {
    id: 'painel_001',
    titulo: 'Falta de luz fecha bares no Rio, provoca prejuízo milionário e preocupação',
    resumo: 'Comerciantes estão sem luz há dias após temporal. Prejuízo milionário.',
    fonte: 'G1 - Rio de Janeiro',
    categoria_esperada: 'clima',
    decisao_esperada: 'painel_interno',
    ia_simulada: { categoria: 'clima', impacto: 40 },
    nota: 'Bloqueio ("estão sem luz") + IA classifica clima 40 → painel interno'
  },
  {
   id: 'painel_002',
    titulo: 'Mananciais da Grande SP têm maior entrada de água em dezembro em 27 anos',
    resumo: 'Sistemas de abastecimento registram boa recuperação.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'abastecimento',
    decisao_esperada: 'painel_interno',
    ia_simulada: { categoria: 'abastecimento', impacto: 30 },
    nota: 'Bloqueio + IA classifica abastecimento 30 → painel interno'
  },

  // ============================================================
  // Bloqueio + score baixo → nao_publicar (não salva)
  // ============================================================
  {
    id: 'bloq_low_001',
    titulo: 'Cidade de SP registra 37,4°C e bate recorde histórico de calor em dezembro',
    resumo: 'Segundo o Inmet, foi o dezembro mais quente desde 1961.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'clima',
    decisao_esperada: 'nao_publicar',
    nota: 'Bloqueio + score baixo (2) → descartada (não salva)'
  },
  {
    id: 'bloq_low_001',
    titulo: 'Cidade de SP registra 37,4°C e bate recorde histórico de calor em dezembro',
    resumo: 'Segundo o Inmet, foi o dezembro mais quente desde 1961.',
    fonte: 'G1 - São Paulo',
    categoria_esperada: 'geral',
    decisao_esperada: 'nao_publicar',
    nota: 'Keyword-only não detecta "calor" sem "onda de calor"/"calor extremo". Sem IA, cat=geral, dec=nao_publicar'
  }
];
