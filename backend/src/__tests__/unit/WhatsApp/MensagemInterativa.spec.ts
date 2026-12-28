/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Botões e lista: rota da Marcela, texto na tela e leitura da opção tocada.
// A gravação roda de verdade num SQLite em memória.
jest.mock("../../../config/database", () => ({
  define: { charset: "utf8mb4", collate: "utf8mb4_bin" },
  dialect: "sqlite",
  storage: ":memory:",
  logging: false
}));
jest.mock("../../../libs/socket", () => {
  const room: any = { to: () => room, emit: () => undefined };
  return { getIO: () => room };
});

import { generateWAMessage, proto } from "whaileys";

import {
  dadosInterativos,
  lerResposta,
  montarInterativo,
  textoDaEnviada,
  validarInterativo
} from "../../../helpers/mensagemInterativa";
import * as wa from "../../../providers/WhatsApp/Implementations/whaileys";
import { send } from "../../../controllers/MarcelaController";
import { handleMessage } from "../../../handlers/handleWhatsappEvents";
import sequelize from "../../../database";
import Message from "../../../models/Message";
import MessageInteraction from "../../../models/MessageInteraction";
import Whatsapp from "../../../models/Whatsapp";

const { historyHelpers } = wa;
const NUM = "5547900001111";
const JID = `${NUM}@s.whatsapp.net`;

const BOTOES = {
  tipo: "botoes",
  texto: "Como posso te ajudar?",
  rodape: "Realess",
  opcoes: [
    { id: "pagar", titulo: "Quero pagar" },
    { id: "ja_paguei", titulo: "Já paguei" },
    { id: "atendente", titulo: "Falar com atendente" }
  ]
};
const LISTA = {
  tipo: "lista",
  texto: "Se preferir, escolha uma opção na lista.",
  botao: "Ver opções",
  secoes: [
    {
      titulo: "Opções",
      opcoes: [
        { id: "pix", titulo: "Receber o PIX", descricao: "na hora" },
        { id: "boleto", titulo: "Receber o boleto" }
      ]
    }
  ]
};

const mensagem = (message: any, fromMe = false, id = "ABC") => ({
  key: { id, remoteJid: JID, fromMe },
  messageTimestamp: 1797000000,
  message
});

// Passa pelo formato binário, como chega do WhatsApp.
const doFio = (message: any) =>
  proto.Message.decode(
    proto.Message.encode(proto.Message.fromObject(message)).finish()
  );

const respostaLista = (extra: any = {}) => ({
  interactiveResponseMessage: {
    body: { text: "Receber o PIX\nna hora" },
    nativeFlowResponseMessage: {
      name: "menu_options",
      paramsJson: JSON.stringify({ id: "pix", description: "na hora" }),
      version: 3
    },
    ...extra
  }
});

describe("validação do pedido", () => {
  it("aceita botões e lista válidos", () => {
    expect(validarInterativo(BOTOES)).toBeNull();
    expect(validarInterativo(LISTA)).toBeNull();
  });

  it.each([
    [{ ...BOTOES, texto: " " }],
    [{ ...BOTOES, opcoes: [] }],
    [{ ...BOTOES, opcoes: "x" as any }],
    [{ ...BOTOES, opcoes: [...BOTOES.opcoes, { id: "4", titulo: "4" }] }],
    [{ ...BOTOES, opcoes: [{ id: "", titulo: "a" }] }],
    [{ ...BOTOES, opcoes: [null as any] }],
    [{ ...BOTOES, opcoes: [BOTOES.opcoes[0], BOTOES.opcoes[0]] }],
    [{ ...LISTA, botao: undefined }],
    [{ ...LISTA, secoes: [] }],
    [{ ...LISTA, secoes: [{ titulo: "x", opcoes: [] }] }],
    [{ ...LISTA, secoes: [LISTA.secoes[0], LISTA.secoes[0]] }],
    [
      {
        ...LISTA,
        secoes: [
          {
            opcoes: Array.from({ length: 11 }, (_, i) => ({
              id: `${i}`,
              titulo: `${i}`
            }))
          }
        ]
      }
    ]
  ])("recusa pedido inválido %#", pedido => {
    expect(validarInterativo(pedido as any)).toEqual(expect.any(String));
  });
});

