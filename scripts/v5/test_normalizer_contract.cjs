"use strict";

const assert = require("node:assert/strict");

const {
  NORMALIZER_SCHEMA_VERSION,
  NORMALIZATION_STATUS,
  validateRawNewsDocument,
  validateNormalizedNewsDocument,
  validateNormalizationResult
} = require("./normalizer_contract.cjs");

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
    rawHash: "hash_test_001",
    raw: {
      title: "Acidente provoca interdição em rodovia",
      link: "https://example.com/noticia",
      summary: "Colisão causa bloqueio parcial da rodovia.",
      publishedAt: "2026-12-30T12:00:00.000Z",
      sourceName: "Fonte de teste"
    },
    ...overrides
  };
}

function createNormalizedNews(overrides = {}) {
  return {
    newsId: "news_test_001",
    sourceId: "source_test",
    rawHash: "hash_test_001",
    normalizerVersion: NORMALIZER_SCHEMA_VERSION,
    normalizedAt: "2027-01-01T12:00:00.000Z",
    normalized: {
      title: "Acidente provoca interdição em rodovia",
      summary: "Colisão causa bloqueio parcial da rodovia.",
      locationText: null,
      eventType: "acidente",
      keywords: ["acidente", "interdição", "rodovia"]
    },
    ...overrides
  };
}

test("Aceita documento raw_news válido", () => {
  const result = validateRawNewsDocument(createRawNews());

  assert.equal(result.valid, true);
});

test("Rejeita documento raw_news nulo", () => {
  const result = validateRawNewsDocument(null);

  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem newsId", () => {
  const result = validateRawNewsDocument({
    ...createRawNews(),
    newsId: ""
  });

  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem sourceId", () => {
  const result = validateRawNewsDocument({
    ...createRawNews(),
    sourceId: ""
  });

  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem rawHash", () => {
  const result = validateRawNewsDocument({
    ...createRawNews(),
    rawHash: ""
  });

  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem título", () => {
  const result = validateRawNewsDocument({
    ...createRawNews(),
    raw: {
      title: " "
    }
  });

  assert.equal(result.valid, false);
});

test("Aceita raw_news sem campos opcionais", () => {
  const result = validateRawNewsDocument({
    newsId: "news_test_001",
    sourceId: "source_test",
    rawHash: "hash_test_001",
    raw: {
      title: "Notícia de teste"
    }
  });

  assert.equal(result.valid, true);
});

test("Rejeita data de publicação inválida", () => {
  const result = validateRawNewsDocument({
    ...createRawNews(),
    raw: {
      title: "Notícia de teste",
      publishedAt: "data-invalida"
    }
  });

  assert.equal(result.valid, false);
});

test("Aceita documento normalizado válido", () => {
  const result = validateNormalizedNewsDocument(
    createNormalizedNews()
  );

  assert.equal(result.valid, true);
});

test("Rejeita documento normalizado sem newsId", () => {
  const result = validateNormalizedNewsDocument({
    ...createNormalizedNews(),
    newsId: ""
  });

  assert.equal(result.valid, false);
});

test("Rejeita versão incompatível do normalizador", () => {
  const result = validateNormalizedNewsDocument({
    ...createNormalizedNews(),
    normalizerVersion: 999
  });

  assert.equal(result.valid, false);
});

test("Rejeita documento normalizado sem título", () => {
  const document = createNormalizedNews();

  document.normalized.title = "";

  const result = validateNormalizedNewsDocument(document);

  assert.equal(result.valid, false);
});

test("Rejeita keywords que não sejam lista", () => {
  const document = createNormalizedNews();

  document.normalized.keywords = "acidente";

  const result = validateNormalizedNewsDocument(document);

  assert.equal(result.valid, false);
});

test("Rejeita keywords com elementos vazios", () => {
  const document = createNormalizedNews();

  document.normalized.keywords = [
    "acidente",
    "",
    "rodovia"
  ];

  const result = validateNormalizedNewsDocument(document);

  assert.equal(result.valid, false);
});

test("Aceita resultado de normalização concluído", () => {
  const result = validateNormalizationResult({
    newsId: "news_test_001",
    status: NORMALIZATION_STATUS.NORMALIZED,
    document: createNormalizedNews()
  });

  assert.equal(result.valid, true);
});

test("Rejeita resultado com newsId diferente do documento", () => {
  const result = validateNormalizationResult({
    newsId: "news_diferente",
    status: NORMALIZATION_STATUS.NORMALIZED,
    document: createNormalizedNews()
  });

  assert.equal(result.valid, false);
});

test("Aceita resultado rejeitado com motivo", () => {
  const result = validateNormalizationResult({
    newsId: "news_test_001",
    status: NORMALIZATION_STATUS.REJECTED,
    reason: "Documento inválido."
  });

  assert.equal(result.valid, true);
});

test("Rejeita resultado rejeitado sem motivo", () => {
  const result = validateNormalizationResult({
    newsId: "news_test_001",
    status: NORMALIZATION_STATUS.REJECTED
  });

  assert.equal(result.valid, false);
});

test("Rejeita status desconhecido", () => {
  const result = validateNormalizationResult({
    newsId: "news_test_001",
    status: "unknown"
  });

  assert.equal(result.valid, false);
});

test("Rejeita resultado sem newsId", () => {
  const result = validateNormalizationResult({
    status: NORMALIZATION_STATUS.REJECTED,
    reason: "Documento inválido."
  });

  assert.equal(result.valid, false);
});

process.stdout.write("\n====================================\n");
process.stdout.write(`RESULTADO W2-1: ${passed + failed} testes\n`);
process.stdout.write(`Aprovados: ${passed}\n`);
process.stdout.write(`Falhas: ${failed}\n`);
process.stdout.write("====================================\n");

if (failed > 0) {
  process.exitCode = 1;
}
