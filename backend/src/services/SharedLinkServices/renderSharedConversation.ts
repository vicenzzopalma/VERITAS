import path from "path";
import { mediaKindOf } from "./SharedLinkCore";
import { SharedConversation } from "./SharedConversationService";

// Página pública somente leitura, layout tipo WhatsApp. HTML do servidor,
// sem chamadas de API: só a própria página e as mídias por token.

const TZ = "America/Sao_Paulo";

export const escapeHtml = (v: unknown): string =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const fmtDay = new Intl.DateTimeFormat("pt-BR", {
  timeZone: TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric"
});
const fmtTime = new Intl.DateTimeFormat("pt-BR", {
  timeZone: TZ,
  hour: "2-digit",
  minute: "2-digit"
});
const fmtFull = new Intl.DateTimeFormat("pt-BR", {
  timeZone: TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit"
});

export const formatPhone = (n: string): string => {
  const d = String(n || "").replace(/\D/g, "");
  if (d.startsWith("55") && (d.length === 13 || d.length === 12)) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    return `+55 (${ddd}) ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return d ? `+${d}` : "";
};

const party = (name: string, number: string): string => {
  const phone = formatPhone(number);
  return `${escapeHtml(name)}${phone && phone !== name ? ` <span class="num">${escapeHtml(phone)}</span>` : ""}`;
};

export interface RenderOptions {
  /** URL da mídia de uma mensagem (online: rota com token; zip: arquivo local). */
  mediaUrl: (messageId: string, download: boolean) => string;
  /** Link "Baixar tudo" (omitido no próprio zip). */
  zipUrl?: string;
  generatedAt?: Date;
}

const textHtml = (s: string): string => escapeHtml(s).replace(/\r?\n/g, "<br>");

export const renderSharedConversation = (
  conv: SharedConversation,
  opts: RenderOptions
): string => {
  const contactName = conv.contact.name || formatPhone(conv.contact.number) || "Contato";
  const phone = formatPhone(conv.contact.number);
  const byId = new Map(conv.messages.map(m => [m.id, m]));
  let counts = { total: 0, image: 0, audio: 0, video: 0, document: 0 };
  let lastDay = "";
  const rows: string[] = [];

  conv.messages.forEach(m => {
    counts.total += 1;
    const raw = m.getDataValue("mediaUrl") as string | null;
    const kind = mediaKindOf(m.mediaType, raw);
    if (kind) counts = { ...counts, [kind]: (counts as any)[kind] + 1 };
    const created = new Date(m.createdAt);
    const day = fmtDay.format(created);
    if (day !== lastDay) {
      rows.push(`<div class="day"><span>${day}</span></div>`);
      lastDay = day;
    }
    const side = m.fromMe ? "out" : "in";
    // Quem envia e quem recebe, com nome e número (pedido do dono)
    const conn = party(conv.whatsapp.name || "Conexão", conv.whatsapp.number);
    const participant = (m as any).contact;
    const contactParty = conv.contact.isGroup
      ? party(participant?.name || "Participante", participant?.number || "")
      : party(contactName, conv.contact.number);
    const groupParty = party(contactName, "");
    const from = m.fromMe ? conn : contactParty;
    const to = m.fromMe ? (conv.contact.isGroup ? groupParty : contactParty) : conn;
    const sender = `<span class="who-from">${from}</span><span class="who-to">para ${to}</span>`;
    const id = String(m.id);
    let media = "";
    const fileName = raw ? path.basename(raw) : "";
    if (kind === "image") {
      const src = escapeHtml(opts.mediaUrl(id, false));
      const sticker = String(m.mediaType || "").toLowerCase() === "sticker";
      media = `<a class="img${sticker ? " sticker" : ""}" href="${src}" data-full="${src}" data-dl="${escapeHtml(opts.mediaUrl(id, true))}"><img loading="lazy" src="${src}" alt="imagem"></a>`;
    } else if (kind === "audio") {
      media = `<audio controls preload="none" src="${escapeHtml(opts.mediaUrl(id, false))}"></audio>
<a class="dl small" href="${escapeHtml(opts.mediaUrl(id, true))}">baixar áudio</a>`;
    } else if (kind === "video") {
      media = `<video controls preload="metadata" src="${escapeHtml(opts.mediaUrl(id, false))}"></video>
<a class="dl small" href="${escapeHtml(opts.mediaUrl(id, true))}">baixar vídeo</a>`;
    } else if (kind === "document") {
      const ext = (path.extname(fileName).replace(".", "") || "arquivo").toUpperCase().slice(0, 5);
      media = `<a class="doc" href="${escapeHtml(opts.mediaUrl(id, true))}" download><span class="ext">${escapeHtml(ext)}</span><span class="fn">${escapeHtml(fileName || "documento")}</span><span class="get">⬇</span></a>`;
    }
    const body = String(m.body || "");
    const bodyIsFileName =
      Boolean(kind) && (body === fileName || body === raw || /\.(ogg|oga|opus|mp3|mp4|jpe?g|png|webp|pdf)$/i.test(body.trim()) && !/\s/.test(body.trim()));
    const text = body && !bodyIsFileName ? `<div class="text">${textHtml(body)}</div>` : "";
    const quoted = m.quotedMsgId ? byId.get(m.quotedMsgId) : undefined;
    const quotedHtml = quoted
      ? `<div class="quote"><b>${quoted.fromMe ? escapeHtml(conv.whatsapp.name || "Enviada") : escapeHtml(contactName)}</b><span>${escapeHtml(
          String(quoted.body || "mídia").slice(0, 300)
        )}</span></div>`
      : "";
    const deleted = m.isDeleted
      ? `<div class="deleted">🚫 MENSAGEM APAGADA NO WHATSAPP</div>`
      : "";
    rows.push(`<div class="row ${side}"><div class="bubble${m.isDeleted ? " del" : ""}">
<div class="sender">${sender}</div>${deleted}${quotedHtml}${media}${text}
<div class="meta" title="${escapeHtml(fmtFull.format(created))} (Brasília)">${fmtTime.format(created)}${m.fromMe ? '<span class="tick">✓✓</span>' : ""}</div>
</div></div>`);
  });

  const generated = fmtFull.format(opts.generatedAt || new Date());
  const zipBtn = opts.zipUrl
    ? `<a class="zip" href="${escapeHtml(opts.zipUrl)}">Baixar tudo (.zip)</a>`
    : "";
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>Conversa: ${escapeHtml(contactName)}</title>
<style>
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#111b21;background-color:#efeae2;
background-image:radial-gradient(rgba(0,0,0,.035) 1px,transparent 1.2px),radial-gradient(rgba(0,0,0,.025) 1px,transparent 1.2px);background-size:22px 22px,22px 22px;background-position:0 0,11px 11px}
header{position:sticky;top:0;z-index:2;background:#008069;color:#fff;padding:10px 16px;display:flex;gap:12px;align-items:center;box-shadow:0 1px 3px rgba(0,0,0,.2)}
.av{flex:none;width:40px;height:40px;border-radius:50%;background:#dfe5e7;color:#54656f;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:18px}
header .who{flex:1;min-width:0}header h1{font-size:16.5px;font-weight:600;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header p{margin:2px 0 0;font-size:12.5px;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.zip{flex:none;background:#fff;color:#008069;text-decoration:none;font-weight:600;font-size:13px;padding:8px 14px;border-radius:18px;white-space:nowrap}
.zip:hover{background:#e7fce3}
.info{max-width:920px;margin:12px auto 0;padding:0 16px;font-size:12px;color:#54656f;text-align:center}
.info span{display:inline-block;background:#fff8c4;color:#54656f;border-radius:8px;padding:5px 10px;box-shadow:0 1px .5px rgba(0,0,0,.13)}
main{max-width:920px;margin:0 auto;padding:8px 16px 40px}
.day{text-align:center;margin:16px 0 10px;position:sticky;top:64px;z-index:1}.day span{background:#fff;color:#54656f;font-size:12.5px;padding:5px 12px;border-radius:8px;box-shadow:0 1px .5px rgba(0,0,0,.13)}
.row{display:flex;margin:2px 0}.row.out{justify-content:flex-end}
.bubble{position:relative;max-width:min(78%,560px);background:#fff;border-radius:8px;padding:6px 9px 5px;box-shadow:0 1px .5px rgba(0,0,0,.13);word-wrap:break-word;overflow-wrap:anywhere}
.in .bubble{border-top-left-radius:0}.out .bubble{background:#d9fdd3;border-top-right-radius:0}
.in .bubble:before,.out .bubble:before{content:"";position:absolute;top:0;width:8px;height:13px}
.in .bubble:before{left:-8px;background:linear-gradient(to bottom left,#fff 50%,transparent 50%)}
.out .bubble:before{right:-8px;background:linear-gradient(to bottom right,#d9fdd3 50%,transparent 50%)}
.bubble.del{outline:1px dashed #e53935;outline-offset:-1px}
.sender{font-size:12.5px;font-weight:600;color:#027eb5;margin-bottom:3px;line-height:1.3}.out .sender{color:#1f7a4d}
.sender .num{font-weight:500;opacity:.85;white-space:nowrap}
.who-from{display:block}.who-to{display:block;font-size:11px;font-weight:500;color:#667781}.who-to .num{opacity:1}
.text{font-size:14.2px;line-height:1.42;white-space:normal}
.meta{text-align:right;font-size:11px;color:#667781;margin-top:2px;cursor:default}
.tick{color:#53bdeb;margin-left:3px;letter-spacing:-3px}
.deleted{font-size:11px;font-weight:700;color:#c62828;background:#ffebee;border-radius:4px;padding:3px 6px;margin:2px 0 4px}
.quote{border-left:4px solid #06cf9c;background:rgba(0,0,0,.05);border-radius:6px;padding:5px 8px;margin:2px 0 5px;font-size:12.5px;max-height:5.5em;overflow:hidden}
.quote b{display:block;color:#06a07a;font-size:12px}
.img{display:block;margin:2px 0}.img img{display:block;max-width:100%;max-height:340px;border-radius:6px;cursor:zoom-in}
.img.sticker img{max-width:160px;max-height:160px;background:transparent}
audio{width:290px;max-width:100%;display:block;margin:2px 0}video{max-width:100%;max-height:360px;border-radius:6px;display:block;background:#000}
.doc{display:flex;align-items:center;gap:10px;background:rgba(0,0,0,.05);padding:9px 10px;border-radius:8px;color:#111b21;text-decoration:none;font-size:13.5px;min-width:220px}
.doc .ext{flex:none;background:#e53935;color:#fff;font-size:10px;font-weight:700;border-radius:4px;padding:4px 5px}
.doc .fn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.doc .get{flex:none;color:#54656f}
.dl.small{display:inline-block;font-size:11px;color:#027eb5;margin-top:2px}
#lb{position:fixed;inset:0;background:rgba(11,20,26,.94);display:none;align-items:center;justify-content:center;z-index:9;cursor:zoom-out}
#lb img{max-width:96vw;max-height:88vh;box-shadow:0 2px 20px rgba(0,0,0,.5)}
.lbbar{position:absolute;top:0;right:0;left:0;display:flex;justify-content:flex-end;gap:8px;padding:12px 16px}
.lbbar a,.lbbar button{background:rgba(255,255,255,.12);color:#fff;border:0;border-radius:18px;padding:8px 14px;font-size:14px;text-decoration:none;cursor:pointer;font-family:inherit}
footer{text-align:center;font-size:11px;color:#667781;padding:0 16px 24px}
@media (max-width:600px){.bubble{max-width:88%}.zip{padding:7px 10px;font-size:12px}header{padding:8px 12px}.day{top:58px}}
@media print{header{position:static}.zip,#lb{display:none!important}.day{position:static}body{background:#fff}}
</style></head><body>
<header><div class="av">${escapeHtml((contactName.replace(/[^\p{L}\p{N}]/gu, "").charAt(0) || "?").toUpperCase())}</div><div class="who"><h1>${escapeHtml(contactName)}</h1><p>${escapeHtml(phone)}${
    conv.whatsapp.name
      ? ` · conexão ${escapeHtml(conv.whatsapp.name)}${conv.whatsapp.number ? ` ${escapeHtml(formatPhone(conv.whatsapp.number))}` : ""}`
      : ""
  }</p></div>${zipBtn}</header>
<div class="info"><span>🔒 Somente leitura · horários de Brasília · ${counts.total} mensagens, ${counts.image} imagens, ${counts.audio} áudios, ${counts.video} vídeos, ${counts.document} documentos</span></div>
<main>${rows.join("\n") || '<p class="info">Nenhuma mensagem.</p>'}</main>
<footer>Gerado em ${generated} (Brasília)</footer>
<div id="lb" role="dialog" aria-label="Imagem ampliada"><div class="lbbar"><a id="lbdl" href="#" download>Baixar</a><button type="button" id="lbx" aria-label="Fechar">✕</button></div><img alt=""></div>
<script>
(function(){var lb=document.getElementById('lb'),im=lb.querySelector('img');
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a.img');
if(a){e.preventDefault();im.src=a.getAttribute('data-full');document.getElementById('lbdl').setAttribute('href',a.getAttribute('data-dl')||a.getAttribute('data-full'));lb.style.display='flex';}});
lb.addEventListener('click',function(e){if(e.target.id==='lbdl')return;lb.style.display='none';im.removeAttribute('src');});
document.addEventListener('keydown',function(e){if(e.key==='Escape'){lb.style.display='none';}});})();
</script>
</body></html>`;
};

export const renderGonePage = (status: 404 | 410): string => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Link indisponível</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#efeae2;color:#111b21;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}div{background:#fff;padding:24px;border-radius:10px;max-width:420px;text-align:center}</style>
</head><body><div><h1 style="font-size:18px">${status === 410 ? "Link expirado ou revogado" : "Link não encontrado"}</h1>
<p>Peça um novo link a quem compartilhou esta conversa.</p></div></body></html>`;