describe("envio pela rota", () => {
  const envOriginal = { ...process.env };
  const wbot = {
    sendPresenceUpdate: jest.fn(),
    sendMessage: jest.fn()
  };
  let getWbot: jest.SpyInstance;

  const enviar = async (body: any) => {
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
    process.env.MARCELA_INSTANCE = "veritas2";
    process.env.MARCELA_CONEXOES_EXTRAS = '{"135":"veritas4406"}';
    wbot.sendMessage.mockResolvedValue({ key: { id: "ENV1" } });
    getWbot = jest.spyOn(wa, "getWbot").mockReturnValue(wbot as any);
  });
  afterEach(() => {
    getWbot.mockRestore();
    process.env = { ...envOriginal };
  });

  it("botões saem uma vez, pela conexão da instância", async () => {
    const res = await enviar({
      ...BOTOES,
      numero: NUM,
      instancia: "veritas4406"
    });
    expect(res.body).toEqual({ ok: true, mensagem_id: "ENV1" });
    expect(getWbot).toHaveBeenCalledWith(135);
    expect(wbot.sendMessage).toHaveBeenCalledTimes(1);
    const [jid, content] = wbot.sendMessage.mock.calls[0];
    expect(jid).toBe(JID);
    expect(content).toEqual(montarInterativo(BOTOES));
  });

  it("pedido inválido e instância desconhecida não enviam nada", async () => {
    expect(
      (await enviar({ ...BOTOES, opcoes: [], numero: NUM })).statusCode
    ).toBe(400);
    expect(
      (await enviar({ ...LISTA, numero: NUM, instancia: "outra" })).statusCode
    ).toBe(400);
    expect(wbot.sendMessage).not.toHaveBeenCalled();
  });

  it("texto, documento e reagir seguem iguais", async () => {
    await enviar({ tipo: "texto", texto: "oi", numero: NUM });
    expect(wbot.sendMessage).toHaveBeenLastCalledWith(
      JID,
      { text: "oi" },
      undefined
    );
    await enviar({
      tipo: "documento",
      base64: "eA==",
      nome_arquivo: "a.pdf",
      numero: NUM
    });
    expect(wbot.sendMessage.mock.calls[1][1]).toEqual({
      document: Buffer.from("x"),
      mimetype: "application/pdf",
      fileName: "a.pdf",
      caption: undefined
    });
    await enviar({
      tipo: "reagir",
      emoji: "👍",
      mensagem_id: "M1",
      numero: NUM
    });
    expect(wbot.sendMessage.mock.calls[2][1].react.text).toBe("👍");
  });

  it("a whaileys monta native flow e mantém tudo no formato binário", async () => {
    const gerada = await generateWAMessage(JID, montarInterativo(LISTA), {
      userJid: JID,
      upload: jest.fn()
    } as any);
    const lida = doFio(gerada.message);
    expect(lida.interactiveMessage?.nativeFlowMessage?.buttons).toHaveLength(1);
    expect(dadosInterativos(lida)).toEqual({
      tipo: "lista",
      opcoes: [
        { id: "pix", titulo: "Receber o PIX", descricao: "na hora" },
        { id: "boleto", titulo: "Receber o boleto", descricao: undefined }
      ]
    });
  });
});

describe("texto do enviado na tela", () => {
  it("botões e lista ficam legíveis", () => {
    expect(textoDaEnviada(montarInterativo(BOTOES))).toBe(
      "Como posso te ajudar?\n\nRealess\n\n[Botões]\n• Quero pagar\n• Já paguei\n• Falar com atendente"
    );
    expect(textoDaEnviada(montarInterativo(LISTA))).toBe(
      "Se preferir, escolha uma opção na lista.\n\n[Lista: Ver opções]\nOpções:\n• Receber o PIX (na hora)\n• Receber o boleto"
    );
  });

  it("grava o enviado por nós e ignora o recebido de empresas", () => {
    const m = montarInterativo(BOTOES);
    expect(historyHelpers.shouldHandleMessage(mensagem(m, true) as any)).toBe(
      true
    );
    expect(historyHelpers.shouldHandleMessage(mensagem(m, false) as any)).toBe(
      false
    );
  });
});

