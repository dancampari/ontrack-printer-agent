/**
 * spoolerGuard — trava a janela oculta que imprime os recibos (v3.9.10, item 3 da auditoria).
 *
 * Antes: um recibo com HTML preparado (gravado em print_queue por qualquer usuário da
 * empresa) podia levar essa janela para um site externo. Como o preload continua
 * exposto, o site passava a receber o HTML de todos os recibos seguintes.
 *
 * Agora, além da política de conteúdo da página (public/blank-spooler.html):
 *  - navegação, redirecionamento e janelas novas são negados;
 *  - o processo principal só manda recibo para a janela se ela ainda estiver na página
 *    local do spooler, e só aceita "pronto para imprimir" vindo dela.
 */

const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

const SPOOLER_FILE = path.join(__dirname, '..', '..', 'public', 'blank-spooler.html');
const SPOOLER_URL = pathToFileURL(SPOOLER_FILE).href;
const normalizar = (p) => path.normalize(p).toLowerCase();

/** A janela ainda está na página local do spooler? Compara caminhos, não texto de URL. */
function isSpoolerUrl(url) {
    if (typeof url !== 'string' || !url.toLowerCase().startsWith('file:')) return false;
    try {
        const u = new URL(url);
        u.hash = '';
        u.search = '';
        return normalizar(fileURLToPath(u)) === normalizar(SPOOLER_FILE);
    } catch {
        return false;
    }
}

/** Liga as travas no webContents da janela do spooler. `onBlocked(motivo, url)` é opcional. */
function lockSpooler(webContents, onBlocked = () => {}) {
    const bloquear = (motivo) => (event, url) => {
        const destino = typeof url === 'string' ? url : (event && event.url) || '';
        if (isSpoolerUrl(destino)) return;
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        onBlocked(motivo, destino);
    };
    webContents.on('will-navigate', bloquear('navegação'));
    webContents.on('will-redirect', bloquear('redirecionamento'));
    // Electron 25+: também navegação dentro de frames.
    webContents.on('will-frame-navigate', (event) => {
        if (event && event.isMainFrame === false) {
            event.preventDefault();
            onBlocked('frame', event.url || '');
        }
    });
    webContents.setWindowOpenHandler(({ url }) => {
        onBlocked('janela nova', url);
        return { action: 'deny' };
    });
    // Nenhuma permissão (câmera, notificações, área de transferência…) para o recibo.
    // A janela usa uma sessão própria (partition 'spooler'), então isso não afeta a tela do agent.
    try {
        webContents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    } catch { /* sem sessão em testes */ }
}

module.exports = { lockSpooler, isSpoolerUrl, SPOOLER_FILE, SPOOLER_URL };
