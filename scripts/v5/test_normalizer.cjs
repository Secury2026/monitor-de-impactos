
"use strict";

const assert = require("node:assert/strict");

const {
  NORMALIZATION_STATUS
} = require("./normalizer_contract.cjs");

const {
  normalizeRawNewsDocument
} = require("./normalizer.cjs");

let passed = 0;
let failed = 0;

function test(name, callback) {
  try {
    callback();
    passed++;
    process.stdout.write(`PASS: ${name}\n`);
  } catch (error) {
    failed++;
    process.stdout.write(`FAIL: ${name}\n`);
    process.stdout.write(`  ${error.message}\n`);
  }
}

function createRawNews(overrides = {}) {
  return {
    newsId: "news_test_001",
    sourceId: "source_test",
    sourceItemKey: "item_001",
    rawHash: "hash_test_001",
    raw: {
      title: "Acidente provoca interdição em rodovia",
      link: "https://example.com/noticia",
      summary: "Colisão causa bloqueio parcial da rodovia.",
      publishedAt: "2026-12-30T12:00:00.000Z",
      sourceName: "Fonte de teste"
    },
    ingestionQueueId: "ing_test_001",
    schemaVersion: 1,
    ingestedAt: "2026-12-30T12:05:00.000Z",
    ...overrides
  };
}

const FIXED_DATE = "2027-01-01T12:00:00.000Z";

test("Normaliza uma notícia válida", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.NORMALIZED);
  assert.equal(result.newsId, "news_test_001");
  assert.equal(result.document.normalized.title,
    "Acidente provoca interdição em rodovia");
});

test("Preserva newsId, sourceId e rawHash", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.newsId, "news_test_001");
  assert.equal(result.document.sourceId, "source_test");
  assert.equal(result.document.rawHash, "hash_test_001");
});

test("Registra a versão numérica do normalizador", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalizerVersion, 1);
  assert.equal(typeof result.document.normalizerVersion, "number");
});

test("Usa a data informada nas opções", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalizedAt, FIXED_DATE);
});

test("Rejeita documento raw_news nulo", () => {
  const result = normalizeRawNewsDocument(null);

  assert.equal(result.status, NORMALIZATION_STATUS.REJECTED);
});

test("Rejeita notícia sem título", () => {
  const rawNews = createRawNews({
    raw: {
      title: " ",
      summary: "Resumo de teste"
    }
  });

  const result = normalizeRawNewsDocument(rawNews);

  assert.equal(result.status, NORMALIZATION_STATUS.REJECTED);
});

test("Normaliza espaços repetidos no título", () => {
  const rawNews = createRawNews({
    raw: {
      title: "  Acidente   em   rodovia  "
    }
  });

  const result = normalizeRawNewsDocument(
    rawNews,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.title,
    "Acidente em rodovia");
});

test("Normaliza espaços repetidos no resumo", () => {
  const rawNews = createRawNews({
    raw: {
      title: "Notícia de teste",
      summary: "  Bloqueio   parcial   na rodovia.  "
    }
  });

  const result = normalizeRawNewsDocument(
    rawNews,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.summary,
    "Bloqueio parcial na rodovia.");
});

test("Extrai palavras-chave sem duplicatas", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  const keywords = result.document.normalized.keywords;

  assert.ok(keywords.length > 0);
  assert.equal(new Set(keywords).size, keywords.length);
});

test("Identifica evento do tipo acidente", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "acidente");
});

test("Identifica evento do tipo greve", () => {
  const rawNews = createRawNews({
    raw: {
      title: "Greve paralisa transporte na região",
      summary: "Trabalhadores iniciaram paralisação."
    }
  });

  const result = normalizeRawNewsDocument(
    rawNews,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "greve");
});

test("Identifica evento do tipo clima", () => {
  const rawNews = createRawNews({
    raw: {
      title: "Temporal provoca alagamentos",
      summary: "Chuva forte atinge a região."
    }
  });

  const result = normalizeRawNewsDocument(
    rawNews,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, "clima");
});

test("Retorna tipo nulo quando não identifica evento", () => {
  const rawNews = createRawNews({
    raw: {
      title: "Empresa anuncia novo investimento",
      summary: "Projeto prevê expansão das operações."
    }
  });

  const result = normalizeRawNewsDocument(
    rawNews,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.document.normalized.eventType, null);
});

test("Não inventa localização", () => {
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

test("Preserva a data original da publicação", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(
    result.document.normalized.publishedAt,
    "2026-12-30T12:00:00.000Z"
  );
});

test("Rejeita data de normalização inválida", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: "data-invalida" }
  );

  assert.equal(result.status, NORMALIZATION_STATUS.REJECTED);
});

test("Não modifica o documento raw_news original", () => {
  const rawNews = createRawNews();
  const original = JSON.stringify(rawNews);

  normalizeRawNewsDocument(
    rawNews,
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(JSON.stringify(rawNews), original);
});

test("Retorna motivo ao rejeitar documento inválido", () => {
  const result = normalizeRawNewsDocument(null);

  assert.equal(typeof result.reason, "string");
  assert.ok(result.reason.length > 0);
});

test("Retorna resultado com newsId correspondente", () => {
  const result = normalizeRawNewsDocument(
    createRawNews(),
    { normalizedAt: FIXED_DATE }
  );

  assert.equal(result.newsId, result.document.newsId);
});

process.stdout.write("\n====================================\n");
process.stdout.write(`RESULTADO W2-2: ${passed + failed} testes\n`);
process.stdout.write(`Aprovados: ${passed}\n`);
process.stdout.write(`Falhas: ${failed}\n`);
process.stdout.write("====================================\n");

if (failed > 0) {
  process.exitCode = 1;
}