describe("opção tocada", () => {
  it.each([
    [
      "interactiveResponseMessage",
      {
        interactiveResponseMessage: {
          body: { text: "Quero pagar" },
          nativeFlowResponseMessage: {
            name: "quick_reply",
            paramsJson: '{"id":"pagar"}'
          }
        }
      }
    ],
    [
      "buttonsResponseMessage",
      {
        buttonsResponseMessage: {
          selectedButtonId: "pagar",
          selectedDisplayText: "Quero pagar"
        }
      }
    ],
    [
      "listResponseMessage",
      {
        listResponseMessage: {
          title: "Quero pagar",
          singleSelectReply: { selectedRowId: "pagar" }
        }
      }
    ],
    [
      "templateButtonReplyMessage",
      {
        templateButtonReplyMessage: {
          selectedId: "pagar",
          selectedDisplayText: "Quero pagar"
        }
      }
    ]
  ])("%s vira título + id, também em conversa temporária", (_n, conteudo) => {
    [conteudo, { ephemeralMessage: { message: conteudo } }].forEach(c => {
      const msg = mensagem(doFio(c)) as any;
      expect(historyHelpers.shouldHandleMessage(msg)).toBe(true);
      const p = historyHelpers.convertToMessagePayload(msg);
      expect(p.body).toBe("Quero pagar");
      expect(p.type).toBe("chat");
      expect(p.interativo).toEqual({
        tipo: "resposta",
        opcaoId: "pagar",
        opcaoTitulo: "Quero pagar"
      });
    });
  });

  it("lista: usa o título da mensagem citada, sem a descrição", () => {
    const msg = mensagem(
      doFio(
        respostaLista({
          contextInfo: {
            stanzaId: "ENV1",
            quotedMessage: montarInterativo(LISTA)
          }
        })
      )
    ) as any;
    const p = historyHelpers.convertToMessagePayload(msg);
    expect(p.body).toBe("Receber o PIX");
    expect(p.quotedMsgId).toBe("ENV1");
  });

  it("sem título cai no id; sem nada não grava mensagem vazia", () => {
    expect(
      lerResposta({ buttonsResponseMessage: { selectedButtonId: "pagar" } })
    ).toEqual({ id: "pagar", titulo: "pagar" });
    const vazia = {
      interactiveResponseMessage: {
        nativeFlowResponseMessage: { paramsJson: "{quebrado" }
      }
    };
    expect(lerResposta(vazia)).toBeNull();
    expect(historyHelpers.shouldHandleMessage(mensagem(vazia) as any)).toBe(
      false
    );
  });

  it("mensagem comum não ganha dados de botão", () => {
    const p = historyHelpers.convertToMessagePayload(
      mensagem({ conversation: "oi" }) as any
    );
    expect(p.body).toBe("oi");
    expect(p.interativo).toBeUndefined();
  });
});

describe("gravação no banco", () => {
  beforeAll(async () => {
    await sequelize.sync();
    await Whatsapp.create({
      id: 135,
      name: "TESTE",
      status: "CONNECTED"
    } as any);
  });
  afterAll(() => sequelize.close());

  const gravar = (msg: any) =>
    handleMessage(
      historyHelpers.convertToMessagePayload(msg),
      { name: "Teste", number: NUM, isGroup: false },
      { whatsappId: 135, unreadMessages: 0 }
    );

  it("guarda corpo legível e, à parte, opções e id escolhido", async () => {
    await gravar(mensagem(montarInterativo(LISTA), true, "ENV1"));
    await gravar(
      mensagem(
        respostaLista({
          contextInfo: {
            stanzaId: "ENV1",
            quotedMessage: montarInterativo(LISTA)
          }
        }),
        false,
        "RESP1"
      )
    );
    await gravar(mensagem({ conversation: "oi" }, false, "COMUM"));

    const resposta = await Message.findByPk("RESP1");
    expect(resposta?.body).toBe("Receber o PIX");
    expect(resposta?.fromMe).toBe(false);
    expect(resposta?.quotedMsgId).toBe("ENV1");
    expect((await Message.findByPk("ENV1"))?.body).toContain("• Receber o PIX");

    const tocada = await MessageInteraction.findByPk("RESP1");
    expect(tocada?.tipo).toBe("resposta");
    expect(tocada?.opcaoId).toBe("pix");
    expect(tocada?.opcaoTitulo).toBe("Receber o PIX");
    const enviada = await MessageInteraction.findByPk("ENV1");
    expect(enviada?.tipo).toBe("lista");
    expect(JSON.parse(enviada?.dataJson || "[]")).toHaveLength(2);
    expect(await MessageInteraction.count()).toBe(2);
  });

  it("reentrega da mesma mensagem não duplica", async () => {
    await gravar(mensagem(respostaLista(), false, "RESP1"));
    expect(await MessageInteraction.count()).toBe(2);
  });

  it("migration é idempotente e volta sem tocar em Messages", async () => {
    const m = require("../../../database/migrations/20261222120000-create-message-interactions");
    const qi = sequelize.getQueryInterface();
    await m.up(qi);
    await m.down(qi);
    expect(await qi.showAllTables()).not.toContain("MessageInteractions");
    // Sem a tabela a mensagem ainda é gravada.
    await gravar(mensagem(respostaLista(), false, "RESP2"));
    expect(await Message.findByPk("RESP2")).not.toBeNull();
    await m.up(qi);
    expect(await qi.showAllTables()).toContain("MessageInteractions");
  });
});
