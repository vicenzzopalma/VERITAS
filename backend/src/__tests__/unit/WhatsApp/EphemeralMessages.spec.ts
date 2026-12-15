import {
  isEphemeralWrapped,
  unwrapMessageContent,
  unwrapWAMessage
} from "../../../helpers/unwrapMessageContent";
import { historyHelpers } from "../../../providers/WhatsApp/Implementations/whaileys";
import { selectHistoryMessages } from "../../../services/WbotServices/HistoryRecoveryService";

const JID = "553899635034@s.whatsapp.net";

const received = (message: any, id = "ABC123") => ({
  key: { id, remoteJid: JID, fromMe: false },
  messageTimestamp: 1797000000,
  message
});

const expiration = { messageContextInfo: { deviceListMetadataVersion: 2 } };

describe("mensagens temporárias (ephemeralMessage)", () => {
  it("desembrulha ephemeralMessage, viewOnce e aninhados", () => {
    expect(
      unwrapMessageContent({
        ephemeralMessage: { message: { conversation: "oi" } }
      })
    ).toEqual({ conversation: "oi" });
    expect(
      unwrapMessageContent({
        ephemeralMessage: {
          message: {
            viewOnceMessageV2: { message: { imageMessage: { caption: "x" } } }
          }
        }
      })
    ).toEqual({ imageMessage: { caption: "x" } });
    expect(
      unwrapMessageContent({
        deviceSentMessage: {
          message: {
            ephemeralMessage: { message: { conversation: "do celular" } }
          }
        }
      })
    ).toEqual({ conversation: "do celular" });
    expect(
      unwrapMessageContent({
        ephemeralMessage: {
          message: {
            documentWithCaptionMessage: {
              message: {
                documentMessage: {
                  caption: "boleto",
                  mimetype: "application/pdf"
                }
              }
            }
          }
        }
      })
    ).toEqual({
      documentMessage: { caption: "boleto", mimetype: "application/pdf" }
    });
  });

  it("não mexe em mensagem comum nem altera a original", () => {
    const plain = received({ conversation: "oi" });
    expect(unwrapWAMessage(plain)).toBe(plain);
    const wrapped = received({
      ephemeralMessage: { message: { conversation: "oi" } }
    });
    const out = unwrapWAMessage(wrapped);
    expect(out.message).toEqual({ conversation: "oi" });
    expect(wrapped.message).toEqual({
      ephemeralMessage: { message: { conversation: "oi" } }
    });
    expect(isEphemeralWrapped(wrapped)).toBe(true);
    expect(isEphemeralWrapped(plain)).toBe(false);
  });

  it("recebida em conversa temporária é aceita e vira texto com corpo", () => {
    const msg: any = received({
      ...expiration,
      ephemeralMessage: {
        message: {
          extendedTextMessage: {
            text: "já paguei",
            contextInfo: { expiration: 604800, stanzaId: "Q1" }
          }
        }
      }
    });
    expect(historyHelpers.shouldHandleMessage(msg)).toBe(true);
    const payload = historyHelpers.convertToMessagePayload(msg);
    expect(payload.body).toBe("já paguei");
    expect(payload.type).toBe("chat");
    expect(payload.fromMe).toBe(false);
    expect(payload.quotedMsgId).toBe("Q1");
  });

  it("mídia em conversa temporária é reconhecida como mídia", () => {
    const audio: any = received({
      ephemeralMessage: {
        message: { audioMessage: { ptt: true, mimetype: "audio/ogg" } }
      }
    });
    expect(historyHelpers.shouldHandleMessage(audio)).toBe(true);
    expect(historyHelpers.hasMedia(audio)).toBe(true);
    expect(historyHelpers.convertToMessagePayload(audio).type).toBe("ptt");

    const img: any = received({
      ephemeralMessage: {
        message: {
          viewOnceMessageV2: {
            message: { imageMessage: { caption: "comprovante" } }
          }
        }
      }
    });
    expect(historyHelpers.shouldHandleMessage(img)).toBe(true);
    const p = historyHelpers.convertToMessagePayload(img);
    expect(p.type).toBe("image");
    expect(p.body).toBe("comprovante");
    expect(p.hasMedia).toBe(true);
  });

  it("aviso de mudança do temporizador (protocolMessage) segue ignorado", () => {
    const setting: any = received({
      protocolMessage: { type: 3, ephemeralExpiration: 86400 }
    });
    expect(historyHelpers.shouldHandleMessage(setting)).toBe(false);
  });

  it("histórico e recuperação aceitam mensagens temporárias", () => {
    const msgs = [
      received(
        { ephemeralMessage: { message: { conversation: "resposta" } } },
        "E1"
      ),
      received({ conversation: "normal" }, "N1")
    ];
    const r = selectHistoryMessages(
      msgs,
      [JID],
      0,
      Date.now() * 2,
      historyHelpers
    );
    expect(r.inWindow.map((m: any) => m.key.id)).toEqual(["E1", "N1"]);
    expect(r.ignoredType).toBe(0);
  });

  it("recuperação funciona mesmo com helpers antigos (sem desembrulho)", () => {
    const oldHelpers = {
      shouldHandleMessage: (m: any) => Boolean(m.message?.conversation),
      parseMessageTimestamp: (ts: any) => Number(ts) * 1000
    };
    const msgs = [
      received(
        { ephemeralMessage: { message: { conversation: "resposta" } } },
        "E1"
      )
    ];
    const r = selectHistoryMessages(msgs, [JID], 0, Date.now() * 2, oldHelpers);
    expect(r.inWindow).toHaveLength(1);
    expect(r.inWindow[0].message).toEqual({ conversation: "resposta" });
  });
});
