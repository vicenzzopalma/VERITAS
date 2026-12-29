import { LRUCache } from "lru-cache";
import { Op } from "sequelize";
import type { proto, WAMessage, WAMessageKey } from "whaileys";

import Contact from "../models/Contact";
import { logger } from "../utils/logger";

// Vem do remendo da whaileys (scripts/remendo-whaileys). Sem o remendo o backend não sobe.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const trava = require("whaileys/lib/Utils/trava-veritas");

interface Conta {
  id?: string;
  lid?: string;
}

interface Origem {
  sessionId: number;
  me?: Conta;
  store?: {
    messages: Record<string, { get: (id: string) => WAMessage | undefined }>;
  };
}

// A chave leva a conexão e o lado: uma mensagem recebida com o mesmo id não toma o lugar da
// enviada, e uma conexão não enxerga a mensagem de outra.
const cache = new LRUCache<string, string>({
  max: 5000,
  ttl: 600 * 1000,
  allowStale: false,
  updateAgeOnGet: true
});
const chave = (sessionId: number, enviada: boolean, id: string): string =>
  `${sessionId}|${enviada ? "enviada" : "recebida"}|${id}`;

export const guardarMensagem = (sessionId: number, msg: WAMessage): void => {
  const id = msg.key?.id;
  if (!id) return;
  try {
    cache.set(chave(sessionId, Boolean(msg.key.fromMe), id), JSON.stringify(msg));
  } catch (err) {
    logger.debug({ info: "Error caching message", messageId: id, err });
  }
};

const doCache = (
  sessionId: number,
  enviada: boolean,
  id: string
): WAMessage | undefined => {
  const dados = cache.get(chave(sessionId, enviada, id));
  if (!dados) return undefined;
  try {
    return JSON.parse(dados);
  } catch {
    return undefined;
  }
};

const semAparelho = (jid?: string | null): string =>
  trava.enderecoPessoa(jid) || jid || "";

// O contato pode ter recebido pelo telefone e pedir pelo LID (ou o inverso).
const parConhecido = async (a: string, b: string): Promise<boolean> => {
  const lid = [a, b].find(j => j.endsWith("@lid"));
  const fone = [a, b].find(j => j.endsWith("@s.whatsapp.net"));
  if (!lid || !fone) return false;
  const achados = await Contact.count({
    where: {
      number: fone.split("@")[0],
      lid: { [Op.in]: [lid, lid.split("@")[0]] }
    }
  });
  return achados > 0;
};

const mesmaConversa = async (
  enviada: WAMessageKey,
  pedido: WAMessageKey,
  me?: Conta
): Promise<boolean> => {
  const quem = semAparelho(pedido.remoteJid);
  if (!quem) return false;
  const destino = semAparelho(enviada.remoteJid);
  const { recipientPn, recipientLid } = enviada as any;
  if ([destino, semAparelho(recipientPn), semAparelho(recipientLid)].includes(quem)) {
    return true;
  }
  return (
    trava.foiEnviadaPara(me, pedido.id, quem) || parConhecido(destino, quem)
  );
};

/**
 * getMessage da whaileys. Pedido de reenvio só recebe mensagem que esta conexão enviou, e só
 * na mesma conversa. Exceção: motivo "secret", em que a lib lê o segredo da mensagem original
 * para abrir uma edição (nada é enviado), e a original quase sempre é recebida.
 */
export const buscarMensagem = async (
  { sessionId, me, store }: Origem,
  key: WAMessageKey,
  motivo?: string
): Promise<proto.IMessage | undefined> => {
  const { id } = key;
  if (!id) return undefined;
  const doStore = (): WAMessage | undefined =>
    store?.messages[key.remoteJid || ""]?.get(id) ||
    store?.messages[semAparelho(key.remoteJid)]?.get(id);

  if (motivo === "secret") {
    const original =
      doCache(sessionId, Boolean(key.fromMe), id) ||
      doCache(sessionId, !key.fromMe, id) ||
      doStore();
    return original?.message || undefined;
  }

  const enviada = doCache(sessionId, true, id) || doStore();
  if (!enviada?.message || !enviada.key?.fromMe) return undefined;
  if (!(await mesmaConversa(enviada.key, key, me))) {
    logger.warn({
      info: "[Segurança WhatsApp] pedido de reenvio de outra conversa recusado",
      sessionId,
      id
    });
    return undefined;
  }
  return enviada.message;
};

/** Recebe os avisos do remendo: recusas e tamanho de cada histórico. Sem telefone nem LID. */
export const registroSeguranca =
  (sessionId: number) =>
  ({ evento, ...dados }: { evento: string; [campo: string]: unknown }): void => {
    const linha = { info: `[Segurança WhatsApp] ${evento}`, sessionId, ...dados };
    if (evento === "historico_tamanho") logger.info(linha);
    else logger.warn(linha);
  };
