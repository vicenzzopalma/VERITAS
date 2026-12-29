// Rota da Marcela para @lid: a conferência dos aparelhos roda antes de cada envio. Telefone
// e grupo não passam por consulta nenhuma e seguem com o mesmo endereço e conteúdo.
import { montarInterativo } from "../../../helpers/mensagemInterativa";
import * as wa from "../../../providers/WhatsApp/Implementations/whaileys";
import { send } from "../../../controllers/MarcelaController";

const LID = "123456789012345";
const JID_LID = `${LID}@lid`;
const FONE = "554799990000";
const GRUPO = "120363000000000000@g.us";
const MEU_FONE = "554799991111";
const MEU_LID = "200000000000009";

const BOTOES = {
  tipo: "botoes",
  texto: "Como posso ajudar?",
  opcoes: [{ id: "pagar", titulo: "Quero pagar" }]
};
const LISTA = {
  tipo: "lista",
  texto: "Escolha uma opção.",
  botao: "Ver opções",
  secoes: [{ titulo: "Opções", opcoes: [{ id: "pix", titulo: "Receber o PIX" }] }]
};
const PEDIDOS: [string, any][] = [
  ["texto", { tipo: "texto", texto: "oi" }],
  ["documento", { tipo: "documento", base64: "eA==", nome_arquivo: "a.pdf" }],
  ["reagir", { tipo: "reagir", emoji: "👍", mensagem_id: "M1" }],
  ["botoes", BOTOES],
  ["lista", LISTA]
];

const conteudo = (pedido: any, jid: string): any =>
  ({
    texto: { text: "oi" },
    documento: {
      document: Buffer.from("x"),
      mimetype: "application/pdf",
      fileName: "a.pdf",
      caption: undefined
    },
    reagir: {
      react: {
        text: "👍",
        key: { remoteJid: jid, id: "M1", fromMe: false, participant: undefined }
      }
    },
    botoes: montarInterativo(BOTOES as any),
    lista: montarInterativo(LISTA as any)
  }[pedido.tipo as string]);

describe("rota da Marcela para contato só com LID", () => {
  const envOriginal = { ...process.env };
  let getWbot: jest.SpyInstance;
  let ordem: string[];
  let aparelhos: any[];
  let wbot: any;

  const enviar = async (body: any): Promise<any> => {
    const res: any = { statusCode: 200 };
    res.status = (c: number) => {
      res.statusCode = c;
      return res;
    };
    res.json = (b: any) => {
      res.body = b;
      return res;
    };
    await send({ body } as any, res);
    return res;
  };

  beforeEach(() => {
    process.env.MARCELA_WHATSAPP_ID = "22";
    ordem = [];
    // Modo misto: um aparelho nosso volta da consulta sem LID.
    aparelhos = [
      { user: MEU_FONE, device: 5 },
      { user: LID, device: 0, lid: LID, isLid: true }
    ];
    wbot = {
      user: { id: `${MEU_FONE}:5@s.whatsapp.net`, lid: `${MEU_LID}:5@lid` },
      sendPresenceUpdate: jest.fn(),
      getUSyncDevices: jest.fn(async () => {
        ordem.push("conferencia");
        return aparelhos;
      }),
      sendMessage: jest.fn(async () => {
        ordem.push("envio");
        return { key: { id: "ENV1" } };
      })
    };
    getWbot = jest.spyOn(wa, "getWbot").mockReturnValue(wbot);
  });
  afterEach(() => {
    getWbot.mockRestore();
    process.env = { ...envOriginal };
  });

  it.each(PEDIDOS)("%s: confere os aparelhos e envia uma vez", async (_n, pedido) => {
    const res = await enviar({ ...pedido, numero: JID_LID });
    expect(res.body).toEqual({ ok: true, mensagem_id: "ENV1" });
    expect(ordem).toEqual(["conferencia", "envio"]);
    expect(wbot.getUSyncDevices.mock.calls[0][0]).toEqual([wbot.user.id, JID_LID]);
    // O nosso aparelho recebe o LID da conta: a biblioteca passa a cifrar tudo para LID.
    expect(aparelhos[0]).toMatchObject({ lid: MEU_LID, isLid: true });
    expect(wbot.sendMessage).toHaveBeenCalledWith(
      JID_LID,
      conteudo(pedido, JID_LID),
      undefined
    );
  });

  it.each(PEDIDOS)("%s: contato sem aparelho não sai como enviado", async (_n, pedido) => {
    aparelhos = [{ user: MEU_FONE, device: 5 }];
    const res = await enviar({ ...pedido, numero: JID_LID });
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ ok: false, erro: "ERR_LID_SEM_APARELHO" });
    expect(wbot.sendMessage).not.toHaveBeenCalled();
  });

  it("conta sem LID próprio recusa em vez de errar o destino", async () => {
    delete wbot.user.lid;
    const res = await enviar({ tipo: "texto", texto: "oi", numero: JID_LID });
    expect(res.body).toEqual({ ok: false, erro: "ERR_LID_NAO_SUPORTADO" });
    expect(wbot.sendMessage).not.toHaveBeenCalled();
  });

  it.each(PEDIDOS)("%s: telefone e grupo seguem iguais, sem consulta", async (_n, pedido) => {
    // Nem LID na conta nem aparelho do contato: nada disso pode barrar telefone ou grupo.
    delete wbot.user.lid;
    aparelhos = [];
    const destinos = [
      [FONE, `${FONE}@s.whatsapp.net`],
      [`${FONE}@s.whatsapp.net`, `${FONE}@s.whatsapp.net`],
      [GRUPO, GRUPO]
    ];
    for (const [numero, jid] of destinos) {
      const res = await enviar({ ...pedido, numero });
      expect(res.body).toEqual({ ok: true, mensagem_id: "ENV1" });
      expect(wbot.sendMessage).toHaveBeenLastCalledWith(
        jid,
        conteudo(pedido, jid),
        undefined
      );
    }
    expect(wbot.sendMessage).toHaveBeenCalledTimes(3);
    expect(wbot.getUSyncDevices).not.toHaveBeenCalled();
  });
});
