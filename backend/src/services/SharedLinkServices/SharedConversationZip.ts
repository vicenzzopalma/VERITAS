import fs from "fs";
import path from "path";
import { Writable } from "stream";
import uploadConfig from "../../config/upload";
import SharedConversationLink from "../../models/SharedConversationLink";
import { ZipStoreWriter } from "../../helpers/zipStore";
import { loadSharedConversation, SharedConversation } from "./SharedConversationService";
import { renderSharedConversation } from "./renderSharedConversation";

// "Baixar tudo (.zip)" da página pública: conversa.html offline (mesmo layout,
// mídias por caminho relativo) + pasta midia/ com fotos, áudios, vídeos e
// documentos. Só as mensagens do link (HiddenMessages já filtrado no load).

const DEFAULT_MAX_BYTES = 1536 * 1024 * 1024; // 1,5 GB (ZIP clássico vai até 4 GB)

export const zipMaxBytes = (): number => {
  const v = Number(process.env.SHARED_LINK_ZIP_MAX_BYTES || "");
  return Number.isFinite(v) && v > 0 ? Math.min(v, 3.5 * 1024 * 1024 * 1024) : DEFAULT_MAX_BYTES;
};

const safeName = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(0, 80) || "arquivo";

export interface ZipMediaEntry {
  messageId: string;
  filePath: string;
  zipPath: string;
  size: number;
}

/** Arquivos locais (dentro da pasta public) das mensagens da conversa. */
export const collectMedia = (conv: SharedConversation): ZipMediaEntry[] => {
  const base = path.resolve(uploadConfig.directory);
  const used = new Set<string>();
  const out: ZipMediaEntry[] = [];
  conv.messages.forEach((m, idx) => {
    const raw = m.getDataValue("mediaUrl") as string | null;
    if (!raw || /^https?:\/\//i.test(raw)) return;
    const filePath = path.resolve(base, raw);
    if (!filePath.startsWith(base + path.sep)) return;
    let st: fs.Stats;
    try {
      st = fs.statSync(filePath);
    } catch {
      return;
    }
    if (!st.isFile()) return;
    let zipPath = `midia/${String(idx + 1).padStart(5, "0")}-${safeName(path.basename(filePath))}`;
    while (used.has(zipPath)) zipPath = `${zipPath}_`;
    used.add(zipPath);
    out.push({ messageId: String(m.id), filePath, zipPath, size: st.size });
  });
  return out;
};

export const zipFileNameFor = (conv: SharedConversation): string => {
  const who = safeName(conv.contact.name || conv.contact.number || "conversa");
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `conversa-${who}-${stamp}.zip`;
};

/** Escreve o zip em `out`. Mídias além do teto ficam de fora (avisado no HTML). */
export const writeConversationZip = async (
  link: SharedConversationLink,
  out: Writable,
  conv?: SharedConversation
): Promise<{ files: number; skipped: number; bytes: number }> => {
  const data = conv || (await loadSharedConversation(link));
  const media = collectMedia(data);
  const max = zipMaxBytes();
  const included: ZipMediaEntry[] = [];
  let total = 0;
  let skipped = 0;
  media.forEach(e => {
    if (total + e.size > max) {
      skipped += 1;
      return;
    }
    total += e.size;
    included.push(e);
  });
  const byMessage = new Map(included.map(e => [e.messageId, e.zipPath]));
  let html = renderSharedConversation(data, {
    mediaUrl: id => byMessage.get(id) || "#arquivo-nao-incluido"
  });
  if (skipped > 0) {
    html = html.replace(
      "<main>",
      `<div class="info" style="color:#c62828">${skipped} arquivo(s) de mídia passaram do limite do pacote e não foram incluídos.</div><main>`
    );
  }
  const zip = new ZipStoreWriter(out);
  await zip.addFile("conversa.html", Buffer.from(html, "utf8"));
  for (const e of included) {
    // eslint-disable-next-line no-await-in-loop
    const buf = await fs.promises.readFile(e.filePath).catch(() => null);
    // eslint-disable-next-line no-await-in-loop
    if (buf) await zip.addFile(e.zipPath, buf);
  }
  await zip.finish();
  return { files: included.length + 1, skipped, bytes: zip.bytesWritten };
};
