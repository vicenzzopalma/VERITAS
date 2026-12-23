import { proto } from "whaileys";

import { unwrapMessageContent } from "./unwrapMessageContent";

// Botões e lista do WhatsApp (native flow): validação do pedido, montagem do
// envio, texto legível para as telas e leitura da opção tocada pela pessoa.

export interface Opcao {
  id: string;
  titulo: string;
  descricao?: string;
}

export interface Secao {
  titulo?: string;
  opcoes: Opcao[];
}

export interface PedidoInterativo {
  tipo?: string;
  texto?: string;
  rodape?: string;
  opcoes?: Opcao[];
  botao?: string;
  secoes?: Secao[];
}

/** O que fica guardado em MessageInteractions, junto da mensagem. */
export interface DadosInterativos {
  tipo: "botoes" | "lista" | "resposta";
  opcaoId?: string;
  opcaoTitulo?: string;
  opcoes?: Opcao[];
}

export const MAX_BOTOES = 3;
export const MAX_OPCOES_LISTA = 10;

const preenchido = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";

const textoOpcional = (v: unknown): boolean =>
  v === undefined || v === null || typeof v === "string";

const erroOpcoes = (opcoes: Opcao[]): string | null => {
  if (!opcoes.every(o => o && preenchido(o.id) && preenchido(o.titulo))) {
    return "toda opção precisa de id e titulo";
  }
  if (!opcoes.every(o => textoOpcional(o.descricao))) {
    return "descricao deve ser texto";
  }
  if (new Set(opcoes.map(o => o.id)).size !== opcoes.length) {
    return "ids de opção repetidos";
  }
  return null;
};

export const validarInterativo = (p: PedidoInterativo): string | null => {
  if (!preenchido(p.texto)) return "texto obrigatório";
  if (!textoOpcional(p.rodape)) return "rodape deve ser texto";

  if (p.tipo === "botoes") {
    if (
      !Array.isArray(p.opcoes) ||
      p.opcoes.length < 1 ||
      p.opcoes.length > MAX_BOTOES
    ) {
      return `opcoes deve ter de 1 a ${MAX_BOTOES} itens`;
    }
    return erroOpcoes(p.opcoes);
  }

  if (!preenchido(p.botao)) return "botao obrigatório";
  if (!Array.isArray(p.secoes) || p.secoes.length < 1) {
    return "secoes obrigatórias";
  }
  if (
    !p.secoes.every(s => s && Array.isArray(s.opcoes) && s.opcoes.length > 0)
  ) {
    return "toda seção precisa de opcoes";
  }
  if (!p.secoes.every(s => textoOpcional(s.titulo))) {
    return "titulo da seção deve ser texto";
  }
  if (p.secoes.length > 1 && !p.secoes.every(s => preenchido(s.titulo))) {
    return "com mais de uma seção, toda seção precisa de titulo";
  }
  const todas = p.secoes.reduce<Opcao[]>((t, s) => t.concat(s.opcoes), []);
  if (todas.length > MAX_OPCOES_LISTA) {
    return `a lista aceita até ${MAX_OPCOES_LISTA} opções`;
  }
  return erroOpcoes(todas);
};

/** Conteúdo para o sendMessage. Chamar só depois de validarInterativo. */
export const montarInterativo = (
  p: PedidoInterativo
): { interactiveMessage: proto.Message.IInteractiveMessage } => {
  const buttons =
    p.tipo === "botoes"
      ? (p.opcoes || []).map(o => ({
          name: "quick_reply",
          buttonParamsJson: JSON.stringify({
            display_text: o.titulo,
            id: o.id
          })
        }))
      : [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: p.botao,
              sections: (p.secoes || []).map(s => ({
                title: s.titulo || "",
                rows: s.opcoes.map(o => ({
                  header: "",
                  title: o.titulo,
                  description: o.descricao || "",
                  id: o.id
                }))
              }))
            })
          }
        ];

  return {
    interactiveMessage: {
      body: { text: p.texto },
      ...(preenchido(p.rodape) ? { footer: { text: p.rodape } } : {}),
      nativeFlowMessage: { buttons, messageParamsJson: "", messageVersion: 1 }
    }
  };
};

const lerJson = (texto: unknown): any => {
  if (!preenchido(texto)) return {};
  try {
    return JSON.parse(texto) || {};
  } catch {
    return {};
  }
};

const textoOuVazio = (v: unknown): string =>
  v === undefined || v === null ? "" : String(v);

interface Enviada {
  tipo: "botoes" | "lista";
  texto: string;
  rodape: string;
  botao?: string;
  secoes: Secao[];
}

