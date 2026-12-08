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
    const sender = m.fromMe
      ? escapeHtml(conv.whatsapp.name || "Enviada")
      : escapeHtml((conv.contact.isGroup && (m as any).contact?.name) || contactName);
    const id = String(m.id);
    let media = "";
    const fileName = raw ? path.basename(raw) : "";
    if (kind === "image") {
      const src = escapeHtml(opts.mediaUrl(id, false));
      media = `<a class="img" href="${src}" data-full="${src}"><img loading="lazy" src="${src}" alt="imagem"></a>`;
    } else if (kind === "audio") {
      media = `<audio controls preload="none" src="${escapeHtml(opts.mediaUrl(id, false))}"></audio>
<a class="dl small" href="${escapeHtml(opts.mediaUrl(id, true))}">baixar áudio</a>`;
    } else if (kind === "video") {
      media = `<video controls preload="metadata" src="${escapeHtml(opts.mediaUrl(id, false))}"></video>
<a class="dl small" href="${escapeHtml(opts.mediaUrl(id, true))}">baixar vídeo</a>`;
    } else if (kind === "document") {
      media = `<a class="doc" href="${escapeHtml(opts.mediaUrl(id, true))}">📄 ${escapeHtml(fileName || "documento")}</a>`;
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
<div class="meta" title="${escapeHtml(fmtFull.format(created))} (Brasília)">${fmtTime.format(created)}</div>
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
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:#efeae2;color:#111b21}
header{position:sticky;top:0;z-index:2;background:#075e54;color:#fff;padding:10px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
header .who{flex:1;min-width:0}header h1{font-size:17px;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header p{margin:2px 0 0;font-size:12px;opacity:.85}
.zip{background:#fff;color:#075e54;text-decoration:none;font-weight:600;font-size:13px;padding:7px 12px;border-radius:16px}
.info{max-width:900px;margin:10px auto 0;padding:0 16px;font-size:12px;color:#54656f;text-align:center}
main{max-width:900px;margin:0 auto;padding:8px 16px 40px}
.day{text-align:center;margin:14px 0 8px}.day span{background:#fff;color:#54656f;font-size:12px;padding:4px 10px;border-radius:8px;box-shadow:0 1px .5px rgba(0,0,0,.13)}
.row{display:flex;margin:3px 0}.row.out{justify-content:flex-end}
.bubble{max-width:min(80%,560px);background:#fff;border-radius:8px;padding:6px 8px 4px;box-shadow:0 1px .5px rgba(0,0,0,.13);word-wrap:break-word;overflow-wrap:anywhere}
.out .bubble{background:#d9fdd3}.bubble.del{border:1px dashed #e53935}
.sender{font-size:12px;font-weight:600;color:#027eb5;margin-bottom:2px}.out .sender{color:#1f7a4d}
.text{font-size:14.5px;line-height:1.4;white-space:normal}
.meta{text-align:right;font-size:11px;color:#667781;margin-top:2px}
.deleted{font-size:11px;font-weight:700;color:#c62828;background:#ffebee;border-radius:4px;padding:3px 6px;margin:2px 0 4px}
.quote{border-left:4px solid #06cf9c;background:rgba(0,0,0,.05);border-radius:4px;padding:4px 8px;margin:2px 0 4px;font-size:12.5px}
.quote b{display:block;color:#06a07a;font-size:12px}
.img img{display:block;max-width:100%;max-height:340px;border-radius:6px;cursor:zoom-in}
audio{width:280px;max-width:100%;display:block}video{max-width:100%;max-height:360px;border-radius:6px;display:block}
.doc{display:inline-block;background:rgba(0,0,0,.05);padding:8px 10px;border-radius:6px;color:#111b21;text-decoration:none;font-size:13.5px}
.dl.small{font-size:11px;color:#027eb5}
#lb{position:fixed;inset:0;background:rgba(0,0,0,.9);display:none;align-items:center;justify-content:center;z-index:9;cursor:zoom-out}
#lb img{max-width:96vw;max-height:94vh}
footer{text-align:center;font-size:11px;color:#667781;padding:0 16px 24px}
</style></head><body>
<header><div class="who"><h1>${escapeHtml(contactName)}</h1><p>${escapeHtml(phone)}${
    conv.whatsapp.name ? ` · conexão ${escapeHtml(conv.whatsapp.name)}` : ""
  }</p></div>${zipBtn}</header>
<div class="info">Somente leitura · horários de Brasília · ${counts.total} mensagens, ${counts.image} imagens, ${counts.audio} áudios, ${counts.video} vídeos, ${counts.document} documentos</div>
<main>${rows.join("\n") || '<p class="info">Nenhuma mensagem.</p>'}</main>
<footer>Gerado em ${generated} (Brasília)</footer>
<div id="lb"><img alt=""></div>
<script>
(function(){var lb=document.getElementById('lb'),im=lb.querySelector('img');
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a.img');
if(a){e.preventDefault();im.src=a.getAttribute('data-full');lb.style.display='flex';}});
lb.addEventListener('click',function(){lb.style.display='none';im.removeAttribute('src');});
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
