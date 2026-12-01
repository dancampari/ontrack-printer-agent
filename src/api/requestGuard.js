/**
 * requestGuard — quem pode falar com o servidor local (127.0.0.1:9876).
 *
 * v3.9.9 (auditoria 30/11/2026). Antes, o CORS só impedia outro site de LER a
 * resposta: o pedido era executado mesmo assim. Um site qualquer aberto no
 * navegador conseguia deslogar o agent, logá-lo em outra conta, trocar a
 * impressora ou mandar atualizar. Agora:
 *
 *  1. Host precisa ser 127.0.0.1:PORTA ou localhost:PORTA. Bloqueia DNS
 *     rebinding (um domínio externo que passa a apontar para 127.0.0.1).
 *  2. Origem fora da lista → 403. Sem origem (programa local, Electron) passa.
 *  3. Rotas da tela do agent (login, logout, config, doctor, teste, update,
 *     status) só aceitam a própria tela do agent. O sistema web não usa
 *     nenhuma delas.
 *  4. POST com corpo só em JSON. Formulário de outro site (urlencoded,
 *     multipart, text/plain) é recusado com 415.
 *
 * As rotas que o sistema web usa (/api/local-print*) continuam exigindo o
 * X-Agent-Token (ver requireAgentToken em server.js).
 */

const CONSTANTS = require('../config/constants');
const logger = require('../utils/logger');

const PORT = CONSTANTS.HTTP_PORT;

const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const AGENT_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const DEV_ORIGINS = new Set(
    [3000, 3005].flatMap((porta) => [`http://localhost:${porta}`, `http://127.0.0.1:${porta}`])
);

/** Origens do sistema web que podem pedir impressão direta. */
function isAllowedWebOrigin(origin) {
    if (typeof origin !== 'string' || !origin) return false;
    if (AGENT_ORIGINS.has(origin)) return true;
    if (origin === 'https://sys-ontrack.com') return true;
    if (/^https:\/\/[a-z0-9-]+\.sys-ontrack\.com$/.test(origin)) return true;
    if (origin === 'https://ontrack-sable.vercel.app') return true;
    // Desenvolvimento local do sistema web (next dev): só as portas do projeto.
    // v3.9.11 (item 12): antes qualquer porta de localhost passava.
    if (DEV_ORIGINS.has(origin)) return true;
    return false;
}

function isAllowedHost(host) {
    return typeof host === 'string' && ALLOWED_HOSTS.has(host.toLowerCase());
}

function deny(res, status, error) {
    return res.status(status).json({ ok: false, error });
}

/** Middleware global: Host e Origin. */
function guardHostAndOrigin(req, res, next) {
    if (!isAllowedHost(req.headers.host)) {
        logger.warn('GUARD', `Host recusado: ${String(req.headers.host).slice(0, 80)} em ${req.method} ${req.path}`);
        return deny(res, 403, 'Host não permitido.');
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !isAllowedWebOrigin(origin)) {
        logger.warn('GUARD', `Origem recusada: ${String(origin).slice(0, 80)} em ${req.method} ${req.path}`);
        return deny(res, 403, 'Origem não permitida.');
    }
    next();
}

/** Só a tela do próprio agent (ou um programa local sem navegador). */
function agentUiOnly(req, res, next) {
    const origin = req.headers.origin;
    if (origin !== undefined && !AGENT_ORIGINS.has(origin)) {
        logger.warn('GUARD', `Rota da tela do agent chamada por ${String(origin).slice(0, 80)}: ${req.method} ${req.path}`);
        return deny(res, 403, 'Rota disponível só na tela do OnTrack Agent.');
    }
    // GET sem Origin vindo de outro site (img/script) chega marcado como cross-site.
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site' || site === 'same-site') {
        return deny(res, 403, 'Rota disponível só na tela do OnTrack Agent.');
    }
    next();
}

/** POST com corpo precisa ser JSON. POST sem corpo (botões) passa. */
function jsonOnly(req, res, next) {
    if (req.method !== 'POST') return next();
    const type = req.headers['content-type'];
    if (type === undefined) {
        const length = Number(req.headers['content-length'] || 0);
        if (length === 0 && !req.headers['transfer-encoding']) return next();
        return deny(res, 415, 'Envie o corpo em JSON.');
    }
    if (!/^application\/json(\s*;|$)/i.test(type)) {
        return deny(res, 415, 'Envie o corpo em JSON.');
    }
    next();
}

/**
 * Para o WebSocket: mesma regra de Host e Origin. `port` é a porta em que o
 * servidor realmente escuta (nos testes, uma porta efêmera).
 */
function isAllowedUpgrade(req, port = PORT) {
    const host = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
    const origin = req.headers.origin;
    return origin === undefined || isAllowedWebOrigin(origin);
}

module.exports = {
    guardHostAndOrigin,
    agentUiOnly,
    jsonOnly,
    isAllowedWebOrigin,
    isAllowedUpgrade,
    AGENT_ORIGINS,
};
