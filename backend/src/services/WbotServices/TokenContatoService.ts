import LidMapping from "../../models/LidMapping";
import { digitos } from "../../helpers/lidConflitos";
import { ehJidLid, ehJidTelefone } from "../../helpers/lidPares";
import { logger } from "../../utils/logger";
import { historicoConfiavel } from "./LidAprendizadoService";
import { resolveLidToPhoneNumber } from "./LidResolutionService";

// Token de contato (tctoken): o WhatsApp entrega um por pessoa, e o envio sem ele tem mais
// chance de ser recusado (463). A whaileys 6.5.1 grava pela origem da notificação
// (messages-recv.js:384) e procura pelo destino (messages-send.js:541): se um é telefone e o
// outro é LID, não acha. Aqui a busca tenta também a outra forma do mesmo contato, só pelo
// par já guardado em LidMappings. VERITAS_LID_APRENDER=0 desliga.

const TIPO = "contacts-tc-token";

interface TokenContato {
  token: Uint8Array;
  timestamp?: string | number | null;
}

interface Chaves {
  get: (tipo: any, ids: string[]) => any;
  set: (dados: any) => any;
}

const ligado = (): boolean => process.env.VERITAS_LID_APRENDER !== "0";

// Janela do WhatsApp Web (Baileys 7, tc-token-utils.js): 4 blocos de 7 dias.
const BLOCO_S = 7 * 24 * 60 * 60;
export const tokenVencido = (
  timestamp?: string | number | null,
  agora = Date.now()
): boolean => {
  const t = Number(timestamp);
  if (!t) return true;
  return t < (Math.floor(agora / 1000 / BLOCO_S) - 3) * BLOCO_S;
};

const outraForma = async (jid: string): Promise<string> => {
  if (ehJidLid(jid)) {
    const telefone = await resolveLidToPhoneNumber(jid);
    return telefone ? `${digitos(telefone)}@s.whatsapp.net` : "";
  }
  if (!ehJidTelefone(jid)) return "";
  const pares = await LidMapping.findAll({
    where: { phoneNumber: digitos(jid) },
    attributes: ["lid"],
    limit: 2
  });
  // Telefone com dois LIDs é conflito: não escolhe um.
  return pares.length === 1 ? `${digitos(pares[0].lid)}@lid` : "";
};

export const comTokenNasDuasFormas = <T extends Chaves>(chaves: T): T => ({
  ...chaves,
  get: async (tipo: any, ids: string[]) => {
    const dados = (await chaves.get(tipo, ids)) || {};
    if (tipo !== TIPO || !ligado()) return dados;
    for (const id of ids.filter(i => !dados[i])) {
      // Sem token a mensagem segue como antes: falha aqui nunca pode impedir o envio.
      try {
        const outro = await outraForma(id);
        const achado: TokenContato | undefined =
          outro && (await chaves.get(tipo, [outro]))?.[outro];
        if (achado?.token?.length && !tokenVencido(achado.timestamp)) {
          dados[id] = achado;
        }
      } catch (err) {
        logger.debug({
          info: "[LID] token do contato não procurado",
          err: (err as Error)?.message
        });
      }
    }
    return dados;
  }
});

// As conversas do histórico trazem o token, e a whaileys 6.5.1 não o guarda. Só com
// VERITAS_LID_HISTORICO=1 (ver historicoConfiavel).
export const guardarTokensDoHistorico = async (
  chaves: Chaves,
  conversas: any[]
): Promise<number> => {
  if (!historicoConfiavel()) return 0;
  const candidatos = new Map<string, TokenContato>();
  (conversas || []).forEach(c => {
    const timestamp = Number(c?.tcTokenTimestamp || 0);
    if (!c?.tcToken?.length || tokenVencido(timestamp)) return;
    if (!ehJidLid(c.id) && !ehJidTelefone(c.id)) return;
    candidatos.set(c.id, {
      token: Buffer.from(c.tcToken),
      timestamp: String(timestamp)
    });
  });
  if (!candidatos.size) return 0;

  const atuais = (await chaves.get(TIPO, [...candidatos.keys()])) || {};
  const novos: Record<string, TokenContato> = {};
  candidatos.forEach((token, id) => {
    // O que veio por notificação pode ser mais novo que o do histórico.
    if (Number(atuais[id]?.timestamp || 0) < Number(token.timestamp)) {
      novos[id] = token;
    }
  });
  const total = Object.keys(novos).length;
  if (total) await chaves.set({ [TIPO]: novos });
  return total;
};
