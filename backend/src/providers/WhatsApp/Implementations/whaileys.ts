import { readFileSync } from "fs";

import pino from "pino";
import makeWASocket, {
  UserFacingSocketConfig,
  DisconnectReason,
  WASocket,
  AuthenticationCreds,
  initAuthCreds,
  isJidUser,
  isLidUser,
  isJidGroup,
  isJidBroadcast,
  makeCacheableSignalKeyStore,
  BufferJSON,
  WAMessage,
  WAMessageKey,
  downloadMediaMessage,
  getContentType,
  jidNormalizedUser,
  jidDecode,
  makeInMemoryStore,
  SignalDataSet,
  AnyMessageContent,
  proto,
  Browsers,
  fetchLatestWaWebVersion,
  WAVersion,
  MessageRetryMap
} from "whaileys";
import { LRUCache } from "lru-cache";
import { Boom } from "@hapi/boom";
import { HttpsProxyAgent } from "https-proxy-agent";
import NodeCache from "node-cache";

import Whatsapp from "../../../models/Whatsapp";
import Contact from "../../../models/Contact";
import Message from "../../../models/Message";
import Ticket from "../../../models/Ticket";
import { Op } from "sequelize";
import CreateOrUpdateContactService from "../../../services/ContactServices/CreateOrUpdateContactService";
import { getIO } from "../../../libs/socket";
import {
  clearPairingCode,
  clearPairingInProgress,
  credsParaPersistir,
  ensurePairingCode,
  isPairingInProgress,
  isPairingProgressUpdate,
  isWatching,
  markPairingInProgress,
  nameEnd4,
  pairingCodeEnabled,
  PairingPayload
} from "../../../helpers/pairingCode"; // item 81: código embaixo do QR
import { logger } from "../../../utils/logger";
import AppError from "../../../errors/AppError";
import StoreWppSessionKeys, { StoreWppSessionKeysBatch, StoreKeyRequest } from "../../../services/WppKeyServices/StoreWppSessionKeys";
import GetWppSessionKeys from "../../../services/WppKeyServices/GetWppSessionKeys";
import ClearWppSessionKeys from "../../../services/WppKeyServices/ClearWppSessionKeys";
import WppKey from "../../../models/WppKey";
import { getRedisClient } from "../../../libs/redisStore";
import {
  SendMessageOptions,
  ProviderMessage,
  ProviderMediaInput,
  SendMediaOptions,
  ProviderContact,
  MessageType,
  MessageAck
} from "../types";
import { WhatsappProvider } from "../whatsappProvider";
import { sleep } from "../../../utils/sleep";
import { conferirEnvioLid } from "../../../helpers/contactJid";
import {
  attachOfflineQueueDrainer,
  createLimiter,
  installEventBufferTaskTimeout
} from "../../../helpers/offlineQueueDrainer";
import { shouldTap, tapMarcela, marcelaConexoes, marcelaInstanciaArquivo } from "../../../helpers/marcelaTap"; // Item #21
import {
  arquivoAtivo as retornoIaArquivoAtivo,
  decodificarChavesAppState,
  iniciarCicloArquivo,
  loggerArquivoDaConexao,
  registrarChatsUpdate
} from "../../../helpers/retornoIaArquivo"; // Fase 0a do negociador
import { registrarConexao } from "../../../helpers/retornoIaSessao"; // Fase 0a (FMEA)
import { registrarSessaoPainel } from "../../../helpers/painelSessao"; // painel do Esfera
import {
  handleMessage,
  handleMessageAck,
  handleMessageSendError,
  saveMediaFile,
  ContactPayload,
  MessagePayload,
  MediaPayload,
  WhatsappContextPayload
} from "../../../handlers/handleWhatsappEvents";
import { importHistorySet } from "../../../services/WbotServices/HistoryRecoveryService";
import {
  saveLidMapping,
  resolveLidToPhoneNumber,
  resolvePendingLidTickets
} from "../../../services/WbotServices/LidResolutionService";
import {
  isEphemeralWrapped,
  unwrapMessageContent,
  unwrapWAMessage
} from "../../../helpers/unwrapMessageContent";
import {
  contextoDaResposta,
  dadosInterativos,
  lerResposta,
  textoDaEnviada
} from "../../../helpers/mensagemInterativa";

type WALogger = NonNullable<Parameters<typeof makeInMemoryStore>[0]["logger"]>;

const whaileyLogger = pino({
  level: process.env.WHAILEYS_LOG_LEVEL || "silent"
}) as unknown as WALogger;

// Item #21: o resync das arquivadas lê o motivo de falha que o whaileys só manda ao logger.
export const loggerWhaileys = (): any => whaileyLogger;

type Store = ReturnType<typeof makeInMemoryStore>;

interface Session extends WASocket {
  id: number;
  store?: Store;
}

const sessions = new Map<number, Session>();

// Uma tarefa pendurada no buffer do whaileys congelava todos os eventos da
// conexão. Ver helpers/offlineQueueDrainer.ts.
installEventBufferTaskTimeout(
  // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require
  require("whaileys/lib/Utils/event-buffer"),
  Number(process.env.WHAILEYS_BUFFER_TASK_TIMEOUT_MS) || 30000,
  logger
);

// Concorrência global do processamento de messages.upsert (todas as conexões).
const upsertLimiter = createLimiter(
  Number(process.env.MESSAGE_UPSERT_CONCURRENCY) || 8
);
// Drenagem da fila offline: poucas conexões por vez e só pede o próximo lote
// quando o processamento alcançou (sem isso, dezenas de conexões drenando
// juntas estouravam 1G de memória).
const offlineDrainSlots = createLimiter(
  Number(process.env.OFFLINE_DRAIN_CONCURRENCY) || 2
);
const OFFLINE_DRAIN_MAX_PENDING =
  Number(process.env.OFFLINE_DRAIN_MAX_PENDING) || 50;
const stores = new Map<number, Store>();
const initializingSessions = new Set<number>();
const reconnectTimers = new Map<number, NodeJS.Timeout>();
let isSystemReady = false;

export const setSystemReady = (ready: boolean): void => {
  isSystemReady = ready;
};

export const getSystemReady = (): boolean => {
  return isSystemReady;
};

export const getSessionStatus = (whatsappId: number): string | undefined => {
  const session = sessions.get(whatsappId);
  if (!session) return undefined;
  if (session.user) return "CONNECTED";
  return undefined;
};

export const getSession = (whatsappId: number | string): Session | undefined => {
  return sessions.get(Number(whatsappId));
};

export const getAllSessions = (): Map<number, Session> => {
  return sessions;
};

const msgRetryCounterLRU = new LRUCache<string, number>({
  max: 5000,
  ttl: 600 * 1000,
  allowStale: false,
  updateAgeOnGet: true
});

const msgRetryCounterMap = new Proxy<MessageRetryMap>({} as MessageRetryMap, {
  get(target, prop) {
    if (typeof prop === "string") {
      return msgRetryCounterLRU.get(prop);
    }
    return Reflect.get(target, prop);
  },
  set(target, prop, value) {
    if (typeof prop === "string" && typeof value === "number") {
      msgRetryCounterLRU.set(prop, value);
      return true;
    }
    return Reflect.set(target, prop, value);
  },
  deleteProperty(target, prop) {
    if (typeof prop === "string") {
      msgRetryCounterLRU.delete(prop);
      return true;
    }
    return Reflect.deleteProperty(target, prop);
  },
  has(target, prop) {
    if (typeof prop === "string") {
      return msgRetryCounterLRU.has(prop);
    }
    return Reflect.has(target, prop);
  },
  ownKeys() {
    return Array.from(msgRetryCounterLRU.keys());
  },
  getOwnPropertyDescriptor(target, prop) {
    if (typeof prop === "string" && msgRetryCounterLRU.has(prop)) {
      return {
        configurable: true,
        enumerable: true,
        value: msgRetryCounterLRU.get(prop)
      };
    }
    return undefined;
  }
});

const msgCacheLRU = new LRUCache<string, string>({
  max: 5000,
  ttl: 600 * 1000,
  allowStale: false,
  updateAgeOnGet: true
});

const sentMessagesCache = new NodeCache({
  stdTTL: 60,
  useClones: false
});

const normalizeJid = (jid: string): string => {
  if (!jid) return jid;
  if (!jid.includes("@")) return `${jid}@s.whatsapp.net`;
  return jid.replace(/@c\.us$/i, "@s.whatsapp.net");
};

const msgCache = {
  get: (key: WAMessageKey): proto.IMessage | undefined => {
    const { id } = key;
    if (!id) return undefined;
    const data = msgCacheLRU.get(id);
    if (data) {
      try {
        const msg = JSON.parse(data);
        return msg?.message;
      } catch {
        return undefined;
      }
    }
    return undefined;
  },
  save: (msg: WAMessage) => {
    const { id } = msg.key;
    if (!id) return;
    try {
      msgCacheLRU.set(id, JSON.stringify(msg));
    } catch (e) {
      logger.debug({ info: "Error caching message", messageId: id, err: e });
    }
  }
};

const clearSessionKeys = async (sessionId: number): Promise<void> => {
  await ClearWppSessionKeys(sessionId);
};

const assertUnique = (sessionId: number) => {
  const wbot = sessions.get(sessionId);

  if (wbot) {
    wbot.ev.removeAllListeners("connection.update");
    wbot.ev.removeAllListeners("creds.update");
    try {
      wbot.ws?.removeAllListeners?.();
      wbot.ws?.close?.();
    } catch {}
    sessions.delete(sessionId);
    stores.delete(sessionId);

    try {
      wbot.end(undefined);
    } catch {}
  }
};

const saveSessionCredsImmediate = async (
  sessionId: number,
  creds: AuthenticationCreds
) => {
  try {
    // item 81: sem pairingCode e sem o creds.me provisório do pedido de código.
    const persist = credsParaPersistir(creds);
    const updateData: Partial<Whatsapp> = {
      session: JSON.stringify(persist, BufferJSON.replacer)
    };

    if (persist?.me?.id) {
      updateData.qrcode = "";
      const rawNumber = persist.me.id.split(":")[0].replace(/\D/g, "");
      if (rawNumber) {
        updateData.number = rawNumber;
      }
    }

    await Whatsapp.update(updateData, { where: { id: sessionId } });

    logger.debug({
      info: "Creds immediately saved to database",
      sessionId,
      hasMe: Boolean(creds?.me?.id)
    });
  } catch (err) {
    logger.error({
      info: "Error immediately saving creds to database",
      sessionId,
      err
    });
  }
};

const saveSessionCreds = async (
  whatsapp: Whatsapp,
  creds: AuthenticationCreds
) => {
  try {
    // item 81: sem pairingCode e sem o creds.me provisório do pedido de código.
    const persist = credsParaPersistir(creds);
    const updateData: Partial<Whatsapp> = {
      session: JSON.stringify(persist, BufferJSON.replacer)
    };

    // Apenas se a sessão tiver sido autenticada pelo WhatsApp (creds.me.id existe)
    if (persist?.me?.id) {
      updateData.qrcode = "";
      const rawNumber = persist.me.id.split(":")[0].replace(/\D/g, "");
      if (rawNumber) {
        updateData.number = rawNumber;
      }
    }

    await Whatsapp.update(updateData, { where: { id: whatsapp.id } });

    logger.debug({
      info: "Creds saved to database",
      whatsappId: whatsapp.id
    });
  } catch (err) {
    logger.error({
      info: "Error saving creds to database",
      whatsappId: whatsapp.id,
      err
    });
  }
};

const credsDebounceTimers = new Map<number, NodeJS.Timeout>();
const pendingCredsSaves = new Map<
  number,
  { whatsapp: Whatsapp; creds: AuthenticationCreds }
>();