const lerEnviada = (conteudo: any): Enviada | null => {
  const c: any = unwrapMessageContent(conteudo);

  const nativos = c?.interactiveMessage?.nativeFlowMessage?.buttons;
  if (Array.isArray(nativos) && nativos.length > 0) {
    const base = {
      texto: textoOuVazio(c.interactiveMessage.body?.text),
      rodape: textoOuVazio(c.interactiveMessage.footer?.text)
    };
    const lista = nativos.find((b: any) => b?.name === "single_select");
    if (lista) {
      const params = lerJson(lista.buttonParamsJson);
      const secoes = Array.isArray(params.sections) ? params.sections : [];
      return {
        ...base,
        tipo: "lista",
        botao: textoOuVazio(params.title),
        secoes: secoes.map((s: any) => ({
          titulo: textoOuVazio(s?.title),
          opcoes: (Array.isArray(s?.rows) ? s.rows : []).map((r: any) => ({
            id: textoOuVazio(r?.id),
            titulo: textoOuVazio(r?.title),
            descricao: textoOuVazio(r?.description) || undefined
          }))
        }))
      };
    }
    const opcoes = nativos
      .map((b: any) => lerJson(b?.buttonParamsJson))
      .map((j: any) => ({
        id: textoOuVazio(j.id),
        titulo: textoOuVazio(j.display_text)
      }))
      .filter((o: Opcao) => o.titulo);
    return { ...base, tipo: "botoes", secoes: [{ opcoes }] };
  }

  if (c?.buttonsMessage) {
    const m = c.buttonsMessage;
    return {
      tipo: "botoes",
      texto: textoOuVazio(m.contentText),
      rodape: textoOuVazio(m.footerText),
      secoes: [
        {
          opcoes: (m.buttons || []).map((b: any) => ({
            id: textoOuVazio(b?.buttonId),
            titulo: textoOuVazio(b?.buttonText?.displayText)
          }))
        }
      ]
    };
  }

  if (c?.listMessage) {
    const m = c.listMessage;
    return {
      tipo: "lista",
      texto: textoOuVazio(m.description),
      rodape: textoOuVazio(m.footerText),
      botao: textoOuVazio(m.buttonText),
      secoes: (m.sections || []).map((s: any) => ({
        titulo: textoOuVazio(s?.title),
        opcoes: (s?.rows || []).map((r: any) => ({
          id: textoOuVazio(r?.rowId),
          titulo: textoOuVazio(r?.title),
          descricao: textoOuVazio(r?.description) || undefined
        }))
      }))
    };
  }

  return null;
};

const opcoesDe = (e: Enviada): Opcao[] =>
  e.secoes.reduce<Opcao[]>((t, s) => t.concat(s.opcoes), []);

/** Botões/lista enviados, em texto corrido, para a equipe ler na conversa. */
export const textoDaEnviada = (conteudo: any): string => {
  const e = lerEnviada(conteudo);
  if (!e) return "";
  const linhas: string[] = [
    e.tipo === "lista" ? `[Lista: ${e.botao || "opções"}]` : "[Botões]"
  ];
  e.secoes.forEach(s => {
    if (s.titulo) linhas.push(`${s.titulo}:`);
    s.opcoes.forEach(o =>
      linhas.push(`• ${o.titulo}${o.descricao ? ` (${o.descricao})` : ""}`)
    );
  });
  return [e.texto, e.rodape, linhas.join("\n")].filter(Boolean).join("\n\n");
};

const RESPOSTAS = [
  "interactiveResponseMessage",
  "buttonsResponseMessage",
  "listResponseMessage",
  "templateButtonReplyMessage"
];

/** contextInfo da resposta (mensagem citada = os botões/lista que ela responde). */
export const contextoDaResposta = (
  conteudo: any
): proto.IContextInfo | undefined => {
  const c: any = unwrapMessageContent(conteudo) || {};
  const chave = RESPOSTAS.find(k => c[k]);
  return (chave && c[chave].contextInfo) || undefined;
};

/** Opção tocada pela pessoa; null se não é resposta ou se veio sem conteúdo. */
export const lerResposta = (
  conteudo: any
): { id: string; titulo: string } | null => {
  const c: any = unwrapMessageContent(conteudo);
  if (!c) return null;

  let id = "";
  let titulo = "";
  if (c.interactiveResponseMessage) {
    const m = c.interactiveResponseMessage;
    const params = lerJson(m.nativeFlowResponseMessage?.paramsJson);
    id = textoOuVazio(params.id);
    titulo =
      textoOuVazio(params.display_text || params.title) ||
      textoOuVazio(m.body?.text);
  } else if (c.buttonsResponseMessage) {
    id = textoOuVazio(c.buttonsResponseMessage.selectedButtonId);
    titulo = textoOuVazio(c.buttonsResponseMessage.selectedDisplayText);
  } else if (c.listResponseMessage) {
    id = textoOuVazio(c.listResponseMessage.singleSelectReply?.selectedRowId);
    titulo = textoOuVazio(c.listResponseMessage.title);
  } else if (c.templateButtonReplyMessage) {
    id = textoOuVazio(c.templateButtonReplyMessage.selectedId);
    titulo = textoOuVazio(c.templateButtonReplyMessage.selectedDisplayText);
  } else {
    return null;
  }

  // O título exato é o da mensagem citada: o texto da resposta de lista pode vir
  // com a descrição junto, ou não vir.
  if (id) {
    const citada = lerEnviada(contextoDaResposta(c)?.quotedMessage);
    const opcao = citada && opcoesDe(citada).find(o => o.id === id);
    if (opcao && opcao.titulo) titulo = opcao.titulo;
  }

  titulo = titulo.trim() || id;
  return titulo ? { id, titulo } : null;
};

/** Dados a guardar com a mensagem; undefined se não é botão, lista nem resposta. */
export const dadosInterativos = (
  conteudo: any
): DadosInterativos | undefined => {
  const resposta = lerResposta(conteudo);
  if (resposta) {
    return {
      tipo: "resposta",
      opcaoId: resposta.id || undefined,
      opcaoTitulo: resposta.titulo
    };
  }
  const enviada = lerEnviada(conteudo);
  if (enviada) return { tipo: enviada.tipo, opcoes: opcoesDe(enviada) };
  return undefined;
};
