const http = require("http");
const net = require("net");
const fs = require("fs");
const path = require("path");
const url = require("url");
const zlib = require("zlib");

process.on("uncaughtException", (err) => {
    console.error("Uncaught exception in server.js:", err.message);
});
process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection in server.js:", err);
});

const PORT = process.env.PORT || 6001;
const BACKEND_PORT = 6002;
const CRM_PORT = 3000;
const BUILD_DIR = path.join(__dirname, "build");

const backendAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 500,
    maxFreeSockets: 100,
    timeout: 120000
});

const crmAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 200,
    maxFreeSockets: 50,
    timeout: 120000
});

const MIME_TYPES = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".pdf": "application/pdf"
};

function sendCompressed(req, res, filePath, contentType, cacheControl) {
    const acceptEncoding = req.headers["accept-encoding"] || "";
    const isCompressible = contentType.includes("text") || 
                           contentType.includes("javascript") || 
                           contentType.includes("json") || 
                           contentType.includes("css") ||
                           contentType.includes("svg");

    const headers = {
        "Content-Type": contentType,
        "Cache-Control": cacheControl
    };

    if (isCompressible && acceptEncoding.includes("gzip")) {
        headers["Content-Encoding"] = "gzip";
        res.writeHead(200, headers);
        const rawStream = fs.createReadStream(filePath);
        const gzip = zlib.createGzip({ level: 6 });
        rawStream.pipe(gzip).pipe(res);
    } else {
        const stat = fs.statSync(filePath);
        headers["Content-Length"] = stat.size;
        res.writeHead(200, headers);
        fs.createReadStream(filePath).pipe(res);
    }
}

// As rotas do painel do Esfera só existem dentro da VPS (porta do backend, direto).
// Por aqui o backend veria 127.0.0.1, então o caminho é recusado em qualquer forma que o
// Express ainda reconheça: maiúsculas, barra invertida, URL absoluta ou codificada.
function isPainelInterno(reqUrl) {
    let caminho = reqUrl.split("?")[0];
    try {
        caminho = decodeURIComponent(caminho);
    } catch {
        // Codificação inválida: confere o texto como veio.
    }
    return /[\\/]internal[\\/]+painel/i.test(caminho);
}

