import { deflateSync } from "zlib";
import { proto } from "whaileys";
import {
  ladosDaChave,
  paresDaAcao,
  paresDoHistorico,
  paresDoNo
} from "../../../helpers/lidPares";

// Números fictícios (DDD 00 não existe).
const LID = "100000000000001@lid";
const LID_CURTO = "10000000001@lid";
const TEL = "5500900000001@s.whatsapp.net";
const EU_LID = "200000000000002@lid";
const EU_TEL = "5500900000002@s.whatsapp.net";
const par = (lid = LID, telefone = TEL) => ({ lid, telefone });

describe("paresDoNo", () => {
  it("mensagem recebida: remetente nos dois sentidos, sem o aparelho", () => {
    const no = (attrs: any) => ({ tag: "message", attrs });
    expect(paresDoNo(no({ from: LID, sender_pn: TEL }))).toEqual([par()]);
    expect(
      paresDoNo(no({ from: TEL.replace("@", ":12@"), sender_lid: LID }))
    ).toEqual([par()]);
    expect(paresDoNo(no({ from: LID_CURTO, sender_pn: TEL }))).toEqual([
      par(LID_CURTO)
    ]);
  });

  it("mensagem nossa: destinatário em recipient_pn, que a whaileys 6.5.1 ignora", () => {
    expect(
      paresDoNo({
        tag: "message",
        attrs: { from: EU_LID, recipient: LID, recipient_pn: TEL }
      })
    ).toEqual([par()]);
  });

  it("não cruza papéis: remetente e destinatário nunca formam par entre si", () => {
    expect(
      paresDoNo({
        tag: "message",
        attrs: { from: EU_LID, sender_pn: EU_TEL, recipient: LID }
      })
    ).toEqual([par(EU_LID, EU_TEL)]);
    expect(
      paresDoNo({ tag: "message", attrs: { from: EU_TEL, recipient: LID } })
    ).toEqual([]);
  });

  it("grupo, usync do envio, pn_jid revelado e chamada", () => {
    const iq = (content: any) => ({ tag: "iq", attrs: {}, content: [content] });
    const usync = (user: any) =>
      iq({
        tag: "usync",
        attrs: {},
        content: [{ tag: "list", attrs: {}, content: [user] }]
      });
    expect(
      paresDoNo(
        iq({
          tag: "group",
          attrs: {},
          content: [
            { tag: "participant", attrs: { jid: LID, phone_number: TEL } },
            { tag: "participant", attrs: { jid: EU_TEL, lid: EU_LID } },
            { tag: "participant", attrs: { jid: LID_CURTO } }
          ]
        })
      )
    ).toEqual([par(), par(EU_LID, EU_TEL)]);
    expect(
      paresDoNo(
        usync({
          tag: "user",
          attrs: { jid: TEL },
          content: [{ tag: "lid", attrs: { val: LID } }]
        })
      )
    ).toEqual([par()]);
    expect(
      paresDoNo(usync({ tag: "user", attrs: { jid: LID, pn_jid: TEL } }))
    ).toEqual([par()]);
    // sem pn_jid o servidor só ecoa o LID: não há par
    expect(
      paresDoNo(
        usync({
          tag: "user",
          attrs: { jid: LID_CURTO },
          content: [{ tag: "lid", attrs: { val: LID_CURTO } }]
        })
      )
    ).toEqual([]);
    expect(
      paresDoNo({
        tag: "call",
        attrs: { from: LID },
        content: [
          { tag: "offer", attrs: { "call-creator": LID, caller_pn: TEL } }
        ]
      })
    ).toEqual([par()]);
  });

  it("nó vazio, binário ou sem atributos não quebra", () => {
    [undefined, null, {}, Buffer.from("x"), { tag: "iq", content: "x" }].forEach(
      no => expect(paresDoNo(no)).toEqual([])
    );
  });
});

