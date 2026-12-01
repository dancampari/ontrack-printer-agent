const express = require('express');
const http = require('http');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const CONSTANTS = require('../config/constants');
const Controllers = require('./controllers');
const logger = require('../utils/logger');
const wsBroadcast = require('../core/wsBroadcast');
const agentToken = require('../core/agentToken');
const { guardHostAndOrigin, agentUiOnly, jsonOnly, isAllowedWebOrigin } = require('./requestGuard');
const pkg = require('../../package.json');

const AGENT_VERSION = pkg.version;

/**
 * X-Agent-Token nas rotas de impressão direta (as únicas que o sistema web usa
 * além do /api/health).
 *
 * v3.9.9: sem token gerado (antes do primeiro login ou depois de sair), a
 * impressão direta fica FECHADA (503). Antes ela aceitava qualquer pedido
 * nessa janela. O sistema web trata 503 como recusa e manda pela fila.
 */
function requireAgentToken(req, res, next) {
    if (!agentToken.getToken()) {
        logger.warn('AGENT_TOKEN', `Impressão direta recusada: agent sem login (${req.path})`);
        return res.status(503).json({ ok: false, error: 'OnTrack Agent sem login. Entre no agent para liberar a impressão direta.' });
    }
    const provided = req.headers['x-agent-token'];
    if (!agentToken.validateToken(provided)) {
        logger.warn('AGENT_TOKEN', `Acesso rejeitado: token inválido ou ausente em ${req.path}`);
        return res.status(401).json({ ok: false, error: 'X-Agent-Token inválido ou ausente.' });
    }
    next();
}

class Server {
    start() {
        const app = express();
        app.disable('x-powered-by');

        // v3.9.9: Host e Origin conferidos ANTES de tudo. Origem fora da lista
        // recebe 403 (antes o pedido era executado e só a resposta era omitida).
        app.use(guardHostAndOrigin);

        // A tela do agent não pode ser carregada dentro de outro site (clique
        // disfarçado em "Sair", "Corrigir fila" etc.).
        app.use((req, res, next) => {
            res.setHeader('X-Frame-Options', 'DENY');
            res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
            res.setHeader('X-Content-Type-Options', 'nosniff');
            next();
        });

        app.use(cors({
            origin: (origin, callback) => callback(null, !origin || isAllowedWebOrigin(origin)),
            methods: ['GET', 'POST', 'OPTIONS'],
            allowedHeaders: ['Content-Type', 'Authorization', 'X-Agent-Token']
        }));

        // Só JSON: formulário de outro site não passa (urlencoded removido).
        app.use(jsonOnly);
        app.use(bodyParser.json({ limit: '2mb' }));

        const staticPath = path.join(__dirname, '..', '..', 'public');
        app.use(express.static(staticPath));

        // ── Sistema web ────────────────────────────────────────────────────
        // /api/health fica aberto: o sistema web precisa dele para saber se há
        // agent na máquina, antes de ter o token.
        app.get('/api/health', Controllers.health);
        app.post('/api/local-print', requireAgentToken, Controllers.localPrint);
        app.post('/api/local-print-batch', requireAgentToken, Controllers.localPrintBatch);

        // ── Tela do agent (127.0.0.1:9876) ─────────────────────────────────
        // O sistema web não usa nenhuma destas; outros sites recebem 403.
        app.post('/login', agentUiOnly, Controllers.login);
        app.post('/api/auto-login', agentUiOnly, Controllers.tryAutoLogin);
        app.post('/api/logout', agentUiOnly, Controllers.logout);

        // Auto-update (controle manual: usuário decide quando baixar / instalar / pular)
        app.get('/api/update', agentUiOnly, Controllers.updateStatus);
        app.post('/api/update/check', agentUiOnly, Controllers.updateCheck);
        app.post('/api/update/download', agentUiOnly, Controllers.updateDownload);
        app.post('/api/update/install', agentUiOnly, Controllers.updateInstall);
        app.post('/api/update/skip', agentUiOnly, Controllers.updateSkip);

        app.get('/api/status', agentUiOnly, Controllers.requireAuth, Controllers.getStatus);
        app.post('/config', agentUiOnly, Controllers.requireAuth, Controllers.saveConfig);
        app.get('/api/printers', agentUiOnly, Controllers.getPrinters);

        app.get('/api/doctor/diagnose', agentUiOnly, Controllers.requireAuth, Controllers.diagnose);
        app.post('/api/doctor/fix', agentUiOnly, Controllers.requireAuth, Controllers.fix);
        app.post('/api/test-print', agentUiOnly, Controllers.requireAuth, Controllers.testPrint);

        app.get('*', (req, res) => {
            res.sendFile(path.join(staticPath, 'login.html'));
        });

        // http.createServer (não app.listen) — necessário para acoplar o WS server
        // na mesma porta. Mesma origem, mesmo socket TCP, sem CORS extra.
        const httpServer = http.createServer(app);
        wsBroadcast.attach(httpServer, { version: AGENT_VERSION });

        httpServer.listen(CONSTANTS.HTTP_PORT, '127.0.0.1', () => {
            logger.info('SERVER', `Interface Local e API Direta + WS rodando em 127.0.0.1:${CONSTANTS.HTTP_PORT}`);
        });

        httpServer.on('error', (e) => {
            logger.error('SERVER', 'Erro fatal ao iniciar servidor HTTP', e.message);
            if (e.code === 'EADDRINUSE') {
                logger.error('SERVER', `Porta ${CONSTANTS.HTTP_PORT} está em uso. Provável instância zumbi.`);
            }
        });
    }
}

module.exports = new Server();
