import { crmRequest } from "../../helpers/crmInternalApi";
import { SectorPermissionItem } from "../WhatsappService/WhatsappAccessPolicy";

interface CrmSyncUserData {
  email: string;
  name: string;
  profile: string;
  connectionSectors?: unknown;
  sectorPermissions?: SectorPermissionItem[];
}

// Cria/atualiza o usuário no CRM pela API interna dele
// (POST /api/integrations/veritas/sync-user). As regras ficam no CRM
// (crm_update/server.js, syncUserFromVeritas), inclusive o perfil
// "Apenas visualização" (viewer), que lá vira somente leitura.
// Falha não impede salvar o usuário: o CRM também sincroniza no primeiro SSO.
export const syncUserToCrm = async (userData: CrmSyncUserData): Promise<void> => {
  try {
    const { status, data } = await crmRequest("POST", "/api/integrations/veritas/sync-user", {
      email: userData.email,
      name: userData.name,
      profile: userData.profile,
      connectionSectors: userData.connectionSectors,
      sectorPermissions: userData.sectorPermissions
    });
    if (status !== 200) {
      console.warn(`[CRM SYNC] CRM respondeu ${status}:`, typeof data === "string" ? data.slice(0, 200) : data);
    }
  } catch (err) {
    console.warn("[CRM SYNC] CRM indisponível para sincronizar usuário:", (err as Error).message);
  }
};
