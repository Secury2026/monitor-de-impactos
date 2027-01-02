"use strict";

const {
  NORMALIZER_SCHEMA_VERSION,
  NORMALIZATION_STATUS,
  validateRawNewsDocument,
  validateNormalizationResult
} = require("./normalizer_contract.cjs");

const STOP_WORDS = new Set([
  "a", "as", "ao", "aos", "aquela", "aquele", "com",
  "como", "da", "das", "de", "do", "dos", "e", "em",
  "entre", "era", "essa", "esse", "esta", "este",
  "foi", "foram", "ha", "mais", "mas", "na", "nas",
  "no", "nos", "o", "os", "ou", "para", "pela",
  "pelas", "pelo", "pelos", "por", "que", "se",
  "sem", "sob", "sua", "suas", "seu", "seus",
  "um", "uma", "umas", "uns"
]);

const EVENT_RULES = [
  {
    type: "acidente",
    terms: [
      "acidente", "colisao", "capotamento", "tombamento",
      "atropelamento", "engavetamento"
    ]
  },
  {
    type: "greve",
    terms: [
      "greve", "paralisacao", "paralisado", "paralisada",
      "manifestacao", "protesto", "mobilizacao sindical"
    ]
  },
   {
    type: "interdicao",
    terms: [
      "interdicao",
      "interditada", "interditado", "interditou",
      "interditam", "interditaram",
      "bloqueio de via", "bloqueio de pista",
      "bloqueio de rodovia", "bloqueio de avenida",
      "bloqueio de rua",
      "bloqueio na via", "bloqueio na pista",
      "bloqueio na rodovia", "bloqueio na avenida",
      "bloqueio na rua",
      "via bloqueada", "pista bloqueada",
      "rodovia bloqueada", "avenida bloqueada", "rua bloqueada",
      "via interditada", "pista interditada",
      "rodovia interditada", "avenida interditada", "rua interditada",
      "bloqueiam rodovia", "bloqueiam via", "bloqueiam pista",
      "bloqueiam avenida", "bloqueiam rua",
      "bloquearam rodovia", "bloquearam via", "bloquearam pista",
      "interditam rodovia", "interditam via", "interditam pista",
      "interditaram rodovia", "interditaram via", "interditaram pista"
    ]
  },
  {
    type: "clima",
    terms: [
      "chuva", "tempestade", "temporal", "enchente",
      "alagamento", "inundacao", "deslizamento",
      "vendaval", "granizo", "estiagem", "seca",
      "calor extremo", "onda de calor", "onda de frio",
      "frio extremo", "temperatura recorde",
      "maior temperatura"
    ]
  },
  {
    type: "seguranca",
    terms: [
      "roubo", "furto", "assalto", "sequestro",
      "violencia", "crime", "invasao"
    ]
  },
  {
    type: "infraestrutura",
    terms: [
      "obra", "obras", "manutencao", "ponte",
      "viaduto", "pavimento", "infraestrutura"
    ]
  },
  {
    type: "logistica",
    terms: [
      "logistica", "transporte", "abastecimento",
      "distribuicao", "carga", "descarga"
    ]
  },
  {
    type: "transito",
    terms: [
      "transito", "congestionamento", "engarrafamento",
      "lentidao", "rodovia", "estrada", "desvio"
    ]
  }
];

function normalizeWhitespace(value) {
  return value
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeForMatching(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normalizeTitle(value) {
  return normalizeWhitespace(value);
}

// Correção 1: limpeza de ruído antes de normalizar o summary
function limparRuido(summary) {
  if (typeof summary !== "string") {
    return summary;
  }

  return summary
    // Remove "LEIA TAMBÉM" e tudo depois (links de notícias relacionadas)
    .replace(/\bLEIA TAMB[EÉ]M\b[\s\S]*$/i, "")
    // Remove "GloboPop: ..." até o fim da frase
    .replace(/GloboPop[^.]*\.?/gi, "")
    // Remove chamadas comuns
    .replace(/clique para ver[^.]*\.?/gi, "")
    .replace(/veja outras medidas[^.]*\.?/gi, "")
    .replace(/veja o v[ií]deo[^.]*\.?/gi, "")
    .replace(/veja tamb[eé]m[^.]*\.?/gi, "")
    // Limpa múltiplos espaços
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSummary(value) {
  if (typeof value !== "string") {
    return null;
  }

  const cleaned = limparRuido(value);
  const normalized = normalizeWhitespace(cleaned);

  return normalized.length > 0 ? normalized : null;
}

function extractKeywords(title, summary) {
  const text = normalizeForMatching(
    `${title} ${summary || ""}`
  );

  const words = text.match(/[a-z0-9]{4,}/g) || [];
  const uniqueWords = [];
  const seen = new Set();

  for (const word of words) {
    if (STOP_WORDS.has(word) || seen.has(word)) {
      continue;
    }

    seen.add(word);
    uniqueWords.push(word);

    if (uniqueWords.length >= 15) {
      break;
    }
  }

  return uniqueWords;
}

// Correção 2: detectEventType por score (título 2×)
function detectEventType(title, summary) {
  const titleText = normalizeForMatching(title || "");
  const summaryText = normalizeForMatching(summary || "");

  let bestType = null;
  let bestScore = 0;

  for (const rule of EVENT_RULES) {
    let titleScore = 0;
    let summaryScore = 0;

    for (const term of rule.terms) {
      if (titleText.includes(term)) {
        titleScore++;
      }
      if (summaryText.includes(term)) {
        summaryScore++;
      }
    }

    // Título vale 2× (sinal mais forte do tema)
    const totalScore = titleScore * 2 + summaryScore;

    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestType = rule.type;
    }
  }

  return bestScore > 0 ? bestType : null;
}

function createRejectedResult(newsId, reason, errors = []) {
  return {
    newsId: typeof newsId === "string" ? newsId : "unknown",
    status: NORMALIZATION_STATUS.REJECTED,
    reason,
    errors
  };
}

function normalizeRawNewsDocument(rawNews, options = {}) {
  const rawValidation = validateRawNewsDocument(rawNews);

  if (!rawValidation.valid) {
    return createRejectedResult(
      rawNews && rawNews.newsId,
      "Documento raw_news inválido.",
      rawValidation.errors
    );
  }

  const title = normalizeTitle(rawNews.raw.title);
  const summary = normalizeSummary(rawNews.raw.summary);

  const normalizedAt = options.normalizedAt ||
    new Date().toISOString();

  if (
    typeof normalizedAt !== "string" ||
    Number.isNaN(Date.parse(normalizedAt))
  ) {
    return createRejectedResult(
      rawNews.newsId,
      "Data de normalização inválida."
    );
  }

  const document = {
    newsId: rawNews.newsId,
    sourceId: rawNews.sourceId,
    rawHash: rawNews.rawHash,
    normalizerVersion: NORMALIZER_SCHEMA_VERSION,
    normalizedAt,
    normalized: {
      title,
      summary,
      locationText: null,
      eventType: detectEventType(title, summary),
      keywords: extractKeywords(title, summary),
      link: rawNews.raw.link || null,
      sourceName: rawNews.raw.sourceName || null,
      publishedAt: rawNews.raw.publishedAt || null
    }
  };

  const result = {
    newsId: rawNews.newsId,
    status: NORMALIZATION_STATUS.NORMALIZED,
    document
  };

  const resultValidation = validateNormalizationResult(result);

  if (!resultValidation.valid) {
    return createRejectedResult(
      rawNews.newsId,
      "Documento gerado não passou na validação.",
      resultValidation.errors
    );
  }

  return result;
}

module.exports = {
  normalizeRawNewsDocument
};