const flushPendingCredsSave = async (sessionId: number): Promise<void> => {
  const existingTimer = credsDebounceTimers.get(sessionId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    credsDebounceTimers.delete(sessionId);
  }

  const pending = pendingCredsSaves.get(sessionId);
  if (pending) {
    pendingCredsSaves.delete(sessionId);
    await saveSessionCreds(pending.whatsapp, pending.creds);
  }
};

const debouncedSaveCreds = (
  whatsapp: Whatsapp,
  creds: AuthenticationCreds,
  delayMs = 1000
) => {
  const sessionId = whatsapp.id;

  const existingTimer = credsDebounceTimers.get(sessionId);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  pendingCredsSaves.set(sessionId, { whatsapp, creds });

  const timer = setTimeout(() => {
    credsDebounceTimers.delete(sessionId);
    pendingCredsSaves.delete(sessionId);
    saveSessionCreds(whatsapp, creds);
  }, delayMs);

  credsDebounceTimers.set(sessionId, timer);
};

const useSessionAuthState = async (whatsapp: Whatsapp) => {
  const sessionId = whatsapp.id;

  const sessionRaw = whatsapp.session;

  let creds: AuthenticationCreds;
  try {
    creds = sessionRaw
      ? JSON.parse(sessionRaw, BufferJSON.reviver)
      : initAuthCreds();
  } catch {
    creds = initAuthCreds();
  }

  // Se o registro não possui creds.me.id e nem creds.account,
  // e não está CONECTADO, reinicia as credenciais limpas para gerar um QR code novo e válido
  if (!creds?.me?.id && !creds?.account && whatsapp.status !== "CONNECTED") {
    creds = initAuthCreds();
  }

  return {
    state: {
      creds: creds as AuthenticationCreds,
      keys: {
        get: async (type: string, ids: string[]) => {
          const deviceId = jidDecode(creds?.me?.id)?.device || 1;

          const data = await GetWppSessionKeys({
            connectionId: sessionId,
            deviceId,
            type,
            ids
          });

          // Item #21: keyData das chaves de app-state vem do banco como base64; o whaileys precisa de bytes.
          if (type === "app-state-sync-key" && marcelaInstanciaArquivo(sessionId)) {
            Object.keys(data || {}).forEach(id => {
              const v: any = (data as any)[id];
              if (v && typeof v.keyData === "string") {
                (data as any)[id] = { ...v, keyData: Buffer.from(v.keyData, "base64") };
              }
            });
          } else if (type === "app-state-sync-key" && retornoIaArquivoAtivo(sessionId)) {
            // Fase 0a do negociador: mesma decodificação para as conexões de RETORNO_IA_ARQUIVO_CONEXOES.
            decodificarChavesAppState(data);
          }
          return data;
        },
        set: async (data: SignalDataSet) => {
          const deviceId = jidDecode(creds?.me?.id)?.device || 1;

          try {
            const items: StoreKeyRequest[] = [];

            Object.entries(data).forEach(([category, categoryData]) => {
              if (!categoryData) return;
              Object.entries(categoryData).forEach(([id, value]) => {
                items.push({
                  connectionId: sessionId,
                  deviceId,
                  type: category,
                  id,
                  value
                });
              });
            });

            if (items.length > 0) {
              await StoreWppSessionKeysBatch(items);
            }
          } catch (err) {
            logger.error({
              info: "Error setting keys",
              sessionId,
              err
            });
          }
        }

      }
    }
  };
};

const mapMessageType = (rawMsg: WAMessage): MessageType => {
  const msg = unwrapWAMessage(rawMsg);
  const messageType = getContentType(msg.message || undefined);

  if (messageType === "audioMessage" && msg.message?.audioMessage?.ptt) {
    return "ptt";
  }

  const typeMap: Record<string, MessageType> = {
    conversation: "chat",
    extendedTextMessage: "chat",
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document",
    stickerMessage: "sticker",
    locationMessage: "location",
    contactMessage: "vcard",
    contactsArrayMessage: "vcard"
  };

  return typeMap[messageType || ""] || "chat";
};

const getMessageBody = (rawMsg: WAMessage): string => {
  try {
    const msg = unwrapWAMessage(rawMsg);
    const messageType = getContentType(msg.message || undefined);

    if (messageType === "conversation") {
      return msg.message?.conversation || "";
    }

    if (messageType === "extendedTextMessage") {
      return msg.message?.extendedTextMessage?.text || "";
    }

    if (messageType === "imageMessage") {
      return msg.message?.imageMessage?.caption || "";
    }

    if (messageType === "videoMessage") {
      return msg.message?.videoMessage?.caption || "";
    }

    if (messageType === "documentMessage") {
      return msg.message?.documentMessage?.caption || "";
    }

    if (messageType === "contactMessage") {
      return msg.message?.contactMessage?.vcard || "";
    }

    if (messageType === "contactsArrayMessage") {
      const contacts = msg.message?.contactsArrayMessage?.contacts || [];
      return contacts.map(c => c.vcard).join("\n");
    }

    if (messageType === "locationMessage") {
      const location = msg.message?.locationMessage;
      if (!location) return "";

      const gmapsUrl = `https://maps.google.com/maps?q=${location.degreesLatitude}%2C${location.degreesLongitude}&z=17&hl=pt-BR`;
      const description =
        location.name ||
        `${location.degreesLatitude}, ${location.degreesLongitude}`;

      return `${gmapsUrl}|${description}`;
    }

    // Opção tocada vira o título escolhido; botões/lista enviados viram texto.
    return lerResposta(msg.message)?.titulo || textoDaEnviada(msg.message);
  } catch (err) {
    logger.error({ info: "Error getting message body", err });
    return "";
  }
};

const getQuotedMessageId = (rawMsg: WAMessage): string | undefined => {
  const msg = unwrapWAMessage(rawMsg);
  const quotedMessageId =
    msg.message?.extendedTextMessage?.contextInfo?.stanzaId ||
    msg.message?.imageMessage?.contextInfo?.stanzaId ||
    msg.message?.videoMessage?.contextInfo?.stanzaId ||
    msg.message?.documentMessage?.contextInfo?.stanzaId ||
    contextoDaResposta(msg.message)?.stanzaId ||
    undefined;

  return quotedMessageId;
};

const hasMedia = (rawMsg: WAMessage): boolean => {
  const msg = unwrapWAMessage(rawMsg);
  const messageType = getContentType(msg.message || undefined);
  return [
    "imageMessage",
    "videoMessage",
    "audioMessage",
    "documentMessage",
    "stickerMessage"
  ].includes(messageType || "");
};

const mapMessageAck = (status: number | null | undefined): MessageAck => {
  if (status === null || status === undefined) return 0;
  if (status >= 4) return 4;
  if (status >= 3) return 3;
  if (status >= 2) return 2;
  if (status >= 1) return 1;
  return 0;
};

const parseMessageTimestamp = (ts: any): number => {
  if (!ts) return Date.now();
  if (typeof ts === "object") {
    if (typeof ts.toNumber === "function") return ts.toNumber() * 1000;
    if (ts.low !== undefined) return ts.low * 1000;
  }
  const n = Number(ts);
  if (isNaN(n)) return Date.now();
  return n < 10000000000 ? n * 1000 : n;
};

const tiposResposta = [
  "interactiveResponseMessage",
  "buttonsResponseMessage",
  "listResponseMessage",
  "templateButtonReplyMessage"
];
const tiposBotoesLista = [
  "interactiveMessage",
  "buttonsMessage",
  "listMessage"
];

const shouldHandleMessage = (rawMsg: WAMessage): boolean => {
  // Mensagens temporárias chegam dentro de ephemeralMessage (e similares):
  // sem desembrulhar, o tipo vira "ephemeralMessage" e a mensagem era descartada.
  const msg = unwrapWAMessage(rawMsg);
  const remoteJid = msg.key?.remoteJid || "";
  const participant = msg.key?.participant || "";

  // REGRA CRÍTICA: MENSAGENS DE GRUPOS E BROADCASTS NÃO DEVEM SER ARMAZENADAS NO CRM
  if (
    !remoteJid ||
    remoteJid.endsWith("@g.us") ||
    remoteJid.includes("@g.us") ||
    remoteJid === "status@broadcast" ||
    remoteJid.includes("@broadcast") ||
    participant.endsWith("@g.us") ||
    participant.includes("@g.us")
  ) {
    return false;
  }

  const messageType = getContentType(msg.message || undefined);
  const validTypes = [
    "conversation",
    "extendedTextMessage",
    "imageMessage",
    "videoMessage",
    "audioMessage",
    "documentMessage",
    "stickerMessage",
    "locationMessage",
    "contactMessage",
    "contactsArrayMessage",
    ...tiposResposta
  ];
  // Botões/lista só os enviados por nós (os de empresas seguem ignorados).
  if (msg.key.fromMe) validTypes.push(...tiposBotoesLista);

  if (!validTypes.includes(messageType || "")) return false;

  const body = getMessageBody(msg);
  if (
    !body &&
    [...tiposResposta, ...tiposBotoesLista].includes(messageType || "")
  ) {
    return false;
  }
  if (/\u200e/.test(body[0])) return false;

  if (!msg.key.fromMe) return true;

  const allowedFromMeTypes = [
    "locationMessage",
    "conversation",
    "extendedTextMessage",
    "contactMessage",
    ...tiposResposta,
    ...tiposBotoesLista
  ];

  return hasMedia(msg) || allowedFromMeTypes.includes(messageType || "");
};

const convertToMessagePayload = (msg: WAMessage): MessagePayload => {
  const fromJid = msg.key.remoteJid || "";
  const toJid = msg.key.fromMe ? fromJid : msg.key.participant || fromJid;
  const fromMe = msg.key.fromMe || false;

  return {
    id: msg.key.id || "",
    body: getMessageBody(msg),
    fromMe,
    hasMedia: hasMedia(msg),
    type: mapMessageType(msg),
    timestamp: parseMessageTimestamp(msg.messageTimestamp),
    from: fromJid,
    to: toJid,
    hasQuotedMsg: Boolean(getQuotedMessageId(msg)),
    quotedMsgId: getQuotedMessageId(msg),
    ack: fromMe ? 1 : 0,
    interativo: dadosInterativos(msg.message)
  };
};

type ExtendedKey = WAMessageKey &
  Partial<{
    senderPn: string;
    sender_pn: string;
    participantPn: string;
    participant_pn: string;
    peerRecipientPn: string;
    peer_recipient_pn: string;
    senderLid: string;
    sender_lid: string;
    participantLid: string;
    participant_lid: string;
    recipientLid: string;
    recipient_lid: string;
  }>;

type ExtendedContext = proto.IContextInfo &
  Partial<{
    senderLid: string;
    sender_lid: string;
    participantLid: string;
    participant_lid: string;
    recipientLid: string;
    recipient_lid: string;
    senderPn: string;
    sender_pn: string;
    participantPn: string;
    participant_pn: string;
    peerRecipientPn: string;
    peer_recipient_pn: string;
  }>;

