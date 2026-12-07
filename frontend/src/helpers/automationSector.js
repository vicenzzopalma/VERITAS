// Setor AUTOMAÇÃO da Auditoria (dono, 07/12): visão a mais com os números que o robô atende agora.
// Não é setor de cadastro: nenhuma conexão muda de setor, fila ou usuário. A lista (só ids de conexão, sem
// telefone) vem de /automacao-ia.json, arquivo estático que a VPS regrava a cada minuto a partir da lista viva
// do robô (DISPARO_IA_CANAIS, mantida pelo chips_robo). Por isso a aba acompanha a lista sem deploy.
export const AUTOMATION_SECTOR = "AUTOMAÇÃO";
export const AUTOMATION_URL = "/automacao-ia.json";
export const AUTOMATION_COLOR = "#0d9488";
export const AUTOMATION_REFRESH_MS = 60000;

// Devolve um Set com os ids de conexão, ou null se o conteúdo não for a lista (a tela mantém a última lista boa).
export const parseAutomationIds = (data) => {
  if (!data || !Array.isArray(data.conexoes)) return null;
  const ids = new Set();
  data.conexoes.forEach((v) => {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) ids.add(n);
  });
  return ids;
};

export const isAutomationDevice = (device, ids) =>
  Boolean(device && ids && typeof ids.has === "function" && ids.has(Number(device.id)));

// Um aparelho aparece no setor escolhido? "TODOS" mostra tudo; AUTOMAÇÃO olha a lista viva; o resto, o cadastro.
export const deviceInSector = (device, sector, ids) => {
  if (!device) return false;
  if (sector === "TODOS") return true;
  if (sector === AUTOMATION_SECTOR) return isAutomationDevice(device, ids);
  return (device.sector || "Junior") === sector;
};

// Busca sem cabeçalho Authorization de propósito: com ele o servidor do frontend manda a chamada ao backend.
export const fetchAutomationIds = async (fetchFn) => {
  try {
    const doFetch = fetchFn || window.fetch.bind(window);
    const res = await doFetch(AUTOMATION_URL, { cache: "no-store", credentials: "omit" });
    if (!res || !res.ok) return null;
    return parseAutomationIds(await res.json());
  } catch (e) {
    return null;
  }
};
