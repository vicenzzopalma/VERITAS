import express from "express";

import * as PainelController from "../controllers/PainelController";
import isPainel, { painelLimiter } from "../middleware/isPainel";

// Painel do Esfera (docs/painel-esfera.md). Desligado (503) sem PAINEL_TOKEN e sem
// nenhuma conexão liberada enquanto PAINEL_CONEXOES estiver vazia.
const painelRoutes = express.Router();

painelRoutes.use("/internal/painel", painelLimiter, isPainel);
painelRoutes.get("/internal/painel/mensagens", PainelController.mensagens);
painelRoutes.get("/internal/painel/arquivos/:id", PainelController.arquivo);
painelRoutes.get("/internal/painel/estado", PainelController.estado);
painelRoutes.post("/internal/painel/enviar", PainelController.enviar);

export default painelRoutes;