const server = http.createServer((req, res) => {
    const parsedUrl = req.url.split("?")[0];

    if (isPainelInterno(req.url)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Não encontrado" }));
    }

    // Rotas Executivas do Relatório & Dashboard
    if (parsedUrl === "/dashboard" || parsedUrl === "/dashboard.html" || parsedUrl === "/dashboard_veritas.html") {
        const dashPath = path.join(BUILD_DIR, "dashboard.html");
        if (fs.existsSync(dashPath)) {
            return sendCompressed(req, res, dashPath, "text/html", "no-cache");
        }
    }

    if (parsedUrl === "/relatorio" || parsedUrl === "/relatorio.pdf" || parsedUrl === "/relatorio_veritas_executivo.pdf") {
        const pdfPath = path.join(BUILD_DIR, "relatorio_veritas_executivo.pdf");
        if (fs.existsSync(pdfPath)) {
            res.writeHead(200, {
                "Content-Type": "application/pdf",
                "Content-Disposition": "inline; filename=\"relatorio_veritas_executivo.pdf\"",
                "Cache-Control": "public, max-age=3600"
            });
            return fs.createReadStream(pdfPath).pipe(res);
        }
    }

    if (parsedUrl === "/relatorio.html" || parsedUrl === "/relatorio_veritas.html") {
        const htmlPath = path.join(BUILD_DIR, "relatorio_veritas.html");
        if (fs.existsSync(htmlPath)) {
            return sendCompressed(req, res, htmlPath, "text/html", "no-cache");
        }
    }

    const isStaticAsset = parsedUrl.startsWith("/assets/") || 
                          parsedUrl.endsWith(".png") || 
                          parsedUrl.endsWith(".ico") || 
                          parsedUrl.endsWith(".json") || 
                          parsedUrl.endsWith(".js") || 
                          parsedUrl.endsWith(".css") || 
                          parsedUrl.endsWith(".mp3") || 
                          parsedUrl.endsWith(".woff2") || 
                          parsedUrl.endsWith(".ttf") ||
                          parsedUrl.endsWith(".pdf");

    const filePath = path.join(BUILD_DIR, parsedUrl);

    // 1. Arquivos estáticos físicos do frontend
    if (isStaticAsset && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        const cacheControl = parsedUrl.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "public, max-age=86400";

        return sendCompressed(req, res, filePath, contentType, cacheControl);
    }

    // 2. Arquivos brutos do backend que nunca devem retornar index.html
    const isBackendFileOrRaw = parsedUrl.startsWith("/public/") || 
                               parsedUrl.startsWith("/compartilhado/") || 
                               parsedUrl.startsWith("/audit/export") || 
                               parsedUrl.startsWith("/socket.io/");

    
    // 2.5 Proxy Direto para o Whatsapp Control (Gestão de Celulares)
    const referer = req.headers["referer"] || "";
    const isCrmReferer = referer.includes("/crm") || referer.includes("/whatsapp-control");
    const isCrmRoute = parsedUrl === "/crm" || 
                       parsedUrl.startsWith("/crm/") || 
                       parsedUrl === "/login.html" || 
                       parsedUrl === "/login.js" || 
                       parsedUrl === "/style.css" || 
                       parsedUrl === "/app.js" || 
                       parsedUrl === "/popup.html" || 
                       parsedUrl === "/popup.js" || 
                       parsedUrl === "/html2pdf.bundle.min.js" ||
                       (isCrmReferer && (parsedUrl.endsWith(".css") || parsedUrl.endsWith(".js") || parsedUrl.endsWith(".map")));
    const isCrmApi = (parsedUrl.startsWith("/api/") && !parsedUrl.startsWith("/api/messages"));

    if (isCrmRoute || isCrmApi) {
        let targetPath = req.url;
        if (parsedUrl.startsWith("/crm")) {
            targetPath = req.url.replace(/^\/crm\/?/, "/") || "/";
            if (!targetPath.startsWith("/")) {
                targetPath = "/" + targetPath;
            }
        }

        const crmHeaders = { ...req.headers };
        crmHeaders.host = `127.0.0.1:${CRM_PORT}`;

        const crmReq = http.request({
            hostname: "127.0.0.1",
            port: CRM_PORT,
            path: targetPath,
            method: req.method,
            headers: crmHeaders,
            agent: crmAgent
        }, (crmRes) => {
            const respHeaders = { ...crmRes.headers };
            // Se o CRM tentar redirecionar (302) para a raiz ou login, reescreve para /crm/
            if (respHeaders.location) {
                if (respHeaders.location === "/" || respHeaders.location === "") {
                    respHeaders.location = "/crm/";
                } else if (!respHeaders.location.startsWith("/crm") && respHeaders.location.startsWith("/")) {
                    respHeaders.location = "/crm" + respHeaders.location;
                }
            }

            res.writeHead(crmRes.statusCode, respHeaders);
            crmRes.pipe(res, { end: true });
        });

        crmReq.setTimeout(45000, () => {
            crmReq.destroy(new Error("Timeout de resposta do CRM"));
        });

        res.on("close", () => {
            if (!res.writableEnded) {
                crmReq.destroy();
            }
        });

        crmReq.on("error", (err) => {
            console.error("Erro no Proxy do Whatsapp Control (CRM):", err.message);
            if (!res.headersSent) {
                res.writeHead(502, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Whatsapp Control indisponível no momento" }));
            }
        });

        if (req.method === "GET" || req.method === "HEAD") {
            crmReq.end();
        } else {
            req.pipe(crmReq, { end: true });
        }
        return;
    }

    // 3. Rotas SPA explícitas que SEMPRE retornam index.html em requisições GET
    const SPA_PAGES = new Set([
        "/",
        "/index.html",
        "/login",
        "/signup",
        "/audit",
        "/whatsapp-control",
        "/tickets",
        "/live",
        "/connections",
        "/contacts",
        "/users",
        "/quickAnswers",
        "/Settings",
        "/Queues"
    ]);

    const isExplicitSpaRoute = SPA_PAGES.has(parsedUrl) || 
                               parsedUrl.startsWith("/tickets/") || 
                               parsedUrl.startsWith("/live/");

    // 4. Identificar se é chamada de API ou arquivo exclusivo do Backend
    const isBackendApiRoute = 
        parsedUrl === "/health" ||
        parsedUrl.startsWith("/auth/") ||
        parsedUrl.startsWith("/api/") ||
        parsedUrl.startsWith("/public/") ||
        parsedUrl.startsWith("/compartilhado/") ||
        parsedUrl.startsWith("/socket.io/") ||
        parsedUrl.startsWith("/audit/") ||
        (parsedUrl.startsWith("/whatsapp") && parsedUrl !== "/whatsapp-control") ||
        Boolean(req.headers.authorization) ||
        (req.headers.accept && req.headers.accept.includes("application/json") && !req.headers.accept.includes("text/html"));

    // 5. Se for navegação direta de página no navegador (HTML / SPA), serve index.html
    const acceptsHtml = req.headers.accept && req.headers.accept.includes("text/html");

    if ((req.method === "GET" || req.method === "HEAD") && !isBackendApiRoute && (isExplicitSpaRoute || (acceptsHtml && !isBackendFileOrRaw))) {
        const indexPath = path.join(BUILD_DIR, "index.html");
        if (fs.existsSync(indexPath)) {
            return sendCompressed(req, res, indexPath, "text/html", "no-cache, no-store, must-revalidate");
        }
    }

    // 6. Chamadas de API / Backend (REST, AJAX Fetch, WebSocket, Arquivos Públicos)
    const proxyHeaders = { ...req.headers };
    proxyHeaders.host = `127.0.0.1:${BACKEND_PORT}`;
    if (!proxyHeaders["x-forwarded-for"] && req.socket.remoteAddress) {
        proxyHeaders["x-forwarded-for"] = req.socket.remoteAddress;
    }

    const proxyReq = http.request({
        hostname: "127.0.0.1",
        port: BACKEND_PORT,
        path: req.url,
        method: req.method,
        headers: proxyHeaders,
        agent: backendAgent
    }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
    });

    const isHealthCheck = parsedUrl === "/health";
    proxyReq.setTimeout(isHealthCheck ? 6000 : 60000, () => {
        proxyReq.destroy(new Error("Timeout de comunicação com o backend"));
    });

    res.on("close", () => {
        if (!res.writableEnded) {
            proxyReq.destroy();
        }
    });

    proxyReq.on("error", (err) => {
        console.error("Erro no Proxy:", err.message);
        if (!res.headersSent) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Backend indisponível" }));
        }
    });

    if (req.method === "GET" || req.method === "HEAD") {
        proxyReq.end();
    } else {
        req.pipe(proxyReq, { end: true });
    }
    return;
});

