// Perfil "Apenas visualização" (viewer): no VERITAS ele só abre a tela dedicada
// do CRM (/whatsapp-control), que conversa com o servidor do CRM (porta 3000) e
// não com esta API. Aqui ele só pode encerrar a própria sessão; todo o resto
// (conexões, usuários, tickets, envio, auditoria, configurações...) é 403.
const VIEWER_ALLOWED: Array<{ method: string; path: string }> = [
  { method: "DELETE", path: "/auth/logout" }
];

export const isViewerAllowedRequest = (method: string, url: string): boolean => {
  const path = String(url || "").split("?")[0].replace(/\/+$/, "") || "/";
  const m = String(method || "").toUpperCase();
  return VIEWER_ALLOWED.some(rule => rule.method === m && rule.path === path);
};
