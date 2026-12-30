import { proto } from "whaileys";
import Contact from "../../models/Contact";
import { digitos, lidDoCampo } from "../../helpers/lidConflitos";
import {
  ladosDaChave,
  paresDaAcao,
  paresDoHistorico,
  paresDoNo,
  ParLid
} from "../../helpers/lidPares";
import { logger } from "../../utils/logger";
import { filtroContatosPorLid } from "../RetornoIaServices/ConsultarLidsService";
import {
  contatoSoLid,
  resolveAndAutoMerge,
  resolveLidToPhoneNumber,
  saveLidMapping
} from "./LidResolutionService";

// Aprende o par LID e telefone sempre que o WhatsApp o entrega, como o WhatsApp Web faz.
// Escuta o que já chega; a única pergunta feita ao servidor é perguntarTelefone (abaixo).
// VERITAS_LID_APRENDER=0 desliga tudo daqui.

const ESPERA_COMPLETAR_MS = 30 * 1000;
const LOTE = 100;
const TAGS = ["message", "receipt", "notification", "call", "iq"];

const ligado = (): boolean => process.env.VERITAS_LID_APRENDER !== "0";

// A whaileys 6.5.1 aceita aviso de histórico de qualquer remetente (GHSA-qvv5-jq5g-4cgg) e não
// diz de quem veio. Um histórico falso plantaria o par LID e telefone de outra pessoa, e a
// resposta ao cliente sairia para o telefone errado. Por isso pares e tokens do histórico só
// valem com VERITAS_LID_HISTORICO=1, para ligar depois que a biblioteca recusar aviso de fora.
export const historicoConfiavel = (): boolean =>
  ligado() && process.env.VERITAS_LID_HISTORICO === "1";

const pausa = (): Promise<void> => new Promise(r => setImmediate(r));

// Contagem por origem para o log. Sem LID nem telefone.
const contagem: Record<string, number> = {};
const contar = (nome: string, n = 1): void => {
  contagem[nome] = (contagem[nome] || 0) + n;
};

// LID -> telefone que ainda precisa ser levado para o contato que só tinha LID.
const aCompletar = new Map<string, string>();
let timer: NodeJS.Timeout | null = null;
let ultimoLog = 0;

export const completarPendentes = async (): Promise<number> => {
  const itens = [...aCompletar.entries()];
  aCompletar.clear();
  let completados = 0;
  for (let i = 0; i < itens.length; i += LOTE) {
    const lote = new Map(itens.slice(i, i + LOTE));
    const contatos = await Contact.findAll({
      where: filtroContatosPorLid([...lote.keys()]),
      attributes: ["id", "number", "lid"]
    });
    for (const contato of contatos) {
      const lid = [lidDoCampo(contato.lid), digitos(contato.number)].find(l =>
        lote.has(l)
      );
      if (lid && contatoSoLid(contato, lid)) {
        try {
          const feito = await resolveAndAutoMerge(
            `${lid}@lid`,
            lote.get(lid) as string
          );
          if (feito) completados += 1;
        } catch (err) {
          logger.warn({
            info: "[LID] contato não completado",
            contactId: contato.id,
            err: (err as Error)?.message
          });
        }
      }
    }
    await pausa();
  }
  contar("contatosCompletados", completados);
  if (Date.now() - ultimoLog > 10 * 60 * 1000) {
    ultimoLog = Date.now();
    logger.info({ info: "[LID] pares aprendidos (acumulado)", ...contagem });
  }
  return completados;
};

const agendar = (lid: string, telefone: string): void => {
  aCompletar.set(digitos(lid), telefone);
  if (timer) return;
  // Espera a mensagem que trouxe o par terminar de ser gravada: ela mesma já completa o
  // contato no caminho normal, e aqui sobra só o que nenhum outro caminho resolveu.
  timer = setTimeout(() => {
    timer = null;
    completarPendentes().catch(err =>
      logger.warn({ info: "[LID] completar falhou", err: err?.message })
    );
  }, ESPERA_COMPLETAR_MS);
  timer.unref();
};

export const aprenderPares = async (
  pares: ParLid[],
  whatsappId: number,
  origem: string
): Promise<void> => {
  let desdeAPausa = 0;
  for (const { lid, telefone } of pares) {
    const resultado = await saveLidMapping(lid, telefone, whatsappId);
    if (resultado === "novo") contar(origem);
    if (resultado === "conflito") contar("conflitos");
    if (resultado === "novo" || resultado === "confirmado") {
      agendar(lid, telefone);
      desdeAPausa += 1;
      if (desdeAPausa % 50 === 0) await pausa();
    }
  }
};

// Histórico e contatos do celular chegam em listas grandes: um lote de cada vez.
let fila: Promise<void> = Promise.resolve();
const enfileirar = (pares: ParLid[], origem: string): void => {
  if (!pares.length) return;
  fila = fila
    .then(() => aprenderPares(pares, 0, origem))
    .catch(err => {
      logger.warn({ info: "[LID] lote não gravado", origem, err: err?.message });
    });
};

// O import do histórico espera isto para já criar os contatos com telefone.
export const paresPendentes = (): Promise<void> => fila;

