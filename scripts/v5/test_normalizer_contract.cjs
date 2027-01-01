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
    console.log(`✅ ${name}`);
  } catch (error) {
    failed++;
    console.error(`❌ ${name}`);
    console.error(error.message);
  }
}

const validRawNews = {
  newsId: "news_test_001",
  sourceId: "source_test",
  sourceItemKey: "item_001",
  rawHash: "hash_test_001",
  raw: {
    title: "Acidente provoca interdição em rodovia",
    link: "https://example.com/noticia",
    summary: "Interdição parcial da rodovia.",
    publishedAt: "2026-12-30T12:00:00.000Z",
    sourceName: "Fonte de teste"
  },
  ingestionQueueId: "ing_test_001",
  schemaVersion: 1,
  ingestedAt: "2026-12-30T12:05:00.000Z"
};

const validNormalizedNews = {
  newsId: "news_test_001",
  sourceId: "source_test",
  rawHash: "hash_test_001",
  normalizerVersion: NORMALIZER_SCHEMA_VERSION,
  normalizedAt: "2026-12-30T12:10:00.000Z",
  normalized: {
    title: "Acidente provoca interdição em rodovia",
    summary: "Interdição parcial da rodovia.",
    locationText: "Rodovia não identificada",
    eventType: "acidente",
    keywords: ["acidente", "rodovia", "interdição"]
  }
};

test("Aceita documento raw_news válido", () => {
  const result = validateRawNewsDocument(validRawNews);
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
});

test("Rejeita documento raw_news nulo", () => {
  const result = validateRawNewsDocument(null);
  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem newsId", () => {
  const document = { ...validRawNews };
  delete document.newsId;

  const result = validateRawNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem sourceId", () => {
  const document = { ...validRawNews };
  delete document.sourceId;

  const result = validateRawNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem rawHash", () => {
  const document = { ...validRawNews };
  delete document.rawHash;

  const result = validateRawNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita documento raw_news sem título", () => {
  const document = {
    ...validRawNews,
    raw: { ...validRawNews.raw, title: "" }
  };

  const result = validateRawNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Aceita raw_news sem campos opcionais", () => {
  const document = {
    ...validRawNews,
    raw: {
      title: "Notícia de teste"
    }
  };

  const result = validateRawNewsDocument(document);
  assert.equal(result.valid, true);
});

test("Rejeita data de publicação inválida", () => {
  const document = {
    ...validRawNews,
    raw: {
      ...validRawNews.raw,
      publishedAt: "data-invalida"
    }
  };

  const result = validateRawNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Aceita documento normalizado válido", () => {
  const result = validateNormalizedNewsDocument(validNormalizedNews);
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
});

test("Rejeita documento normalizado sem newsId", () => {
  const document = { ...validNormalizedNews };
  delete document.newsId;

  const result = validateNormalizedNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita versão incompatível do normalizador", () => {
  const document = {
    ...validNormalizedNews,
    normalizerVersion: 999
  };

  const result = validateNormalizedNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita normalized sem título", () => {
  const document = {
    ...validNormalizedNews,
    normalized: {
      ...validNormalizedNews.normalized,
      title: ""
    }
  };

  const result = validateNormalizedNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita keywords que não sejam uma lista", () => {
  const document = {
    ...validNormalizedNews,
    normalized: {
      ...validNormalizedNews.normalized,
      keywords: "acidente"
    }
  };

  const result = validateNormalizedNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Rejeita keywords com elementos vazios", () => {
  const document = {
    ...validNormalizedNews,
    normalized: {
      ...validNormalizedNews.normalized,
      keywords: ["acidente", ""]
    }
  };

  const result = validateNormalizedNewsDocument(document);
  assert.equal(result.valid, false);
});

test("Aceita resultado de normalização concluído", () => {
  const result = validateNormalizationResult({
    newsId: "news_test_001",
    status: NORMALIZATION_STATUS.NORMALIZED,
    document: validNormalizedNews
  });

  assert.equal(result.valid, true);
});

test("Rejeita resultado com newsId diferente do documento", () => {
  const result = validateNormalizationResult({
    newsId: "news_diferente",
    status: NORMALIZATION_STATUS.NORMALIZED,
    document: validNormalizedNews
  });

  assert.equal(result.valid, false);
});

test("Aceita resultado rejeitado com motivo", () => {
  const result = validateNormalizationResult({
    newsId: "news_test_001",
    status: NORMALIZATION_STATUS.REJECTED,
    reason: "Conteúdo sem informações suficientes."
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
    status: NORMALIZATION_STATUS.PENDING
  });

  assert.equal(result.valid, false);
});

console.log("\n------------------------------");
console.log(`Resultado: ${passed} aprovados; ${failed} falhas.`);
console.log("------------------------------");

if (failed > 0) {
  process.exitCode = 1;
}
