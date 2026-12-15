/**
 * Desembrulha o conteúdo de uma mensagem do WhatsApp até chegar no tipo real.
 *
 * Com mensagens temporárias ligadas (24 h, 7 dias, 90 dias) o WhatsApp manda o
 * conteúdo dentro de `ephemeralMessage.message`. Visualização única, documento
 * com legenda, mensagem enviada por outro aparelho da conta e edições usam
 * embrulhos parecidos, que podem vir aninhados (ex.: ephemeral > viewOnce).
 * Sem desembrulhar, `getContentType` devolve "ephemeralMessage", o filtro de
 * tipos descarta a mensagem e ela nunca chega ao banco.
 *
 * O `normalizeMessageContent` da whaileys 6.5.1 só desce um nível (e não trata
 * `deviceSentMessage`), por isso o laço aqui.
 */

const WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "deviceSentMessage",
  "editedMessage",
  "lottieStickerMessage",
  "associatedChildMessage",
  "groupMentionedMessage",
  "botInvokeMessage"
];

const MAX_DEPTH = 8;

export const unwrapMessageContent = <T = any>(content: T): T => {
  let current: any = content;
  for (let depth = 0; depth < MAX_DEPTH && current; depth += 1) {
    const node = current;
    const wrapper = WRAPPERS.find(k => node[k]?.message);
    if (!wrapper) break;
    current = node[wrapper].message;
  }
  return current;
};

/** Devolve a mensagem com `message` desembrulhado, sem alterar a original. */
export const unwrapWAMessage = <T extends { message?: any }>(msg: T): T => {
  if (!msg || !msg.message) return msg;
  const content = unwrapMessageContent(msg.message);
  if (content === msg.message) return msg;
  return { ...msg, message: content };
};

/** true quando a mensagem veio dentro de um embrulho de mensagem temporária. */
export const isEphemeralWrapped = (
  msg: { message?: any } | undefined
): boolean => Boolean(msg?.message?.ephemeralMessage?.message);
