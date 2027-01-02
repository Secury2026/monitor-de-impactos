"use strict";

const assert = require("node:assert/strict");

const {
  NORMALIZATION_STATUS
} = require("./normalizer_contract.cjs");

const {
  normalizeRawNewsDocument
} = require("./normalizer.cjs");

const FIXED_DATE = "2027-01-01T12:00:00.000Z";

function createRawNews(overrides = {}) {
  return {
    newsId: "news_test_001",
    sourceId: "source_test_001",
    rawHash: "hash_test_001",
    raw: {
      title: "Acidente causa congestionamento em rodovia",
      summary: "Informação operacional para teste.",
      link: "https://example.com/noticia",
      sourceName: "Fonte de teste",
      publishedAt: "2027-01-01T10:00:00.000Z"
    },
    ...overrides
  };
}

let passed = 0;
let failed = 0;

function test(name, callback) {
  try {
    callback();
    passed++;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}`);
    console.error(error.message);
  }
}

test("Normaliza documento raw válido", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.equal(result.newsId, "news_test_001");
});

test("Preserva newsId", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.newsId, "news_test_001");
});

test("Preserva sourceId", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.sourceId, "source_test_001");
});

test("Preserva rawHash", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.rawHash, "hash_test_001");
});

test("Remove espaços excedentes do título", () => {
  const raw = createRawNews();

  raw.raw.title = "  Acidente   em   rodovia  ";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.title, "Acidente em rodovia");
});

test("Normaliza resumo vazio para null", () => {
  const raw = createRawNews();

  raw.raw.summary = "   ";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.summary, null);
});

test("Normaliza resumo ausente para null", () => {
  const raw = createRawNews();

  delete raw.raw.summary;

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.summary, null);
});

test("Identifica evento do tipo acidente", () => {
  const raw = createRawNews();

  raw.raw.title = "Colisão entre veículos";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "acidente");
});

test("Identifica evento do tipo greve", () => {
  const raw = createRawNews();

  raw.raw.title = "Trabalhadores anunciam greve";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "greve");
});

// Ajustado: novo EVENT_RULES.interdicao exige contexto de via
test("Identifica evento do tipo interdição", () => {
  const raw = createRawNews();

  raw.raw.title = "Rodovia tem bloqueio de pista";
  raw.raw.summary = "Via interditada nos dois sentidos.";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "interdicao");
});

test("Identifica evento do tipo clima", () => {
  const raw = createRawNews();

  raw.raw.title = "Temporal provoca alagamento";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "clima");
});

test("Identifica evento do tipo segurança", () => {
  const raw = createRawNews();

  raw.raw.title = "Roubo de carga em rodovia";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "seguranca");
});

test("Identifica evento do tipo infraestrutura", () => {
  const raw = createRawNews();

  raw.raw.title = "Obras em ponte provocam alterações";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "infraestrutura");
});

test("Identifica evento do tipo logística", () => {
  const raw = createRawNews();

  raw.raw.title = "Problemas no abastecimento de cargas";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "logistica");
});

test("Identifica evento do tipo trânsito", () => {
  const raw = createRawNews();

  raw.raw.title = "Congestionamento em rodovia";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "transito");
});

test("Retorna null quando não identifica evento", () => {
  const raw = createRawNews();

  raw.raw.title = "Empresa anuncia novo produto";
  raw.raw.summary = "Novidade apresentada ao mercado.";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, null);
});

test("Extrai palavras-chave únicas", () => {
  const raw = createRawNews();

  raw.raw.title = "Acidente rodovia acidente";
  raw.raw.summary = "Rodovia apresenta congestionamento.";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  const keywords = result.document.normalized.keywords;

  assert.equal(new Set(keywords).size, keywords.length);
  assert.ok(keywords.includes("acidente"));
  assert.ok(keywords.includes("rodovia"));
});

test("Limita palavras-chave a 15 itens", () => {
  const raw = createRawNews();

  raw.raw.title =
    "acidente congestionamento rodovia transporte abastecimento distribuição segurança infraestrutura manutenção bloqueio manifestação paralisação temporal enchente deslizamento";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.ok(result.document.normalized.keywords.length <= 15);
});

test("Mantém localização como null nesta etapa", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.locationText, null);
});

test("Preserva link e nome da fonte", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(
    result.document.normalized.link,
    "https://example.com/noticia"
  );

  assert.equal(
    result.document.normalized.sourceName,
    "Fonte de teste"
  );
});

test("Rejeita data de normalização inválida", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: "data-invalida" }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.REJECTED);
});

test("Rejeita documento raw inválido", () => {
  const result = normalizeRawNewsDocument(
    null,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.REJECTED);
});

test("Não altera o documento raw original", () => {
  const raw = createRawNews();
  const original = JSON.stringify(raw);

  normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(JSON.stringify(raw), original);
});

// ============================================================
// Testes novos — correções do normalizer (ruído, score, interdicao)
// ============================================================

test("Remove LEIA TAMBÉM do summary", () => {
  const raw = createRawNews();

  raw.raw.summary =
    "Pacientes sofrem com calor extremo. LEIA TAMBÉM MP pede bloqueio de R$ 10 bilhões";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.ok(!result.document.normalized.summary.includes("LEIA TAMBÉM"));
  assert.ok(!result.document.normalized.summary.includes("bloqueio de R$"));
});

test("Remove GloboPop do summary", () => {
  const raw = createRawNews();

  raw.raw.summary =
    "Pacientes sofrem com calor extremo. GloboPop: clique para ver os vídeos do palco";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.ok(!result.document.normalized.summary.includes("GloboPop"));
  assert.ok(!result.document.normalized.summary.includes("clique para ver"));
});

test("Detecta clima quando título é sobre calor extremo", () => {
  const raw = createRawNews();

  raw.raw.title =
    "Pacientes sofrem com calor extremo em hospitais de São Paulo";
  raw.raw.summary =
    "A cidade registrou a maior temperatura para dezembro. LEIA TAMBÉM MP pede bloqueio de R$ 10 bilhões";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.equal(result.document.normalized.eventType, "clima");
});

test("Detecta interdicao quando título fala de bloqueio de via", () => {
  const raw = createRawNews();

  raw.raw.title = "Caminhoneiros bloqueiam rodovia em SP";
  raw.raw.summary = "Bloqueio de rodovia desde as 6h";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.equal(result.document.normalized.eventType, "interdicao");
});

test("Não detecta interdicao para bloqueio financeiro", () => {
  const raw = createRawNews();

  raw.raw.title = "MP pede bloqueio de R$ 10 bilhões de empresa";
  raw.raw.summary = "Ação judicial pede bloqueio de valores";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.notEqual(result.document.normalized.eventType, "interdicao");
});

test("Detecta acidente quando título menciona acidente", () => {
  const raw = createRawNews();

  raw.raw.title = "Acidente com caminhão interdita rodovia";
  raw.raw.summary = "Colisão deixou faixas bloqueadas";

  const result = normalizeRawNewsDocument(
    raw,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.equal(result.document.normalized.eventType, "acidente");
});

console.log("");
console.log(`RESULTADO W2-2: ${passed} aprovados; ${failed} falharam.`);

if (failed > 0) {
  process.exitCode = 1;
}
