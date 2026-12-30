// ============================================================
// TEST HARNESS — Wave 0 (v2)
// ============================================================
// v2 mudanças:
//   - Aplica deveDescartarAntesDeIA (prefilter) antes de tudo
//   - Aplica validarHardRulesReaplicadas também no caminho não-IA
//   - Imprime analise.motivos nos casos que falham (diagnóstico)

const {
  calcularRelevancia,
  determinarCategoria,
  decidirPublicacao,
  normalizar,
  validarHardRulesReaplicadas,
  calcularScoreFonteOficial,
  deveDescartarAntesDeIA
} = require('./coletar.js');

const FONTES_OFICIAIS_LOCAL = ['inmet', 'cemaden', 'defesa civil', 'defesa_civil', 'crh'];
const dataset = require('./test_dataset.js');

async function testarCaso(caso) {
  // 1. Prefilter (antes de tudo)
  if (deveDescartarAntesDeIA(caso.titulo)) {
    return {
      decisao: 'nao_publicar',
      categoria: 'geral',
      scoreFinal: 0,
      bloqueado: false,
      motivo: 'Pré-filtro — descartada antes de IA',
      motivos: ['prefilter match']
    };
  }

  const analise = calcularRelevancia(caso.titulo, caso.resumo, caso.fonte);
  const textoCompleto = normalizar(`${caso.titulo} ${caso.resumo}`);

  const ehFonteOficial = FONTES_OFICIAIS_LOCAL.some(f =>
    normalizar(caso.fonte).includes(normalizar(f))
  );

  let categoria, scoreFinal;

  if (ehFonteOficial) {
    // Bypass IA — determinístico
    analise.bloqueadoPorPalavraChave = false;
    categoria = 'clima';
    scoreFinal = calcularScoreFonteOficial(textoCompleto);
    analise.operacionalReal = true;
   } else if (analise.bloqueadoPorPalavraChave) {
    // Hard stop — bloqueado por keyword. Categoria final forçada 'geral'.
    // (determinarCategoria pode retornar categoria espúria quando bloqueado)
    categoria = 'geral';
    scoreFinal = analise.score;
  }
  } else if (caso.ia_simulada) {
    // Simula resposta da IA + valida com hard rules
    const categoriaIA = caso.ia_simulada.categoria;
    const scoreIA = categoriaIA === 'irrelevante' ? 0 : caso.ia_simulada.impacto;

    if (categoriaIA === 'irrelevante') {
      categoria = 'irrelevante';
      scoreFinal = 0;
      analise.operacionalReal = false;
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
        if (scoreFinal >= 40) analise.operacionalReal = true;
      }
    }
  } else {
    // Sem IA — só keywords determinísticas
    categoria = determinarCategoria(analise, textoCompleto);
    scoreFinal = analise.score;
  }

  analise.score = scoreFinal;

  let nivelFinal = 'DESCARTAR';
  if (scoreFinal >= 85) nivelFinal = 'CRÍTICO';
  else if (scoreFinal >= 70) nivelFinal = 'ALTO';
  else if (scoreFinal >= 40) nivelFinal = 'MONITORAR';
  analise.nivel = nivelFinal;

  const decisao = decidirPublicacao(textoCompleto, analise, categoria, caso.fonte);

  return {
    decisao: decisao.status,
    categoria,
    scoreFinal,
    bloqueado: analise.bloqueadoPorPalavraChave,
    motivo: decisao.motivo,
    motivos: analise.motivos || []
  };
}

async function main() {
  console.log('🧪 RODANDO HARNESS DE TESTES — Wave 0 (v2)\n');

  const resultados = { passou: 0, falhou: 0, skipped: 0 };

  for (const caso of dataset) {
    if (caso.skip) {
      console.log(`⏭️  [SKIP] ${caso.id} — ${caso.nota || 'adiado para Wave 1'}`);
      resultados.skipped++;
      continue;
    }

    try {
      const resultado = await testarCaso(caso);

      const okCategoria = !caso.categoria_esperada ||
        resultado.categoria === caso.categoria_esperada;
      const okDecisao = !caso.decisao_esperada ||
        resultado.decisao === caso.decisao_esperada;

      if (okCategoria && okDecisao) {
        console.log(`✅ [PASS] ${caso.id} — ${caso.titulo.slice(0, 55)}`);
        resultados.passou++;
      } else {
        console.log(`❌ [FAIL] ${caso.id} — ${caso.titulo.slice(0, 55)}`);
        console.log(`   esperado: cat="${caso.categoria_esperada}" dec="${caso.decisao_esperada}"`);
        console.log(`   obtido:   cat="${resultado.categoria}" dec="${resultado.decisao}" (score ${resultado.scoreFinal})`);
        console.log(`   motivo:   ${resultado.motivo}`);
        if (resultado.motivos && resultado.motivos.length > 0) {
          console.log(`   motivos:  ${resultado.motivos.join(' | ')}`);
        }
        resultados.falhou++;
      }
    } catch (err) {
      console.log(`💥 [ERROR] ${caso.id} — ${err.message}`);
      resultados.falhou++;
    }
  }

  console.log(`\n📊 RESUMO:`);
  console.log(`   ✅ Passou:   ${resultados.passou}`);
  console.log(`   ❌ Falhou:   ${resultados.falhou}`);
  console.log(`   ⏭️  Skipped:  ${resultados.skipped}`);
  console.log(`   Total:      ${dataset.length}`);

  if (resultados.falhou > 0) {
    console.log(`\n⚠️  ${resultados.falhou} teste(s) falharam. Investigue antes de avançar.`);
    process.exit(1);
  } else {
    console.log(`\n🎉 Todos os testes passaram!`);
    process.exit(0);
  }
}

main().catch(err => {
  console.error('💥 Erro fatal:', err);
  process.exit(1);
});
