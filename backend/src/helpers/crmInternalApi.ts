import http from "http";

// API interna do CRM (Gestão de celulares, porta 3000, mesmo servidor).
// O backend do VERITAS não abre mais o database.sqlite do CRM direto: abrir o
// arquivo por fora, com o CRM no ar, chegou a apagar o WAL dele (03/12/2026).
const crmBaseUrl = (): string => process.env.CRM_INTERNAL_URL || "http://127.0.0.1:3000";
const crmSyncToken = (): string => process.env.VERITAS_SYNC_TOKEN || "esfera_veritas_sync_secret_2026";

export const crmRequest = (
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  timeoutMs = 5000
): Promise<{ status: number; data: any }> =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const url = new URL(path, crmBaseUrl());
    const req = http.request(
      url,
      {
        method,
        headers: {
          "x-veritas-token": crmSyncToken(),
          ...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {})
        },
        timeout: timeoutMs
      },
      res => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", chunk => {
          raw += chunk;
        });
        res.on("end", () => {
          let data: any = raw;
          try {
            data = JSON.parse(raw);
          } catch (_e) {
            // resposta não JSON
          }
          resolve({ status: res.statusCode || 0, data });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("CRM_TIMEOUT")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