const convertToContactPayload = async (
  jid: string,
  msg: WAMessage,
  wbot: Session
): Promise<ContactPayload> => {
  const keyExt = (msg.key || {}) as ExtendedKey;
  const content = unwrapMessageContent(msg.message) || {};
  const ctx = (content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo ||
    content?.documentMessage?.contextInfo ||
    content?.audioMessage?.contextInfo ||
    content?.stickerMessage?.contextInfo ||
    contextoDaResposta(content) ||
    undefined) as ExtendedContext | undefined;

  let resolvedJid = jid || "";

  const lidCandidates: (string | undefined)[] = [
    keyExt.senderLid,
    keyExt.participantLid,
    keyExt.recipientLid,
    ctx?.senderLid,
    ctx?.participantLid,
    ctx?.recipientLid,
    keyExt.sender_lid,
    keyExt.participant_lid,
    keyExt.recipient_lid,
    ctx?.sender_lid,
    ctx?.participant_lid,
    ctx?.recipient_lid,
    (keyExt.senderPn || keyExt.sender_pn)?.includes("@lid")
      ? keyExt.senderPn || keyExt.sender_pn
      : undefined,
    (keyExt.participantPn || keyExt.participant_pn)?.includes("@lid")
      ? keyExt.participantPn || keyExt.participant_pn
      : undefined,
    (keyExt.peerRecipientPn || keyExt.peer_recipient_pn)?.includes("@lid")
      ? keyExt.peerRecipientPn || keyExt.peer_recipient_pn
      : undefined
  ];

  const lid = lidCandidates.find(
    cand => typeof cand === "string" && cand.includes("@lid")
  );

  const kAny = keyExt as any;
  const cAny = ctx as any;

  const pnCandidates: (string | undefined)[] = [
    kAny?.senderPn || kAny?.sender_pn,
    kAny?.participantPn || kAny?.participant_pn,
    kAny?.recipientPn || kAny?.recipient_pn || kAny?.peerRecipientPn || kAny?.peer_recipient_pn,
    cAny?.senderPn || cAny?.sender_pn,
    cAny?.participantPn || cAny?.participant_pn,
    cAny?.recipientPn || cAny?.recipient_pn || cAny?.peerRecipientPn || cAny?.peer_recipient_pn
  ];

  const preferPn = pnCandidates.find(
    v => typeof v === "string" && /@s\.whatsapp\.net$/i.test(v)
  );

  if (lid && preferPn) {
    saveLidMapping(lid, preferPn, wbot.id);
  }

  if (resolvedJid.endsWith("@lid") && preferPn) {
    resolvedJid = preferPn;
  } else if (
    resolvedJid &&
    !resolvedJid.endsWith("@s.whatsapp.net") &&
    !resolvedJid.endsWith("@g.us") &&
    preferPn
  ) {
    resolvedJid = preferPn;
  } else if (resolvedJid.endsWith("@lid") && !preferPn) {
    const resolved = await resolveLidToPhoneNumber(resolvedJid, wbot);
    if (resolved) {
      resolvedJid = `${resolved}@s.whatsapp.net`;
    }
  }

  const safeNormalized = (value?: string) => {
    if (!value) return "";
    try {
      return jidNormalizedUser(value);
    } catch {
      return value;
    }
  };

  const normalizedJid = safeNormalized(resolvedJid);

  let contactInfo =
    wbot.store?.contacts?.[resolvedJid] ||
    wbot.store?.contacts?.[normalizedJid];

  // Busca reversa em store.contacts por LID ou ID caso ainda não tenha sido encontrado
  if (!contactInfo && wbot.store?.contacts) {
    const allContacts = Object.values(wbot.store.contacts);
    contactInfo = allContacts.find(
      (c: any) =>
        c?.lid === resolvedJid ||
        c?.lid === normalizedJid ||
        (lid && c?.lid === lid) ||
        c?.id === resolvedJid ||
        c?.id === normalizedJid
    );
  }

  // Se o contato da store tem ID no formato telefone (@s.whatsapp.net), usar como PN
  if (contactInfo?.id && /@s\.whatsapp\.net$/i.test(contactInfo.id)) {
    resolvedJid = contactInfo.id;
    if (contactInfo?.lid) {
      saveLidMapping(contactInfo.lid, contactInfo.id, wbot.id);
    }
  }

  const chatInfo =
    wbot.store?.chats?.get?.(resolvedJid) ||
    wbot.store?.chats?.get?.(normalizedJid);

  let profilePicUrl: string | undefined;

  if (normalizedJid) {
    try {
      const url = await wbot.profilePictureUrl(normalizedJid, "image");
      profilePicUrl = url || undefined;
    } catch (err) {
      logger.debug({
        info: "Could not get profile picture",
        jid: normalizedJid,
        err
      });
    }
  }

  if (isJidGroup(resolvedJid)) {
    const groupNumber = normalizedJid.split("@")[0];
    let groupName =
      contactInfo?.name ||
      contactInfo?.notify ||
      (contactInfo as any)?.verifiedName ||
      chatInfo?.name ||
      (chatInfo as { subject?: string } | undefined)?.subject;

    // Se o nome for apenas números ou o próprio groupNumber, buscar subject dos metadados
    if (!groupName || groupName === groupNumber || /^\d+$/.test(groupName)) {
      try {
        const meta = await wbot.groupMetadata(normalizedJid);
        if (meta?.subject) {
          groupName = meta.subject;
        }
      } catch {
        /* ignore */
      }
    }

    return {
      name: groupName || `Grupo ${groupNumber}`,
      number: groupNumber,
      isGroup: true,
      profilePicUrl
    };
  }

  const decoded = jidDecode(resolvedJid);

  const sessionPushName = wbot.user?.name?.trim().toLowerCase();
  const incomingPushName = msg.pushName?.trim();
  const pushName =
    incomingPushName &&
    sessionPushName &&
    incomingPushName.toLowerCase() === sessionPushName
      ? undefined
      : incomingPushName;

  let number =
    (isJidUser(resolvedJid) && decoded?.user) ||
    jidDecode(preferPn || "")?.user ||
    normalizedJid.split("@")[0];

  const isLid =
    isLidUser(resolvedJid) ||
    resolvedJid.endsWith("@lid") ||
    (lid && number === lid.split("@")[0]);

  const lidValue = isLid
    ? resolvedJid.endsWith("@lid")
      ? resolvedJid
      : lid || `${number}@lid`
    : lid;

  // IMPORTANTE: declarar 'name' ANTES do bloco LID que pode atribuí-la
  let name =
    contactInfo?.name ||
    contactInfo?.notify ||
    (contactInfo as any)?.verifiedName ||
    pushName ||
    "";

  // Se o number for um LID de 14+ dígitos, tentar checar no banco de dados e via USync se já conhecemos o número real
  if (isLid && lidValue) {
    try {
      const baseLid = lidValue.split("@")[0].split(":")[0].replace(/\D/g, "");
      if (baseLid) {
        const resolved = await resolveLidToPhoneNumber(baseLid, wbot);
        if (resolved) {
          number = resolved;
        } else {
          // Buscar contato que tenha o mesmo LID mas com número real (<=13 dígitos)
          const dbContact = await Contact.findOne({
            where: {
              [Op.and]: [
                {
                  [Op.or]: [
                    { lid: { [Op.like]: `${baseLid}%` } },
                    { number: baseLid }
                  ]
                },
                {
                  number: {
                    [Op.and]: [
                      { [Op.ne]: baseLid },
                      { [Op.not]: null }
                    ]
                  }
                }
              ]
            }
          });
          if (dbContact && dbContact.number && dbContact.number.replace(/\D/g, "").length <= 13) {
            number = dbContact.number;
            if (dbContact.name && !/^\d{10,}$/.test(dbContact.name)) {
              name = dbContact.name;
            }
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  // Se o nome ainda for apenas números ou o próprio LID, preferir pushName ou número real
  if (!name || name === number || /^\d{10,}$/.test(name)) {
    if (pushName) {
      name = pushName;
    } else if (!isLid && number) {
      name = number;
    } else {
      name = pushName || number || lidValue || "";
    }
  }

  return {
    name,
    number,
    lid: lidValue,
    isGroup: false,
    profilePicUrl
  };
};

const convertToMediaPayload = async (
  rawMsg: WAMessage,
  wbot: Session
): Promise<MediaPayload | undefined> => {
  const msg = unwrapWAMessage(rawMsg);
  if (!hasMedia(msg)) return undefined;

  // TODO save direct to disc using stream
  try {
    const buffer = await downloadMediaMessage(
      msg,
      "buffer",
      {},
      {
        logger: whaileyLogger,
        reuploadRequest: wbot.updateMediaMessage
      }
    );

    const messageType = getContentType(msg.message || undefined);
    const getExtension = (mimetype: string, fallback: string): string =>
      mimetype.split("/")[1]?.split(";")[0] || fallback;

    if (messageType === "imageMessage") {
      const mimetype = msg.message?.imageMessage?.mimetype || "image/jpeg";
      return {
        filename: `image-${Date.now()}.${getExtension(mimetype, "jpg")}`,
        mimetype,
        data: buffer.toString("base64")
      };
    }

    if (messageType === "videoMessage") {
      const mimetype = msg.message?.videoMessage?.mimetype || "video/mp4";
      return {
        filename: `video-${Date.now()}.${getExtension(mimetype, "mp4")}`,
        mimetype,
        data: buffer.toString("base64")
      };
    }

    if (messageType === "audioMessage") {
      const mimetype =
        msg.message?.audioMessage?.mimetype || "audio/ogg; codecs=opus";
      return {
        filename: `audio-${Date.now()}.ogg`,
        mimetype,
        data: buffer.toString("base64")
      };
    }

    if (messageType === "documentMessage") {
      const docMsg = msg.message?.documentMessage;
      const mimetype = docMsg?.mimetype || "application/octet-stream";
      const ext = getExtension(mimetype, "bin");
      return {
        filename: docMsg?.title || `document-${Date.now()}.${ext}`,
        mimetype,
        data: buffer.toString("base64")
      };
    }

    if (messageType === "stickerMessage") {
      const mimetype = msg.message?.stickerMessage?.mimetype || "image/webp";
      return {
        filename: `sticker-${Date.now()}.webp`,
        mimetype,
        data: buffer.toString("base64")
      };
    }

    return {
      filename: "",
      mimetype: "",
      data: buffer.toString("base64")
    };
  } catch (err) {
    logger.error({
      info: "Error downloading media",
      err,
      messageId: msg.key.id
    });

    return undefined;
  }
};

const getMessageData = async (
  msg: WAMessage,
  wbot: Session
): Promise<{
  messagePayload: MessagePayload;
  contactPayload: ContactPayload;
  contextPayload: WhatsappContextPayload;
  mediaPayload: MediaPayload | undefined;
}> => {
  const remoteJid = msg.key.remoteJid || "";
  const isGroup = isJidGroup(remoteJid);

  let contactJid = remoteJid;
  let groupContact;

  if (!msg.key.fromMe && isGroup && msg.key.participant) {
    contactJid = msg.key.participant;
    groupContact = await convertToContactPayload(remoteJid, msg, wbot);
  }

  const contactPayload = await convertToContactPayload(contactJid, msg, wbot);
  const messagePayload = convertToMessagePayload(msg);
  const mediaPayload = await convertToMediaPayload(msg, wbot);

  const contextPayload: WhatsappContextPayload = {
    whatsappId: wbot.id,
    unreadMessages: 0,
    groupContact
  };

  return {
    messagePayload,
    contactPayload,
    contextPayload,
    mediaPayload
  };
};

// Usado pelo HistoryRecoveryService (recuperação de histórico sob demanda).
export const historyHelpers = {
  shouldHandleMessage,
  convertToMessagePayload,
  convertToContactPayload,
  convertToMediaPayload,
  parseMessageTimestamp,
  hasMedia
};

// item 81: o estado do código vai num evento próprio, para o payload do QR seguir igual.
const emitPairingCode = (pairing: PairingPayload): void => {
  try {
    getIO().emit("whatsappPairingCode", { action: "update", pairing });
  } catch {}
};

const countConnectionsEndingWith = async (end4: string): Promise<number> => {
  const all = await Whatsapp.findAll({ attributes: ["id", "name"] });
  return all.filter(w => nameEnd4(w.name) === end4).length;
};

/**
 * Pedido da tela: número digitado (já normalizado) para a conexão em QR.
 * Recusa conexão conectada ou sem socket aguardando QR.
 */
/** GET do modal: se a conexão está em QR e ainda sem código, tenta gerar (número do CRM). */
export const ensurePairingCodeForSession = (whatsapp: Whatsapp): void => {
  const wbot = sessions.get(whatsapp.id) as any;
  if (!pairingCodeEnabled() || !wbot || whatsapp.status !== "qrcode") return;
  ensurePairingCode({
    whatsapp,
    socket: wbot,
    emit: emitPairingCode,
    countSameEnd: countConnectionsEndingWith,
    onError: err =>
      logger.warn({
        info: "Pairing code request failed",
        sessionId: whatsapp.id,
        err: (err as Error)?.message
      })
  }).catch(() => {});
};

export const requestPairingCodeForSession = async (
  whatsapp: Whatsapp,
  number: string
): Promise<PairingPayload> => {
  const wbot = sessions.get(whatsapp.id) as any;
  if (!wbot || whatsapp.status === "CONNECTED" || whatsapp.status !== "qrcode") {
    throw new AppError("ERR_PAIRING_NOT_WAITING_QR", 409);
  }
  return ensurePairingCode({
    whatsapp,
    socket: wbot,
    number,
    force: true,
    emit: emitPairingCode,
    onError: err =>
      logger.warn({
        info: "Pairing code request failed",
        sessionId: whatsapp.id,
        err: (err as Error)?.message
      })
  });
};

export const getWbot = (sessionId: number): Session => {
  const wbot = sessions.get(sessionId);

  if (!wbot) {
    throw new AppError("ERR_WAPP_NOT_INITIALIZED");
  }

  return wbot;
};

const removeSession = async (whatsappId: number): Promise<void> => {
  const reconnectTimer = reconnectTimers.get(whatsappId);
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimers.delete(whatsappId);
  }

  await flushPendingCredsSave(whatsappId);
  clearPairingCode(whatsappId);

  const wbot = sessions.get(whatsappId);
  if (wbot) {
    wbot.ev.removeAllListeners("connection.update");
    wbot.ev.removeAllListeners("creds.update");
    wbot.ev.removeAllListeners("messages.upsert");
    wbot.ev.removeAllListeners("messages.update");
    wbot.ev.removeAllListeners("ack.error");
    wbot.ev.removeAllListeners("message-receipt.update");
    wbot.ev.removeAllListeners("presence.update");
    wbot.ev.removeAllListeners("groups.upsert");
    wbot.ev.removeAllListeners("groups.update");
    wbot.ev.removeAllListeners("group-participants.update");
    wbot.ev.removeAllListeners("contacts.upsert");
    wbot.ev.removeAllListeners("contacts.update");
    wbot.ev.removeAllListeners("chats.upsert");
    wbot.ev.removeAllListeners("chats.update");
    wbot.ev.removeAllListeners("chats.delete");
    wbot.ev.removeAllListeners("blocklist.set");
    wbot.ev.removeAllListeners("blocklist.update");

    try {
      wbot.end(undefined);
    } catch (e) {
      logger.debug({ info: "Error ending wbot", err: e });
    }

    try {
      wbot.ws?.removeAllListeners?.();
      await wbot.ws?.close?.();
    } catch (e) {
      logger.debug({ info: "Error closing websocket", err: e });
    }
  }

  sessions.delete(whatsappId);
  stores.delete(whatsappId);
};

const DEFAULT_WA_VERSION: WAVersion = [2, 3000, 1017500000];
let cachedWaVersion: WAVersion = DEFAULT_WA_VERSION;
let cachedWaVersionTime = 0;
let isFetchingWaVersion = false;
const WA_VERSION_CACHE_TTL = 24 * 60 * 60 * 1000;

const updateWaVersionInBackground = async (): Promise<void> => {
  if (isFetchingWaVersion) return;
  isFetchingWaVersion = true;
  try {
    const versionPromise = fetchLatestWaWebVersion({});
    const timeoutPromise = new Promise<{ version?: WAVersion }>((_, reject) =>
      setTimeout(() => reject(new Error("Timeout")), 2500)
    );
    const result = (await Promise.race([versionPromise, timeoutPromise])) as {
      version?: WAVersion;
    };
    if (result?.version && Array.isArray(result.version)) {
      cachedWaVersion = result.version;
      cachedWaVersionTime = Date.now();
      logger.info({
        info: "Latest WA Web version updated in background",
        version: cachedWaVersion.join(".")
      });
    }
  } catch (err) {
    logger.debug({ info: "Could not fetch newer WA version in background, retaining current", err });
  } finally {
    isFetchingWaVersion = false;
  }
};

const initializeSession = async (whatsapp: Whatsapp): Promise<void> => {
  const sessionId = whatsapp.id;
  const io = getIO();

  // Garante limpeza completa de qualquer socket ou listeners anteriores
  await removeSession(sessionId);

  const { state } = await useSessionAuthState(whatsapp);
  const store = makeInMemoryStore({ logger: whaileyLogger });
  stores.set(sessionId, store);

  let waVersionToUse: WAVersion | undefined;

  if (process.env.WA_SOCKET_VERSION) {
    try {
      const parsed = JSON.parse(process.env.WA_SOCKET_VERSION) as number[];
      if (Array.isArray(parsed) && parsed.length >= 3) {
        waVersionToUse = parsed as WAVersion;
        logger.info({
          info: "Using WA_SOCKET_VERSION from env",
          version: waVersionToUse.join(".")
        });
      }
    } catch {
      logger.warn({
        info: "Failed to parse WA_SOCKET_VERSION, using default"
      });
    }
  }

  if (!waVersionToUse) {
    // Zero delay de rede: usa imediatamente a versão em cache/padrão
    waVersionToUse = cachedWaVersion;
    if (Date.now() - cachedWaVersionTime > WA_VERSION_CACHE_TTL) {
      updateWaVersionInBackground().catch(() => {});
    }
  }

  const proxyUrl = whatsapp.proxyUrl || process.env.PROXY_ADDRESS;
  let agent: any = undefined;
  let fetchAgent: any = undefined;
  if (proxyUrl && typeof proxyUrl === "string" && proxyUrl.trim() !== "") {
    try {
      agent = new HttpsProxyAgent(proxyUrl.trim());
      fetchAgent = new HttpsProxyAgent(proxyUrl.trim());
      logger.info({
        info: "Using dedicated proxy for session",
        sessionId,
        proxy: proxyUrl.replace(/:[^:]*@/, ":***@")
      });
    } catch (err) {
      logger.error({
        info: "Invalid proxy URL configured, falling back to direct connection",
        sessionId,
        err
      });
    }
  }

  const connOptions: UserFacingSocketConfig = {
    // Fase 0a do negociador: conexão coberta ganha um logger filho, para a falha de sync
    // do regular_low ser atribuída a ela (revisão I3). As outras seguem com o logger base.
    logger: retornoIaArquivoAtivo(sessionId)
      ? loggerArquivoDaConexao(whaileyLogger, sessionId)
      : whaileyLogger,
    browser: Browsers.ubuntu(process.env.WHATSAPP_BROWSER_NAME || "Chrome"),
    agent,
    fetchAgent,
    emitOwnEvents: true,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(
        state.keys,
        whaileyLogger,
        new NodeCache({
          useClones: false,
          stdTTL: 60 * 60,
          checkperiod: 60 * 5
        })
      )
    },
    shouldSyncHistoryMessage: (msg: proto.Message.IHistorySyncNotification) => {
      return true;
    },
    shouldIgnoreJid: jid => {
      if (typeof jid !== "string") return false;
      return (
        isJidBroadcast(jid) ||
        jid?.endsWith("newsletter") ||
        jid === "status@broadcast"
      );
    },
    syncFullHistory: false,
    version: waVersionToUse,
    msgRetryCounterMap,
    markOnlineOnConnect: false,
    fireInitQueries: true,
    generateHighQualityLinkPreview: true,
    linkPreviewImageThumbnailWidth: 192,
    defaultQueryTimeoutMs: 30_000,
    connectTimeoutMs: 25_000,
    keepAliveIntervalMs: 20_000,
    retryRequestDelayMs: 500,
    transactionOpts: { maxCommitRetries: 10, delayBetweenTriesMs: 3000 },
    sentMessagesCache,
    getMessage: async (key: WAMessageKey) => {
      const cached = msgCache.get(key);
      if (cached) return cached;

      const msg = store.messages[key.remoteJid!]?.get(key.id!);
      if (msg?.message) return msg.message;

      return undefined;
    }
  };

  const proxyAddress = process.env.PROXY_ADDRESS || "";
  if (proxyAddress) {
    const proxyAuth = process.env.PROXY_AUTH || "";
    const proxyUrl = proxyAuth
      ? `http://${proxyAuth}@${proxyAddress}`
      : `http://${proxyAddress}`;

    connOptions.agent = new HttpsProxyAgent(proxyUrl);
    connOptions.fetchAgent = new HttpsProxyAgent(proxyUrl);
  }

  assertUnique(sessionId);

  const wbot = makeWASocket(connOptions) as Session;
  wbot.id = sessionId;
  wbot.store = store;

  store.bind(wbot.ev);

  sessions.set(sessionId, wbot);

  // Sem isso, conexões com fila offline grande ficam mudas (nenhuma mensagem
  // nova chega ao VERITAS). Ver helpers/offlineQueueDrainer.ts.
  attachOfflineQueueDrainer(wbot as any, {
    sessionId,
    logger,
    slots: offlineDrainSlots,
    isBusy: () => upsertLimiter.pending() > OFFLINE_DRAIN_MAX_PENDING
  });

  wbot.ev.on("creds.update", async (update: any) => {
    // item 81: o celular aceitou o código (companion_finish) ou chegou o pair-success:
    // pareamento em andamento até a conexão abrir depois do 515.
    // (account só vem no pair-success e registered só no companion_finish, ambos antes do open)
    if (isPairingProgressUpdate(update, state.creds, false)) {
      if (!isPairingInProgress(sessionId)) {
        logger.info({ info: "Pareamento em andamento (aguardando 515 e reconexão)", sessionId });
      }
      markPairingInProgress(sessionId);
    }
    if (update?.me?.id || update?.account) {
      await saveSessionCredsImmediate(sessionId, state.creds);
    } else {
      debouncedSaveCreds(whatsapp, state.creds);
    }
  });

  // Fila sequencial de sincronização de histórico retroativo (1 conversa por vez - últimas 24h)
  wbot.ev.on("messaging-history.set", async ({ chats, contacts, messages, isLatest, syncType }) => {
    // Histórico pedido sob demanda (fetchMessageHistory) é tratado só pelo
    // HistoryRecoveryService, que grava sem reabrir ticket nem notificar.
    // O buffer de eventos da whaileys consolida o evento e descarta syncType,
    // então o pedido também marca a sessão (onDemandHistoryUntil).
    if (
      syncType === proto.HistorySync.HistorySyncType.ON_DEMAND ||
      Number((wbot as any).onDemandHistoryUntil || 0) > Date.now()
    ) {
      logger.info({
        info: "messaging-history.set ON_DEMAND (recuperação de histórico)",
        sessionId,
        chatsCount: chats?.length || 0,
        messagesCount: messages?.length || 0
      });
      return;
    }
    try {
      logger.info({
        info: "messaging-history.set event received",
        sessionId,
        chatsCount: chats?.length || 0,
        contactsCount: contacts?.length || 0,
        messagesCount: messages?.length || 0,
        syncType
      });

      // 1. Processar contatos do histórico
      if (contacts && contacts.length > 0) {
        for (const c of contacts) {
          try {
            const jid = c.id || "";
            const lid = (c as any).lid || (jid.endsWith("@lid") ? jid : undefined);
            const pn = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : undefined;
            const name = c.name || c.notify || (c as any).verifiedName;

            if (pn || lid) {
              await CreateOrUpdateContactService({
                name: name || pn || lid?.split("@")[0] || "",
                number: pn || lid?.split("@")[0] || "",
                lid,
                isGroup: false
              });
            }
          } catch {
            /* ignore */
          }
        }
      }

      // 2. Processar grupos do histórico
      if (chats && chats.length > 0) {
        for (const chat of chats) {
          try {
            if (isJidGroup(chat.id)) {
              const groupNumber = chat.id.split("@")[0];
              const groupName = (chat as any).name || (chat as any).subject || groupNumber;
              if (groupName && groupName !== groupNumber) {
                await CreateOrUpdateContactService({
                  name: groupName,
                  number: groupNumber,
                  isGroup: true
                });
              }
            }
          } catch {
            /* ignore */
          }
        }
      }

      if (!messages || messages.length === 0) return;

      // 3. Grava o histórico sem efeitos colaterais (não reabre/cria ticket
      // pendente, não mexe em lastMessage/não lidas, sem socket nem fila).
      // Janela: HISTORY_SYNC_IMPORT_DAYS (padrão 7 dias).
      const days = Number(process.env.HISTORY_SYNC_IMPORT_DAYS) || 7;
      const result = await importHistorySet(
        sessionId,
        messages,
        {
          fromMs: Date.now() - days * 24 * 60 * 60 * 1000,
          // mídia antiga exige reupload pelo celular: só os últimos N dias
          mediaSinceMs:
            Date.now() -
            (Number(process.env.HISTORY_SYNC_MEDIA_DAYS) || 7) * 24 * 60 * 60 * 1000,
          pauseEvery: 50,
          pauseMs: 100
        },
        {
          getWbot: (id: number) => sessions.get(id),
          helpers: historyHelpers,
          saveMediaFile
        }
      );
      logger.info({
        info: "[History Sync] histórico gravado (importação silenciosa)",
        sessionId,
        days,
        total: messages.length,
        inWindow: result.inWindow,
        imported: result.imported,
        alreadyInDb: result.alreadyInDb,
        errors: result.errors
      });
    } catch (err) {
      logger.error({
        info: "Error in messaging-history.set queue",
        sessionId,
        err
      });
    }
  });

  wbot.ev.on("messages.upsert", async ({ messages, type }) => {
    messages.forEach(msg => {
      msgCache.save(msg);
      // Repasse cru ao robô da Marcela (no-op sem env); filtros do CRM seguem abaixo.
      if (shouldTap(sessionId, msg)) tapMarcela("messages.upsert", msg, sessionId);
      logger.debug({
        info: "[RAW] Message received",
        sessionId,
        type,
        key: msg.key,
        messageTimestamp: msg.messageTimestamp,
        pushName: msg.pushName,
        status: msg.status,
        messageType: Object.keys(msg.message || {}),
        rawMessage: JSON.stringify(msg, null, 2)
      });
    });

    const validMessages = messages.filter(msg => {
      if (!msg.message || !shouldHandleMessage(msg)) return false;

      if (isEphemeralWrapped(msg)) {
        logger.info({
          info: "[Ephemeral] mensagem de conversa temporária",
          sessionId,
          id: msg.key?.id,
          fromMe: Boolean(msg.key?.fromMe),
          type
        });
      }

      // "notify" = mensagem em tempo real.
      // "append" = fila offline que o WhatsApp entrega ao reconectar (mensagens
      // recebidas enquanto a sessão estava caída) e mensagens próprias.
      // Antes só aceitávamos "append" de mensagens próprias, então tudo que o
      // contato mandava durante uma queda de conexão era descartado.
      // Duplicatas não são problema: a gravação é upsert pelo id da mensagem.
      return type === "notify" || type === "append";
    });

    if (validMessages.length === 0) return;

    // A drenagem da fila offline pode entregar milhares de mensagens (com
    // mídia) de uma vez: processa com concorrência limitada.
    await Promise.all(
      validMessages.map(msg => upsertLimiter(async () => {
        try {
          const {
            messagePayload,
            contactPayload,
            contextPayload,
            mediaPayload
          } = await getMessageData(msg, wbot);

          // Grava com o horário real do WhatsApp, não o do processamento:
          // mensagens entregues com atraso (fila offline) ficavam com hora errada.
          const originalTimestamp = new Date(
            parseMessageTimestamp(msg.messageTimestamp)
          );

          await handleMessage(
            messagePayload,
            contactPayload,
            contextPayload,
            mediaPayload,
            false,
            originalTimestamp
          );
        } catch (err) {
          logger.error(err, "Error handling message upsert");
        }
      }))
    );
  });

  wbot.ev.on("contacts.upsert", async contacts => {
    for (const c of contacts) {
      try {
        const jid = c.id || "";
        const lid = (c as any).lid || (jid.endsWith("@lid") ? jid : undefined);
        let pn = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : (c as any).phoneNumber?.split("@")[0];
        const name = c.name || c.notify || (c as any).verifiedName;

        if (lid && pn) {
          await saveLidMapping(lid, pn, sessionId, name);
        } else if (lid && !pn) {
          const resolved = await resolveLidToPhoneNumber(lid, wbot);
          if (resolved) pn = resolved;
        }

        if (pn || lid) {
          await CreateOrUpdateContactService({
            name: name || pn || "",
            number: pn || "",
            lid: lid ? (lid.endsWith("@lid") ? lid : `${lid}@lid`) : undefined,
            isGroup: Boolean(isJidGroup(jid))
          });
        }
      } catch {
        /* ignore */
      }
    }
  });

  wbot.ev.on("contacts.update", async updates => {
    for (const c of updates) {
      try {
        const jid = c.id || "";
        const lid = (c as any).lid || (jid.endsWith("@lid") ? jid : undefined);
        let pn = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : (c as any).phoneNumber?.split("@")[0];
        const name = c.name || c.notify || (c as any).verifiedName;

        if (lid && pn) {
          await saveLidMapping(lid, pn, sessionId, name);
        } else if (lid && !pn) {
          const resolved = await resolveLidToPhoneNumber(lid, wbot);
          if (resolved) pn = resolved;
        }

        if (pn || lid) {
          await CreateOrUpdateContactService({
            name: name || pn || "",
            number: pn || "",
            lid: lid ? (lid.endsWith("@lid") ? lid : `${lid}@lid`) : undefined,
            isGroup: Boolean(isJidGroup(jid))
          });
        }
      } catch {
        /* ignore */
      }
    }
  });

  wbot.ev.on("connection.update", async update => {
    const { connection, lastDisconnect, qr } = update;

    // Fase 0a do negociador (FMEA): estado da sessão com hora, por conexão coberta
    // (no-op com RETORNO_IA_SESSAO_CONEXOES vazia). Nunca lança.
    registrarConexao(sessionId, update);
    // Queda e volta para o painel do Esfera (no-op com PAINEL_CONEXOES vazia). Nunca lança.
    registrarSessaoPainel(sessionId, update);

    // Estado da conexão da Marcela ao robô dela (no-op sem env).
    if (connection && marcelaConexoes().has(sessionId)) {
      tapMarcela("CONNECTION_UPDATE", { state: connection }, sessionId);
    }

    if (connection === "close") {
      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
      const errorMessage =
        (lastDisconnect?.error as Boom)?.output?.payload?.message ||
        (lastDisconnect?.error as Error)?.message ||
        "";

      const hasCredsMe = Boolean(state.creds?.me?.id);
      const hasAccount = Boolean(state.creds?.account);

      try {
        require("fs").appendFileSync(require("path").join(process.cwd(), "disconnect_debug.log"), `[${new Date().toISOString()}] Session ${sessionId} (${whatsapp.name}) CLOSED! statusCode=${statusCode}, error=${errorMessage}, hasCredsMe=${hasCredsMe}, hasAccount=${hasAccount}\n`);
      } catch {}

      console.error(`[WHAILEYS DISCONNECT] Session ${sessionId} (${whatsapp.name}) CLOSED! statusCode=${statusCode}, error=${errorMessage}, hasCredsMe=${hasCredsMe}, hasAccount=${hasAccount}`);

      if (errorMessage === "Intentional Logout") {
        await whatsapp.update({
          status: "DISCONNECTED",
          qrcode: "",
          retries: 0
        });

        const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
        if (updatedWhatsapp) {
          io.emit("whatsappSession", {
            action: "update",
            session: updatedWhatsapp
          });
        }

        logger.info({ info: "Session intentionally logged out", sessionId });

        await clearSessionKeys(sessionId);

        await removeSession(sessionId);
        return;
      }

      // 2. Deslogado (401), Revogado (403), ou Banido/Restrito pela Meta
      const isRestrictedOrBanned =
        statusCode === DisconnectReason.loggedOut ||
        statusCode === 401 ||
        statusCode === 403 ||
        errorMessage?.toLowerCase().includes("banned") ||
        errorMessage?.toLowerCase().includes("suspended") ||
        errorMessage?.toLowerCase().includes("not-authorized");

      if (isRestrictedOrBanned) {
        clearPairingInProgress(sessionId); // item 81: pareamento (se havia) acabou
        logger.warn({
          info: "Session logged out, banned or credentials revoked (401/403/banned). Resetting session to avoid reconnection loop.",
          sessionId,
          statusCode,
          errorMessage
        });

        await whatsapp.update({
          status: "DISCONNECTED",
          session: "",
          qrcode: "",
          retries: 0
        });

        const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
        if (updatedWhatsapp) {
          io.emit("whatsappSession", {
            action: "update",
            session: updatedWhatsapp
          });
          io.emit("whatsapp", {
            action: "update",
            whatsapp: updatedWhatsapp
          });
        }

        await clearSessionKeys(sessionId);
        await removeSession(sessionId);
        return;
      }

      // 3. Reinício Obrigatório após Leitura de QR Code (515 - Restart Required)
      if (
        statusCode === DisconnectReason.restartRequired ||
        statusCode === 515
      ) {
        logger.info({
          info: "Restart required (515). Reconectando com credenciais pareadas...",
          sessionId,
          hasCredsMe,
          hasAccount,
          credsMe: state.creds?.me?.id || "none"
        });

        // CRÍTICO: salvar credenciais ANTES de qualquer operação de limpeza
        await flushPendingCredsSave(sessionId);
        await saveSessionCredsImmediate(sessionId, state.creds);

        // Marcar como OPENING para feedback visual imediato
        await whatsapp.update({ status: "OPENING", qrcode: "", retries: 0 });
        const openingW = await Whatsapp.findByPk(sessionId);
        if (openingW) {
          io.emit("whatsappSession", { action: "update", session: openingW });
          io.emit("whatsapp", { action: "update", whatsapp: openingW });
        }

        await removeSession(sessionId);

        // Grace period de 3000ms para permitir que os servidores da Meta
        // completem o registro do novo par de chaves (1500ms era insuficiente)
        setTimeout(async () => {
          try {
            const freshWhatsapp = await Whatsapp.findByPk(sessionId);
            if (!freshWhatsapp) {
              logger.error({ info: "515 restart: whatsapp record not found", sessionId });
              return;
            }

            logger.info({
              info: "515 restart: Iniciando reconexão com credenciais salvas",
              sessionId,
              hasSession: Boolean(freshWhatsapp.session && freshWhatsapp.session.length > 10),
              status: freshWhatsapp.status
            });

            await init(freshWhatsapp);
          } catch (err515) {
            logger.error({ info: "Falha ao reiniciar sessão após 515", sessionId, err: err515 });
            try {
              await Whatsapp.update(
                { status: "DISCONNECTED", retries: 0 },
                { where: { id: sessionId } }
              );
              const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
              if (updatedWhatsapp) {
                io.emit("whatsappSession", { action: "update", session: updatedWhatsapp });
                io.emit("whatsapp", { action: "update", whatsapp: updatedWhatsapp });
              }
            } catch {}
          }
        }, 3000);
        return;
      }

      // 4. Timeout real de QR Code (quando aguardando leitura de QR e as tentativas esgotaram)
      const isQrTimeout =
        errorMessage === "QR refs attempts ended" ||
        (Boolean(whatsapp.qrcode) && statusCode === 408 && errorMessage !== "Connection was lost");

      if (isQrTimeout) {
        clearPairingInProgress(sessionId); // item 81: socket do pareamento morreu
        logger.warn({
          info: "QR Code expired. Stopping attempts until user requests new QR.",
          sessionId,
          statusCode,
          errorMessage
        });

        await whatsapp.update({
          status: "DISCONNECTED",
          qrcode: "",
          retries: 0
        });

        const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
        if (updatedWhatsapp) {
          io.emit("whatsappSession", {
            action: "update",
            session: updatedWhatsapp
          });
          io.emit("whatsapp", {
            action: "update",
            whatsapp: updatedWhatsapp
          });
        }

        await removeSession(sessionId);
        return;
      }

      // 5. Conflito de Sessão / Stream Errored (440 - connectionReplaced)
      if (
        statusCode === DisconnectReason.connectionReplaced ||
        statusCode === 440
      ) {
        logger.warn({
          info: "Session conflict / connection replaced (440). Fechando socket anterior e reagendando conexão limpa...",
          sessionId
        });

        await flushPendingCredsSave(sessionId);
        await removeSession(sessionId);

        // Marca como OPENING para indicar reconexão iminente
        await whatsapp.update({ status: "OPENING", retries: 1 });
        const openingW = await Whatsapp.findByPk(sessionId);
        if (openingW) {
          io.emit("whatsappSession", { action: "update", session: openingW });
          io.emit("whatsapp", { action: "update", whatsapp: openingW });
        }

        if (reconnectTimers.has(sessionId)) return;

        const reconnectTimer = setTimeout(async () => {
          reconnectTimers.delete(sessionId);
          const freshWhatsapp = await Whatsapp.findByPk(sessionId);
          if (freshWhatsapp) {
            try {
              await init(freshWhatsapp);
            } catch (err440) {
              logger.error({ info: "Erro ao reconectar 440", sessionId, err: err440 });
            }
          }
        }, 4000);
        reconnectTimers.set(sessionId, reconnectTimer);
        return;
      }

      // 6. Erros transitorios de rede / Celular reiniciando / Oscilacao de sinal
      const currentWhatsapp = await Whatsapp.findByPk(sessionId);
      const currentRetries = ((currentWhatsapp?.retries || whatsapp.retries) || 0) + 1;

      // Auto-cura: reconexão com backoff progressivo (3s, 5s, 10s, 15s, 30s e depois 60s contínuos)
      // Mantém o aparelho tentando reconectar sem forçar o operador a reconectar manualmente
      let delay = 3000;
      if (currentRetries === 2) delay = 5000;
      else if (currentRetries === 3) delay = 10000;
      else if (currentRetries === 4) delay = 15000;
      else if (currentRetries === 5) delay = 25000;
      else delay = 60000;

      await flushPendingCredsSave(sessionId);

      await whatsapp.update({
        status: "OPENING",
        retries: currentRetries
      });

      const openingWhatsapp = await Whatsapp.findByPk(sessionId);
      if (openingWhatsapp) {
        io.emit("whatsappSession", {
          action: "update",
          session: openingWhatsapp
        });
        io.emit("whatsapp", {
          action: "update",
          whatsapp: openingWhatsapp
        });
      }

      logger.info({
        info: `Connection closed (transitória/reboot). Reconectando em ${delay / 1000}s (tentativa #${currentRetries})...`,
        sessionId,
        statusCode
      });

      if (reconnectTimers.has(sessionId)) return;

      const reconnectTimer = setTimeout(async () => {
        reconnectTimers.delete(sessionId);

        try {
          const freshWhatsapp = await Whatsapp.findByPk(sessionId);
          if (freshWhatsapp) {
            await init(freshWhatsapp);
          }
        } catch (retryErr) {
          logger.error({ info: "Erro durante tentativa de reconexão", sessionId, err: retryErr });
        }
      }, delay);
      reconnectTimers.set(sessionId, reconnectTimer);
    }

    if (connection === "open") {
      await flushPendingCredsSave(sessionId);
      clearPairingCode(sessionId);
      clearPairingInProgress(sessionId);

      // Fase 0a do negociador: liga (uma vez) o ciclo de sincronização das arquivadas.
      if (retornoIaArquivoAtivo(sessionId)) {
        iniciarCicloArquivo({ getWbot });
      }

      await whatsapp.update({
        status: "CONNECTED",
        qrcode: "",
        retries: 0
      });

      const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
      if (updatedWhatsapp) {
        io.emit("whatsappSession", {
          action: "update",
          session: updatedWhatsapp
        });
        io.emit("whatsapp", {
          action: "update",
          whatsapp: updatedWhatsapp
        });
      }

      logger.info({ info: "Session connected", sessionId });

      // Auto-sync suave de grupos e resolução de LIDs com escalonamento por sessão (não-bloqueante)
      const postConnectDelay = 5000 + (sessionId % 8) * 1500;
      setTimeout(async () => {
        try {
          const groups = await wbot.groupFetchAllParticipating();
          for (const [groupId, meta] of Object.entries(groups)) {
            const groupNumber = groupId.split("@")[0];
            const subject = meta.subject || groupNumber;
            if (subject && subject !== groupNumber) {
              await CreateOrUpdateContactService({
                name: subject,
                number: groupNumber,
                isGroup: true
              });
            }
          }
          logger.info({ info: "Synced participating groups", count: Object.keys(groups).length, sessionId });
        } catch (err) {
          logger.debug({ info: "Could not fetch participating groups on open", sessionId, err });
        }

        // Varredura de resolução de LIDs contra o store.contacts de forma suave
        try {
          const allStoreContacts = Object.entries(wbot.store?.contacts || {});
          if (allStoreContacts.length === 0) return;

          // 1. Construir mapa reverso LID → número real a partir do store
          const lidToPhoneMap = new Map<string, { pn: string; name: string }>();
          let processed = 0;

          for (const [key, c] of allStoreContacts) {
            const contact = c as any;
            if (!contact) continue;

            const jid = contact.id || key || "";
            const lid = contact.lid || (jid.endsWith("@lid") ? jid : undefined);
            const pn = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : undefined;
            const name = contact.name || contact.notify || contact.verifiedName || "";

            if (pn && lid) {
              const baseLid = lid.split("@")[0].split(":")[0].replace(/\D/g, "");
              if (baseLid) {
                lidToPhoneMap.set(baseLid, { pn, name });
              }
              // Salva no mapeamento rápido em memória e SQLite
              await saveLidMapping(lid, pn, sessionId, name);
            }

            if (++processed % 25 === 0) {
              await new Promise(r => setTimeout(r, 15));
            }
          }

          logger.info({
            info: "Store contacts LID→PN map built",
            totalStoreContacts: allStoreContacts.length,
            lidMappingsFound: lidToPhoneMap.size,
            sessionId
          });

          // 2. Buscar contatos no banco que TEM LID como número (>13 dígitos) e resolver
          if (lidToPhoneMap.size > 0) {
            const { Op } = require("sequelize");
            const dbLidContacts = await Contact.findAll({
              where: {
                isGroup: false,
                lid: { [Op.ne]: null, [Op.ne]: "" }
              },
              attributes: ["id", "name", "number", "lid"]
            });

            let resolved = 0;
            for (const dbContact of dbLidContacts) {
              const currentNumber = (dbContact.number || "").replace(/\D/g, "");
              if (currentNumber.length >= 10 && currentNumber.length <= 13) continue;

              const baseLid = (dbContact.lid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
              if (!baseLid) continue;

              const mapping = lidToPhoneMap.get(baseLid);
              if (mapping && mapping.pn) {
                await dbContact.update({
                  number: mapping.pn,
                  ...(mapping.name && !/^\d{10,}$/.test(mapping.name) ? { name: mapping.name } : {})
                });
                resolved++;
              }
            }

            logger.info({
              info: "LID→PN resolution pass completed",
              totalLidContacts: dbLidContacts.length,
              resolved,
              sessionId
            });

            resolvePendingLidTickets(wbot);
          }
        } catch (err) {
          logger.debug({ info: "Error in store contacts resolution pass", sessionId, err });
        }
      }, postConnectDelay);
    }

    if (qr !== undefined) {
      await whatsapp.update({
        qrcode: qr,
        status: "qrcode"
      });

      const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
      const sessionToSend = updatedWhatsapp || whatsapp;

      io.emit("whatsappSession", {
        action: "update",
        session: sessionToSend
      });
      io.emit("whatsapp", {
        action: "update",
        whatsapp: sessionToSend
      });

      logger.info({ info: "QR Code generated", sessionId });

      // item 81: código de pareamento junto do QR (nunca em log). Não bloqueia o QR.
      // Só com o modal aberto: QR aberto pelo watchdog não manda aviso ao celular.
      if (pairingCodeEnabled() && isWatching(sessionId)) {
        ensurePairingCode({
          whatsapp: sessionToSend,
          socket: wbot as any,
          emit: emitPairingCode,
          countSameEnd: countConnectionsEndingWith,
          onError: err =>
            logger.warn({
              info: "Pairing code request failed",
              sessionId,
              err: (err as Error)?.message
            })
        }).catch(() => {});
      }
    }
  });



  wbot.ev.on("groups.upsert", async groups => {
    for (const g of groups) {
      try {
        const groupNumber = g.id.split("@")[0];
        const groupName = g.subject || groupNumber;
        await CreateOrUpdateContactService({
          name: groupName,
          number: groupNumber,
          isGroup: true
        });
      } catch (err) {
        logger.debug({ info: "Error in groups.upsert", err });
      }
    }
  });

  wbot.ev.on("groups.update", async updates => {
    for (const u of updates) {
      try {
        if (u.id && u.subject) {
          const groupNumber = u.id.split("@")[0];
          const contact = await Contact.findOne({
            where: { number: groupNumber, isGroup: true }
          });
          if (contact) {
            await contact.update({ name: u.subject });
            getIO().emit("contact", { action: "update", contact });
          }
        }
      } catch (err) {
        logger.debug({ info: "Error in groups.update", err });
      }
    }
  });

  wbot.ev.on("chats.upsert", async chats => {
    for (const chat of chats) {
      try {
        if (chat.name && chat.id) {
          const number = chat.id.split("@")[0];
          const contact = await Contact.findOne({
            where: { number }
          });
          if (contact && (!contact.name || contact.name === number || /^\d+$/.test(contact.name))) {
            await contact.update({ name: chat.name });
            getIO().emit("contact", { action: "update", contact });
          }
        }
      } catch (err) {
        logger.debug({ info: "Error in chats.upsert", err });
      }
    }
  });

  // Item #20 (24/11): repassa ao robô da Marcela só o estado "arquivada" das conversas (conexões do tap).
  wbot.ev.on("chats.update", updates => {
    try {
      const instanciaArquivo = marcelaInstanciaArquivo(sessionId); // Item #21: + MARCELA_ARQUIVO_EXTRAS
      if (!instanciaArquivo) return;
      const arquivo = (updates || [])
        .filter(
          (u: any) =>
            u &&
            typeof u.id === "string" &&
            !u.id.endsWith("@g.us") &&
            typeof u.archived === "boolean"
        )
        .map((u: any) => ({ id: u.id, archived: u.archived }));
      if (arquivo.length) tapMarcela("chats.update", arquivo, sessionId, instanciaArquivo); // Item #21
    } catch (err) {
      logger.debug({ info: "Error in chats.update (marcela)", err });
    }
  });

  // Fase 0a do negociador: fonte de arquivadas das conexões do retorno_ia (no-op com RETORNO_IA_ARQUIVO_CONEXOES vazia).
  wbot.ev.on("chats.update", updates => registrarChatsUpdate(sessionId, updates));

  wbot.ev.on("messages.update", async updates => {
    await Promise.all(
      updates.map(async event => {
        try {
          if (!event.update.status || !event.key.id) return;

          const ack = (event.update.status as MessageAck) || 0;
          await handleMessageAck(event.key.id, ack, sessionId);
        } catch (err) {
          logger.error({
            info: "Error handling message update",
            err,
            messageId: event.key.id
          });
        }
      })
    );
  });

  wbot.ev.on("ack.error", ({ attrs }) => {
    if (!attrs?.id) return;
    logger.warn({
      info: "envio recusado pelo WhatsApp",
      sessionId,
      messageId: attrs.id,
      codigo: attrs.error
    });
    handleMessageSendError(attrs.id, attrs.error, sessionId);
  });

  wbot.ev.on("message-receipt.update", async updates => {
    await Promise.all(
      updates.map(async ({ key, receipt }) => {
        try {
          if (!key.id) return;

          let ack: MessageAck = 2;
          if (receipt.playedTimestamp) {
            ack = 4;
          } else if (receipt.readTimestamp) {
            ack = 3;
          } else if (receipt.receiptTimestamp) {
            ack = 2;
          }

          await handleMessageAck(key.id, ack, sessionId);

          logger.debug({
            info: "Message receipt update processed",
            messageId: key.id,
            ack,
            sessionId
          });
        } catch (err) {
          logger.error({
            info: "Error processing message receipt",
            err,
            messageId: key.id
          });
        }
      })
    );
  });
};

const init = async (whatsapp: Whatsapp): Promise<void> => {
  const sessionId = whatsapp.id;

  if (initializingSessions.has(sessionId)) {
    logger.warn({
      info: "Ignoring duplicate WhatsApp session initialization",
      sessionId
    });
    return;
  }

  initializingSessions.add(sessionId);
  try {
    await initializeSession(whatsapp);
  } finally {
    initializingSessions.delete(sessionId);
  }
};

const logout = async (sessionId: number): Promise<void> => {
  await flushPendingCredsSave(sessionId);

  const wbot = sessions.get(sessionId);

  if (wbot) {
    await wbot
      .logout()
      .catch(err => logger.error({ info: "Error on logout", sessionId, err }));
  }

  await removeSession(sessionId);

  const whatsapp = await Whatsapp.findByPk(sessionId);

  if (whatsapp) {
    await whatsapp.update({
      status: "DISCONNECTED",
      qrcode: "",
      session: "",
      retries: 0
    });

    const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
    if (updatedWhatsapp) {
      getIO().emit("whatsappSession", {
        action: "update",
        session: updatedWhatsapp
      });
    }

    logger.info({ info: "Session logged out", sessionId });
  }

  await clearSessionKeys(sessionId);
};

const simulateHumanTyping = async (
  sessionId: number,
  toJid: string,
  textLength: number,
  isMedia: boolean = false
): Promise<void> => {
  try {
    const whatsapp = await Whatsapp.findByPk(sessionId, {
      attributes: ["humanDelay"]
    });
    if (whatsapp && (whatsapp as any).humanDelay === false) {
      return;
    }
    const wbot = sessions.get(sessionId);
    if (!wbot) return;

    const presenceType = isMedia ? "recording" : "composing";
    await wbot.sendPresenceUpdate(presenceType, toJid).catch(() => {});

    const baseDelay = Math.min(Math.max(textLength * 35, 750), 3000);
    const jitter = Math.floor(Math.random() * 400);
    await sleep(baseDelay + jitter);

    await wbot.sendPresenceUpdate("paused", toJid).catch(() => {});
  } catch (err) {
    logger.debug({ info: "Presence simulation skipped", sessionId, err });
  }
};

const isFatalWappError = (err: any): boolean => {
  const msg = err?.message || String(err);
  const status = (err as Boom)?.output?.statusCode;
  return (
    status === 401 ||
    status === 403 ||
    status === 428 ||
    msg.includes("not-authorized") ||
    msg.includes("banned") ||
    msg.includes("suspended")
  );
};

const handleFatalSessionError = async (sessionId: number, err: any): Promise<void> => {
  if (!isFatalWappError(err)) return;

  logger.warn({
    info: `[Fatal WhatsApp Error] Falha fatal de comunicação ou restrição na sessão ${sessionId}. Marcando como DISCONNECTED.`,
    sessionId,
    error: err?.message || err
  });

  try {
    const whatsapp = await Whatsapp.findByPk(sessionId);
    if (whatsapp && whatsapp.status !== "DISCONNECTED") {
      await whatsapp.update({ status: "DISCONNECTED", retries: 0 });
      const updatedWhatsapp = await Whatsapp.findByPk(sessionId);
      if (updatedWhatsapp) {
        const io = getIO();
        io.emit("whatsappSession", { action: "update", session: updatedWhatsapp });
        io.emit("whatsapp", { action: "update", whatsapp: updatedWhatsapp });
      }
    }
    await removeSession(sessionId);
  } catch (cleanErr) {
    logger.error({ info: "Erro ao limpar sessão após erro fatal", sessionId, err: cleanErr });
  }
};

// Auditoria (envio): estado "arquivada" que a sessão conhece no store em memória.
// true/false quando algum dos jids tem a conversa no store com `archived` definido;
// undefined quando a sessão não está ativa ou não há informação.
export const getStoreChatArchived = (
  sessionId: number,
  jids: string[]
): boolean | undefined => {
  const store = stores.get(sessionId);
  if (!store) return undefined;
  let conhecido: boolean | undefined;
  for (const raw of jids) {
    if (!raw) continue;
    const chat: any = store.chats.get(normalizeJid(raw));
    if (!chat || typeof chat.archived !== "boolean") continue;
    if (chat.archived) return true;
    conhecido = false;
  }
  return conhecido;
};

export const hasActiveSession = (sessionId: number): boolean =>
  sessions.has(sessionId);

const sendMessage = async (
  sessionId: number,
  to: string,
  body: string,
  options?: SendMessageOptions
): Promise<ProviderMessage> => {
  const wbot = getWbot(sessionId);
  const toJid = normalizeJid(to);

  await simulateHumanTyping(sessionId, toJid, body.length, false);

  const messageContent: AnyMessageContent = options?.quotedMessageId
    ? {
        text: body,
        contextInfo: {
          stanzaId: options.quotedMessageId,
          participant: options.quotedMessageFromMe ? wbot.user?.id : toJid
        }
      }
    : { text: body };

  let sentMsg: proto.WebMessageInfo | undefined;
  try {
    await conferirEnvioLid(wbot, toJid);
    sentMsg = await wbot.sendMessage(toJid, messageContent);
  } catch (sendErr) {
    await handleFatalSessionError(sessionId, sendErr);
    throw sendErr;
  }

  if (!sentMsg?.key.id) {
    throw new AppError("ERR_SENDING_WAPP_MSG");
  }

  logger.debug({
    info: "[RAW] Message sent",
    sessionId,
    to: toJid,
    key: sentMsg.key,
    messageTimestamp: sentMsg.messageTimestamp,
    status: sentMsg.status,
    rawMessage: JSON.stringify(sentMsg, null, 2)
  });

  msgCache.save(sentMsg);

  return {
    id: sentMsg.key.id,
    body,
    fromMe: true,
    hasMedia: false,
    type: "chat",
    timestamp: sentMsg.messageTimestamp
      ? Number(sentMsg.messageTimestamp)
      : Date.now(),
    from: wbot.user?.id || "",
    to,
    ack: 1
  };
};

const sendMedia = async (
  sessionId: number,
  to: string,
  media: ProviderMediaInput,
  options?: SendMediaOptions
): Promise<ProviderMessage> => {
  const wbot = getWbot(sessionId);
  const toJid = normalizeJid(to);

  await simulateHumanTyping(sessionId, toJid, 50, true);

  const mediaBuffer = media.path ? readFileSync(media.path) : media.data;
  if (!mediaBuffer) throw new AppError("ERR_NO_MEDIA_DATA");

  const contextInfo = options?.quotedMessageId
    ? { stanzaId: options.quotedMessageId, participant: toJid }
    : undefined;

  const buildPayload = () => {
    const base = {
      caption: options?.caption,
      mimetype: media.mimetype,
      contextInfo
    };

    if (media.mimetype.startsWith("image/")) {
      return {
        message: { image: mediaBuffer, ...base },
        type: "image" as MessageType
      };
    }

    if (media.mimetype.startsWith("video/")) {
      return {
        message: { video: mediaBuffer, ...base },
        type: "video" as MessageType
      };
    }

    if (media.mimetype.startsWith("audio/")) {
      const ptt = Boolean(options?.sendAudioAsVoice);
      return {
        message: {
          audio: mediaBuffer,
          mimetype: media.mimetype,
          ptt,
          contextInfo
        },
        type: ptt ? "ptt" : ("audio" as MessageType)
      };
    }

    return {
      message: {
        document: mediaBuffer,
        caption: options?.caption,
        mimetype: media.mimetype,
        fileName: media.filename,
        contextInfo
      },
      type: "document" as MessageType
    };
  };

  const { message, type } = buildPayload();

  let sent: proto.WebMessageInfo | undefined;
  try {
    await conferirEnvioLid(wbot, toJid);
    sent = await wbot.sendMessage(toJid, message);
  } catch (mediaErr) {
    await handleFatalSessionError(sessionId, mediaErr);
    throw mediaErr;
  }
  if (!sent?.key?.id) throw new AppError("ERR_SENDING_WAPP_MEDIA_MSG");

  logger.debug({
    info: "[RAW] Media sent",
    sessionId,
    to: toJid,
    mediaType: type,
    mimetype: media.mimetype,
    filename: media.filename,
    key: sent.key,
    messageTimestamp: sent.messageTimestamp,
    status: sent.status,
    rawMessage: JSON.stringify(sent, null, 2)
  });

  msgCache.save(sent);

  return {
    id: sent.key.id,
    body: options?.caption || media.filename,
    fromMe: true,
    hasMedia: true,
    type,
    timestamp: sent.messageTimestamp
      ? Number(sent.messageTimestamp)
      : Date.now(),
    from: wbot.user?.id || "",
    to,
    ack: 1
  };
};

const deleteMessage = async (
  sessionId: number,
  chatId: string,
  messageId: string,
  fromMe: boolean
): Promise<void> => {
  const wbot = getWbot(sessionId);

  const normalizedChatId = normalizeJid(chatId);

  const key = {
    remoteJid: normalizedChatId,
    id: messageId,
    fromMe
  };

  await conferirEnvioLid(wbot, normalizedChatId);
  await wbot.sendMessage(normalizedChatId, { delete: key });
};

const checkNumber = async (
  sessionId: number,
  number: string
): Promise<string> => {
  const wbot = getWbot(sessionId);

  const cleanNumber = number.replace(/\D/g, "");

  const [result] = await wbot.onWhatsApp(cleanNumber);

  if (!result?.exists) {
    throw new AppError("ERR_NUMBER_NOT_ON_WHATSAPP", 404);
  }

  // REGRA CRÍTICA: Se o WhatsApp retornou um JID LID, PRESERVAR o número original
  // e salvar o mapeamento LID→telefone real para resolução futura.
  const returnedJid = result.jid || "";
  if (returnedJid.endsWith("@lid") || isLidUser(returnedJid)) {
    const lidClean = returnedJid.split("@")[0].replace(/\D/g, "");
    if (lidClean && cleanNumber.length >= 10 && cleanNumber.length <= 13) {
      // Salvar mapeamento LID → telefone real
      saveLidMapping(returnedJid, `${cleanNumber}@s.whatsapp.net`, wbot.id || sessionId);
      logger.info({
        info: "[checkNumber] WhatsApp retornou LID, preservando número real original",
        originalNumber: cleanNumber,
        returnedLid: returnedJid,
        sessionId
      });
    }
    // Retorna o número real original ao invés do LID
    return cleanNumber;
  }

  return result.jid;
};

const getProfilePicUrl = async (
  sessionId: number,
  number: string
): Promise<string> => {
  const wbot = getWbot(sessionId);

  const jid = number.includes("@") ? number : `${number}@s.whatsapp.net`;

  try {
    const url = await wbot.profilePictureUrl(jid, "image");
    return url || "";
  } catch (err) {
    logger.debug({
      info: "Could not get profile picture",
      number,
      err
    });
    return "";
  }
};

const getContacts = async (sessionId: number): Promise<ProviderContact[]> => {
  const wbot = getWbot(sessionId);

  const contacts: ProviderContact[] = [];

  if (wbot.store?.contacts) {
    Object.values(wbot.store.contacts).forEach(contact => {
      if (contact.id && isJidUser(contact.id)) {
        contacts.push({
          id: contact.id,
          number: jidNormalizedUser(contact.id).replace("@s.whatsapp.net", ""),
          name: contact.name || contact.notify || "",
          pushname: contact.notify || "",
          isGroup: false
        });
      }
    });
  }

  return contacts;
};

const sendSeen = async (sessionId: number, chatId: string): Promise<void> => {
  const wbot = getWbot(sessionId);

  const normalizedChatId = normalizeJid(chatId);

  const lastMessages =
    wbot.store?.messages?.[normalizedChatId]?.array?.slice(-5) || [];

  if (lastMessages.length === 0) {
    return;
  }

  const keys = lastMessages
    .filter(msg => !msg.key.fromMe && msg.key.id)
    .map(msg => ({
      remoteJid: normalizedChatId,
      id: msg.key.id!,
      participant: msg.key.participant
    }));

  if (keys.length > 0) {
    await wbot.readMessages(keys);
  }
};

const fetchChatMessages = async (
  sessionId: number,
  chatId: string,
  limit = 100
): Promise<ProviderMessage[]> => {
  const wbot = getWbot(sessionId);

  const normalizedChatId = normalizeJid(chatId);

  const messagesFromStore =
    wbot.store?.messages?.[normalizedChatId]?.array || [];

  const messages = messagesFromStore.slice(-limit);

  return messages.map(msg => ({
    id: msg.key.id || "",
    body: getMessageBody(msg),
    fromMe: msg.key.fromMe || false,
    hasMedia: hasMedia(msg),
    type: mapMessageType(msg),
    timestamp: parseMessageTimestamp(msg.messageTimestamp),
    from: msg.key.participant || msg.key.remoteJid || "",
    to: normalizedChatId,
    ack: mapMessageAck(msg.status)
  }));
};


const reconcileStoredChatMessages = async (
  whatsapp: Whatsapp,
  wbot: Session,
  store: Store
): Promise<{ totalScanned: number; totalRecovered: number }> => {
  const sessionId = whatsapp.id;
  let totalScanned = 0;
  let totalRecovered = 0;

  try {
    if (!store?.messages) return { totalScanned: 0, totalRecovered: 0 };

    logger.info({
      info: `[Audit Recon] Iniciando varredura de mensagens do túnel ${whatsapp.name} (#${sessionId})`,
      sessionId
    });

    const chatJids = Object.keys(store.messages);

    for (const chatJid of chatJids) {
      if (isJidGroup(chatJid) || isJidBroadcast(chatJid) || chatJid.endsWith("@newsletter")) {
        continue;
      }

      const msgList = store.messages[chatJid]?.array || [];
      if (msgList.length === 0) continue;

      for (const msg of msgList) {
        totalScanned++;
        try {
          if (!msg.key?.id || !msg.message || !shouldHandleMessage(msg)) continue;

          const existing = await Message.findOne({
            where: {
              id: {
                [Op.in]: [
                  msg.key.id,
                  `${sessionId}_${msg.key.id}`
                ]
              }
            },
            attributes: ["id"]
          });
          if (existing) continue;

          const {
            messagePayload,
            contactPayload,
            contextPayload,
            mediaPayload
          } = await getMessageData(msg, wbot);

          const msgTs = new Date(parseMessageTimestamp(msg.messageTimestamp));

          await handleMessage(
            messagePayload,
            contactPayload,
            contextPayload,
            mediaPayload,
            true, // isHistoricalSync
            msgTs
          );

          totalRecovered++;
        } catch (msgErr) {
          logger.debug({
            info: "[Audit Recon] Erro ao recuperar mensagem faltante",
            msgId: msg.key?.id,
            err: msgErr
          });
        }
      }
    }

    logger.info({
      info: `[Audit Recon] Varredura concluída para ${whatsapp.name}: ${totalScanned} analisadas, ${totalRecovered} novas mensagens recuperadas e adicionadas à auditoria.`,
      sessionId,
      totalScanned,
      totalRecovered
    });
  } catch (err) {
    logger.error({
      info: "[Audit Recon] Erro geral na varredura",
      sessionId,
      err
    });
  }

  return { totalScanned, totalRecovered };
};

const reconcileSessionHistory = async (
  sessionId: number
): Promise<{ totalScanned: number; totalRecovered: number }> => {
  const wbot = sessions.get(sessionId);
  const store = stores.get(sessionId);
  if (!wbot || !store) {
    return { totalScanned: 0, totalRecovered: 0 };
  }
  const whatsapp = await Whatsapp.findByPk(sessionId);
  if (!whatsapp) return { totalScanned: 0, totalRecovered: 0 };

  return reconcileStoredChatMessages(whatsapp, wbot, store);
};

const reconcileAllSessionsHistory = async (): Promise<{ totalScanned: number; totalRecovered: number }> => {
  let totalScanned = 0;
  let totalRecovered = 0;

  for (const [sessionId, wbot] of sessions.entries()) {
    const store = stores.get(sessionId);
    if (!wbot || !store) continue;

    const whatsapp = await Whatsapp.findByPk(sessionId);
    if (!whatsapp || whatsapp.status !== "CONNECTED") continue;

    const res = await reconcileStoredChatMessages(whatsapp, wbot, store);
    totalScanned += res.totalScanned;
    totalRecovered += res.totalRecovered;
  }

  return { totalScanned, totalRecovered };
};

export const checkSessionLiveness = async (
  whatsappId: number
): Promise<{ healthy: boolean; status: string; reason?: string }> => {
  const wbot = sessions.get(whatsappId);
  if (!wbot) {
    return { healthy: false, status: "DISCONNECTED", reason: "NO_ACTIVE_SESSION_INSTANCE" };
  }

  const ws = wbot.ws as any;
  if (!ws) {
    return { healthy: false, status: "DISCONNECTED", reason: "NO_WEBSOCKET_INSTANCE" };
  }

  // Se o WebSocket está em processo de handshake/conexão (readyState === 0), está saudável e em progresso!
  if (ws.readyState === 0) {
    return { healthy: true, status: "OPENING", reason: "WEBSOCKET_CONNECTING" };
  }

  // Se está aberto (readyState === 1)
  if (ws.readyState === 1) {
    return { healthy: true, status: "CONNECTED" };
  }

  // readyState === 2 (CLOSING) ou 3 (CLOSED)
  return { healthy: false, status: "DISCONNECTED", reason: `WEBSOCKET_CLOSED (readyState=${ws.readyState})` };
};

const lastWatchdogReconnect = new Map<number, number>();

export const reconcileAllSessionsLiveness = async (): Promise<{
  checked: number;
  healthy: number;
  disconnected: number;
  reconnecting: number;
  details: any[];
}> => {
  const allWhatsapps = await Whatsapp.findAll();

  const details: any[] = [];
  let healthy = 0;
  let reconnecting = 0;
  const now = Date.now();

  for (const whatsapp of allWhatsapps) {
    // Aparelhos em status qrcode ou sem chaves não devem ser reiniciados pelo watchdog
    if (whatsapp.status === "qrcode") continue;
    // item 81: nem no meio de um pareamento (entre o código aceito e a reconexão do 515)
    if (isPairingInProgress(whatsapp.id)) continue;

    // Checar se possui credenciais/chaves salvas
    const hasKeys =
      (await WppKey.count({ where: { connectionId: whatsapp.id } })) > 0 ||
      Boolean(whatsapp.session && whatsapp.session.trim().length > 10);

    if (!hasKeys) continue;

    const res = await checkSessionLiveness(whatsapp.id);
    if (res.healthy) {
      healthy++;
      if (res.status === "CONNECTED" && whatsapp.status !== "CONNECTED") {
        await whatsapp.update({ status: "CONNECTED", retries: 0 });
        const io = getIO();
        const updatedWhatsapp = await Whatsapp.findByPk(whatsapp.id);
        if (updatedWhatsapp) {
          io.emit("whatsappSession", { action: "update", session: updatedWhatsapp });
          io.emit("whatsapp", { action: "update", whatsapp: updatedWhatsapp });
        }
      }
    } else {
      // Cooldown de 5 minutos por sessão para evitar tempestade de reconexão
      const lastAttempt = lastWatchdogReconnect.get(whatsapp.id) || 0;
      if (now - lastAttempt < 300000) {
        continue;
      }
      lastWatchdogReconnect.set(whatsapp.id, now);

      reconnecting++;
      logger.info({
        info: `[Liveness Watchdog] Auto-cura: agendando reconexão suave do WhatsApp #${whatsapp.id} (${whatsapp.name}). Motivo: ${res.reason}`,
        whatsappId: whatsapp.id
      });

      // Dispara a reconexão em background de forma assíncrona espaçada (sem travar o event loop)
      const delayMs = reconnecting * 2000;
      setTimeout(async () => {
        try {
          await whatsapp.update({ status: "OPENING" });
          const io = getIO();
          const updatedWhatsapp = await Whatsapp.findByPk(whatsapp.id);
          if (updatedWhatsapp) {
            io.emit("whatsappSession", { action: "update", session: updatedWhatsapp });
            io.emit("whatsapp", { action: "update", whatsapp: updatedWhatsapp });
          }

          await init(whatsapp);
        } catch (err) {
          logger.error({
            info: "[Liveness Watchdog] Erro ao auto-curar sessão",
            whatsappId: whatsapp.id,
            err
          });
        }
      }, delayMs);

      details.push({
        id: whatsapp.id,
        name: whatsapp.name,
        action: "RECONNECTING",
        reason: res.reason
      });
    }
  }

  return {
    checked: allWhatsapps.length,
    healthy,
    disconnected: 0,
    reconnecting,
    details
  };
};

let watchdogInterval: NodeJS.Timeout | null = null;

export const startLivenessWatchdog = (): void => {
  if (watchdogInterval) return;

  logger.info({
    info: "[Liveness Watchdog] Iniciando monitoramento periódico com auto-cura inteligente..."
  });

  // Aguarda 120s após o boot para que todas as conexões iniciais se completem suavemente
  setTimeout(() => {
    setSystemReady(true);
    reconcileAllSessionsLiveness().catch(err => {
      logger.error({ info: "[Liveness Watchdog] Erro na rodada inicial", err });
    });
  }, 120000);

  // Monitora e auto-cura a cada 90s mantendo todos os dispositivos online
  watchdogInterval = setInterval(async () => {
    try {
      await reconcileAllSessionsLiveness();
    } catch (err) {
      logger.error({ info: "[Liveness Watchdog] Erro na verificação periódica", err });
    }
  }, 90000);
};

export const WhaileysProvider: WhatsappProvider = {
  init,
  removeSession,
  logout,
  sendMessage,
  sendMedia,
  deleteMessage,
  checkNumber,
  getProfilePicUrl,
  getContacts,
  sendSeen,
  fetchChatMessages,
  reconcileSessionHistory,
  reconcileAllSessionsHistory,
  checkSessionLiveness,
  reconcileAllSessionsLiveness,
  startLivenessWatchdog,
  setSystemReady
};