describe("ladosDaChave", () => {
  it("mensagem nossa: o contato é o destinatário, não a própria conta", () => {
    expect(
      ladosDaChave({
        fromMe: true,
        remoteJid: LID,
        senderLid: EU_LID,
        senderPn: EU_TEL,
        recipientLid: LID,
        recipientPn: TEL
      })
    ).toEqual(par());
    expect(
      ladosDaChave({ fromMe: true, remoteJid: LID, senderPn: EU_TEL })
    ).toEqual({ lid: LID, telefone: undefined });
  });

  it("recebida usa o remetente e grupo usa o participante", () => {
    expect(
      ladosDaChave({ remoteJid: LID, senderLid: LID, senderPn: TEL })
    ).toEqual(par());
    expect(
      ladosDaChave({
        remoteJid: "120363000000000001@g.us",
        participantLid: LID,
        participantPn: TEL
      })
    ).toEqual(par());
  });

  it("chave real da whaileys 6.5.1", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { decodeMessageStanza } = require("whaileys/lib/Utils/decode-wa-message");
    const auth = { creds: { me: { id: EU_TEL, lid: EU_LID } } };
    const chave = (attrs: any) =>
      decodeMessageStanza({ tag: "message", attrs: { id: "A", t: "1", ...attrs } }, auth)
        .fullMessage.key;
    expect(ladosDaChave(chave({ from: LID, sender_pn: TEL }))).toEqual(par());
    expect(
      ladosDaChave(
        chave({ from: EU_LID, recipient: LID, peer_recipient_pn: TEL })
      )
    ).toEqual(par());
    // recipient_pn: a chave perde o telefone, só o nó bruto tem
    expect(
      ladosDaChave(chave({ from: EU_LID, recipient: LID, recipient_pn: TEL }))
    ).toEqual({ lid: LID, telefone: undefined });
  });
});

describe("histórico e contatos do celular", () => {
  const historico = {
    syncType: proto.HistorySync.HistorySyncType.RECENT,
    phoneNumberToLidMappings: [{ lidJid: LID, pnJid: TEL }],
    conversations: [
      { id: "100000000000003@lid", pnJid: "5500900000003@s.whatsapp.net" },
      { id: "5500900000004@s.whatsapp.net", lidJid: "100000000000004@lid" },
      {
        id: "100000000000005@lid",
        messages: [
          {
            message: {
              key: { fromMe: true, id: "A", remoteJid: "100000000000005@lid" },
              userReceipt: [{ userJid: "5500900000005@s.whatsapp.net" }]
            }
          }
        ]
      },
      { id: "100000000000006@lid" }
    ]
  };
  const esperados = [1, 3, 4, 5].map(n =>
    par(`10000000000000${n}@lid`, `550090000000${n}@s.whatsapp.net`)
  );

  it("lista pronta, conversa com pnJid ou lidJid e recibo da enviada", () => {
    expect(paresDoHistorico(historico)).toEqual(esperados);
  });

  it("a whaileys 6.5.1 descarta a lista de pares ao processar o histórico", async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const lib = require("whaileys/lib/Utils/history");
    const inline = deflateSync(
      proto.HistorySync.encode(proto.HistorySync.fromObject(historico)).finish()
    );
    const dados = await lib.downloadAndProcessHistorySyncNotification(
      { initialHistBootstrapInlinePayload: inline },
      {}
    );
    expect(Object.keys(dados).sort()).toEqual(
      ["chats", "contacts", "messages", "progress", "syncType"].sort()
    );
  });

  it("contactAction e pnForLidChatAction", () => {
    const acao = (index: string[], value: any) => ({
      index: Buffer.from(JSON.stringify(index)),
      value
    });
    expect(
      paresDaAcao(acao(["contact", TEL], { contactAction: { lidJid: LID } }))
    ).toEqual([par()]);
    expect(
      paresDaAcao(
        acao(["pnForLidChat", LID], { pnForLidChatAction: { pnJid: TEL } })
      )
    ).toEqual([par()]);
    expect(paresDaAcao(acao(["contact", TEL], { contactAction: {} }))).toEqual(
      []
    );
    expect(paresDaAcao({ index: Buffer.from("x"), value: { contactAction: {} } })).toEqual([]);
    expect(paresDaAcao(acao(["mute", TEL], { muteAction: {} }))).toEqual([]);
  });
});
