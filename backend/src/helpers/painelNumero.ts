import { getWbot } from "../providers/WhatsApp/Implementations/whaileys";
import { digitos } from "./lidConflitos";
import { sessaoAberta } from "./painelSessao";

// Número que está de fato conectado agora, lido do socket (user.id é
// "<número>:<aparelho>@s.whatsapp.net"), nunca do cadastro. null = sem conexão aberta.
export const numeroConectado = (whatsappId: number): string | null => {
  if (!sessaoAberta(whatsappId)) return null;
  try {
    return digitos(getWbot(whatsappId).user?.id) || null;
  } catch {
    return null;
  }
};
