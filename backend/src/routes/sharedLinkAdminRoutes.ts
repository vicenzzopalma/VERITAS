import express from "express";
import isAuth from "../middleware/isAuth";
import * as SharedLinkAdminController from "../controllers/SharedLinkAdminController";

// Gestão autenticada do link externo de conversa (perfil conferido no serviço:
// só admin_master e admin_operational; os demais recebem 403).
const sharedLinkAdminRoutes = express.Router();

sharedLinkAdminRoutes.post("/shared-links", isAuth, SharedLinkAdminController.store);
sharedLinkAdminRoutes.get("/shared-links", isAuth, SharedLinkAdminController.index);
sharedLinkAdminRoutes.delete("/shared-links/:linkId", isAuth, SharedLinkAdminController.remove);

export default sharedLinkAdminRoutes;
