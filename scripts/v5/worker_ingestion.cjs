
const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const {
  createQueueRepository
} = require("./queue_repository.cjs");

const {
  validateIngestionItem
} = require("./queue_contract.cjs");

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_LEASE_MS = 120000;

function createWorkerId() {
  const runId = process.env.GITHUB_RUN_ID || "manual";
  const attempt = process.env.GITHUB_RUN_ATTEMPT || "1";

  return `ingestion-worker-${runId}-${attempt}`;
}

async function processIngestionBatch(options = {}) {
  const {
    repository,
    workerId,
    batchSize = DEFAULT_BATCH_SIZE,
    leaseMs = DEFAULT_LEASE_MS
  } = options;

  if (!repository) {
    throw new Error("Queue repository obrigatório.");
  }

  if (!workerId) {
    throw new Error("Worker ID obrigatório.");
  }

  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new Error("batchSize precisa estar entre 1 e 50.");
  }

  const result = {
    claimed: 0,
    completed: 0,
    failed: 0,
    empty: false
  };

  console.log("======================================");
  console.log("V5.0 — WORKER DE INGESTÃO");
  console.log(`Worker: ${workerId}`);
  console.log(`Lote máximo: ${batchSize}`);
  console.log("======================================");

  for (let index = 0; index < batchSize; index++) {
    let item = null;

    try {
      item = await repository.claimNext(
        "ingestion",
        workerId,
        leaseMs
      );

      if (!item) {
        result.empty = result.claimed === 0;
        console.log("📭 Nenhum item pendente disponível.");
        break;
      }

      result.claimed++;

      console.log(`📥 Item reservado: ${item.id}`);
      console.log(`   Tentativa: ${item.attempts}/${item.maxAttempts}`);

      const validation = validateIngestionItem(item);

      if (!validation.valid) {
        throw new Error(
          `Validação inválida: ${validation.errors.join(" | ")}`
        );
      }

    const completion = await repository.completeWithRaw(
  "ingestion",
  item.id,
  workerId,
  item.leaseToken
);

console.log(
  `📦 Notícia preservada em raw_news: ${completion.newsId}`
);
      result.completed++;

      console.log(`✅ Ingestão validada: ${item.id}`);

    } catch (error) {
      result.failed++;

      console.error(
        `❌ Falha no processamento: ${error.message}`
      );

      if (item && item.id && item.leaseToken) {
        try {
          const failure = await repository.fail(
            "ingestion",
            item.id,
            workerId,
            item.leaseToken,
            error.message
          );

          console.log(
            `↪️ Resultado da tentativa: ${failure.status}`
          );

        } catch (failureError) {
          console.error(
            `❌ Não foi possível registrar a falha: ${failureError.message}`
          );
        }
      } else {
        throw error;
      }
    }
  }

  console.log("======================================");
  console.log("RESUMO DA EXECUÇÃO");
  console.log(`Reservados: ${result.claimed}`);
  console.log(`Validados: ${result.completed}`);
  console.log(`Falhas: ${result.failed}`);
  console.log("======================================");

  return result;
}

async function main() {
  if (getApps().length === 0) {
    initializeApp();
  }

  const db = getFirestore();
  const repository = createQueueRepository(db);

  const workerId = createWorkerId();

  const batchSize = Number(
    process.env.INGESTION_BATCH_SIZE || DEFAULT_BATCH_SIZE
  );

  const result = await processIngestionBatch({
    repository,
    workerId,
    batchSize
  });

  if (result.failed > 0) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error("❌ Erro fatal no worker:", error);
    process.exitCode = 1;
  });
}

module.exports = {
  processIngestionBatch,
  createWorkerId
};