// Proxy WebSocket (Socket.io) com Túnel TCP Transparente e Limpeza Rigorosa de Recursos
server.on("upgrade", (req, socket, head) => {
    const targetPort = req.url.startsWith("/socket.io") ? BACKEND_PORT : CRM_PORT;
    const proxy = net.connect(targetPort, "127.0.0.1", () => {
        proxy.write(`${req.method} ${req.url} HTTP/1.1\r\n`);
        for (const [key, val] of Object.entries(req.headers)) {
            if (Array.isArray(val)) {
                val.forEach(v => proxy.write(`${key}: ${v}\r\n`));
            } else {
                proxy.write(`${key}: ${val}\r\n`);
            }
        }
        proxy.write("\r\n");
        if (head && head.length) {
            proxy.write(head);
        }
        proxy.pipe(socket);
        socket.pipe(proxy);
    });

    const cleanup = () => {
        if (!proxy.destroyed) proxy.destroy();
        if (!socket.destroyed) socket.destroy();
    };

    socket.on("error", cleanup);
    socket.on("close", cleanup);
    socket.on("end", cleanup);

    proxy.on("error", cleanup);
    proxy.on("close", cleanup);
    proxy.on("end", cleanup);
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`Whaticket Frontend + Proxy Integrado rodando em http://localhost:${PORT} (com Gzip e Cache Imutável)`);
});
