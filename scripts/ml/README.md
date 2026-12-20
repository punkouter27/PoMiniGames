# Unified Offline ML / RL Pipeline (`scripts/ml/`)

Consolidates training, INT8 quantization, ONNX emission, IRLS fitting, and parallel seed evaluation with **zero Python dependency** and **$0 runtime cloud-AI cost**.

| File | Purpose |
|---|---|
| `trainer.mjs` | Shared AdamW + cosine-LR MLP trainer (`createMlp`, `forwardMlp`, `trainMlp`) |
| `quantizeInt8.mjs` | Symmetric per-layer INT8 quantizer producing `.qmlp` binary buffers (~4× smaller than FP32) |
| `onnxEmit.mjs` | Canonical dependency-free ONNX opset-13 protobuf writer (`Gemm` / `Relu` / `Tanh` / `Sigmoid` / `Softmax`) |
| `irls.mjs` | Shared L2-regularized Newton/IRLS logistic regression + seed holdout splitter (used by MarbleRace & PoCabinet) |
| `parallelSweep.mjs` | Node `worker_threads` parallel seed sweep harness for multi-core self-play |
| `run-azure-job.ps1` | Optional offline-only **Azure Container Apps Jobs** (scale-to-zero, dry-run default) launcher |

Live clients execute **100% locally in the browser** via `onnxPolicyRunner.js` + `policyWorker.js` (`<= 1.0 ms` AI frame budget), respecting CSP (`no 'unsafe-eval'`) and protecting the Azure F1 331 MB/day transfer limit.