// A whaileys 6.5.1 decodifica e descarta phoneNumberToLidMappings, pnJid/lidJid das
// conversas, contactAction.lidJid e pnForLidChatAction, sem evento. O único ponto por onde
// passam é o decode do proto. A leitura extra nunca altera nem interrompe o decode.
const observarDecode = (
  tipo: any,
  extrair: (mensagem: any) => ParLid[],
  origem: string,
  aceita: () => boolean
): void => {
  if (!tipo || typeof tipo.decode !== "function" || tipo.decode.observado) return;
  const original = tipo.decode;
  const observado: any = function decode(this: any, ...args: any[]) {
    const mensagem = original.apply(this, args);
    try {
      if (aceita()) enfileirar(extrair(mensagem), origem);
    } catch (err) {
      logger.debug({ info: "[LID] par não lido", origem, err });
    }
    return mensagem;
  };
  observado.observado = true;
  // eslint-disable-next-line no-param-reassign
  tipo.decode = observado;
};

export const observarHistoricoEContatos = (): void => {
  observarDecode(
    (proto as any)?.HistorySync,
    paresDoHistorico,
    "historico",
    historicoConfiavel
  );
  // Contatos do celular vêm cifrados pela própria conta: outra pessoa não consegue forjar.
  observarDecode(
    (proto as any)?.SyncActionData,
    paresDaAcao,
    "contatosDoCelular",
    ligado
  );
};

export const ligarAprendizado = (wbot: any, sessionId: number): void => {
  if (!ligado()) return;
  observarHistoricoEContatos();
  TAGS.forEach(tag => {
    wbot.ws.on(`CB:${tag}`, (no: any) => {
      // Dentro da leitura do socket: uma exceção aqui derrubaria o tratamento do nó.
      try {
        const pares = paresDoNo(no);
        if (!pares.length) return;
        aprenderPares(pares, sessionId, tag).catch(err =>
          logger.debug({ info: "[LID] par não gravado", tag, err })
        );
      } catch (err) {
        logger.debug({ info: "[LID] nó não lido", tag, err });
      }
    });
  });
};

// Pergunta o telefone de UM LID que acabou de escrever para nós. O servidor só responde
// (atributo pn_jid) quando a pessoa compartilhou o número; sem pn_jid, continua só LID.
// Não é rotina nem varredura: só mensagem recebida ao vivo, uma vez por LID a cada 7 dias,
// no máximo uma a cada 30 s e 20 por dia em cada conexão. VERITAS_LID_PERGUNTAR=0 desliga.
const NAO_REPETIR_MS = 7 * 24 * 60 * 60 * 1000;
const INTERVALO_MS = 30 * 1000;
const MAXIMO_POR_DIA = 20;
const perguntados = new Map<string, number>();
const usoPorConexao = new Map<
  number,
  { dia: string; total: number; ultima: number }
>();

export const perguntarTelefone = async (
  chave: any,
  wbot: any,
  sessionId: number,
  agora = Date.now()
): Promise<boolean> => {
  if (!ligado() || process.env.VERITAS_LID_PERGUNTAR === "0") return false;
  if (!chave || chave.fromMe || !/@lid$/.test(chave.remoteJid || "")) return false;
  const { lid, telefone } = ladosDaChave(chave);
  if (!lid || telefone) return false;
  if (agora - (perguntados.get(lid) ?? -Infinity) < NAO_REPETIR_MS) return false;

  // Marca antes de qualquer espera: mensagens juntas não viram várias perguntas.
  if (perguntados.size > 50000) perguntados.clear();
  perguntados.set(lid, agora);
  if (await resolveLidToPhoneNumber(lid, wbot)) return false;

  const dia = new Date(agora).toISOString().slice(0, 10);
  const uso = usoPorConexao.get(sessionId);
  const total = uso?.dia === dia ? uso.total : 0;
  if (total >= MAXIMO_POR_DIA || (uso && agora - uso.ultima < INTERVALO_MS)) {
    // Não chegou a perguntar: a próxima mensagem dessa pessoa tenta de novo.
    perguntados.delete(lid);
    return false;
  }
  usoPorConexao.set(sessionId, { dia, total: total + 1, ultima: agora });

  contar("perguntas");
  const resposta = await wbot.query({
    tag: "iq",
    attrs: { to: "s.whatsapp.net", type: "get", xmlns: "usync" },
    content: [
      {
        tag: "usync",
        attrs: {
          sid: wbot.generateMessageTag(),
          mode: "query",
          last: "true",
          index: "0",
          context: "interactive"
        },
        content: [
          { tag: "query", attrs: {}, content: [{ tag: "lid", attrs: {} }] },
          { tag: "list", attrs: {}, content: [{ tag: "user", attrs: { jid: lid } }] }
        ]
      }
    ]
  });
  // O par é gravado pelo ouvinte de "iq"; aqui só a contagem.
  if (paresDoNo(resposta).some(p => p.lid === lid)) contar("perguntasReveladas");
  return true;
};

// eslint-disable-next-line no-underscore-dangle
export const _resetAprendizadoParaTestes = (): void => {
  aCompletar.clear();
  perguntados.clear();
  usoPorConexao.clear();
  if (timer) clearTimeout(timer);
  timer = null;
};
