/**
 * v3.9.10 — itens 3, 8, 9 e 10 da auditoria de 30/11/2026.
 *
 *  3. Janela de impressão travada (CSP com hash, HTML limpo, sem navegação).
 *  8. Sessão regravada a cada renovação; senha não é mais guardada.
 *  9. Sair do agent encerra só a sessão deste computador.
 * 10. Trabalho reservado antes de imprimir; "processing" recente não volta à fila.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── 3. Janela de impressão ──────────────────────────────────────────────────

test('spooler: hash do script na CSP confere com o script (senão nada imprime)', () => {
    const { hashDoScript, hashNaPolitica } = require('../scripts/spooler-csp-hash');
    const html = ler('public/blank-spooler.html');
    assert.equal(hashNaPolitica(html), hashDoScript(html), 'rode: node scripts/spooler-csp-hash.js');
    // Com CRLF (git no Windows) o hash precisa ser o mesmo.
    assert.equal(hashDoScript(html.replace(/\r?\n/g, '\r\n')), hashDoScript(html));
});

test('spooler: CSP sem unsafe-inline para script, sem frames, sem rede além de imagens', () => {
    const html = ler('public/blank-spooler.html');
    const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
    assert.match(csp, /frame-src 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /base-uri 'none'/);
});

test('spooler: página limpa o HTML antes de desenhar', () => {
    const html = ler('public/blank-spooler.html');
    assert.match(html, /createElement\('template'\)/);
    for (const tag of ['script', 'iframe', 'object', 'embed', 'base', 'link', 'meta', 'form']) {
        assert.match(html, new RegExp(`PROIBIDOS = '[^']*\\b${tag}\\b`), `${tag} deve ser removido`);
    }
    assert.match(html, /nome\.indexOf\('on'\) === 0/, 'atributos on* removidos');
    assert.doesNotMatch(html, /container\.innerHTML = /);
});

test('spoolerGuard: reconhece só a página local do spooler', () => {
    const { isSpoolerUrl, SPOOLER_URL } = require('../src/utils/spoolerGuard');
    assert.equal(isSpoolerUrl(SPOOLER_URL), true);
    assert.equal(isSpoolerUrl(SPOOLER_URL + '#x'), true);
    assert.equal(isSpoolerUrl(SPOOLER_URL.replace(/^file:\/\/\/([A-Z]):/, (_, d) => `file:///${d.toLowerCase()}:`)), true);
    for (const url of ['https://evil.com/', 'http://127.0.0.1:9876/', 'file:///C:/outro.html', 'about:blank', '', null]) {
        assert.equal(isSpoolerUrl(url), false, String(url));
    }
});

test('spoolerGuard: nega navegação, redirecionamento e janelas novas', () => {
    const { lockSpooler, SPOOLER_URL } = require('../src/utils/spoolerGuard');
    const handlers = {};
    let openHandler = null;
    const wc = {
        on: (ev, fn) => { handlers[ev] = fn; },
        setWindowOpenHandler: (fn) => { openHandler = fn; },
        session: { setPermissionRequestHandler: () => {} },
    };
    const bloqueios = [];
    lockSpooler(wc, (motivo, url) => bloqueios.push([motivo, url]));

    let impedido = false;
    handlers['will-navigate']({ preventDefault: () => { impedido = true; } }, 'https://evil.com/');
    assert.equal(impedido, true);

    impedido = false;
    handlers['will-navigate']({ preventDefault: () => { impedido = true; } }, SPOOLER_URL);
    assert.equal(impedido, false, 'recarregar a própria página continua permitido');

    impedido = false;
    handlers['will-redirect']({ preventDefault: () => { impedido = true; } }, 'https://evil.com/');
    assert.equal(impedido, true);

    assert.deepEqual(openHandler({ url: 'https://evil.com/' }), { action: 'deny' });
    assert.ok(bloqueios.length >= 3);
});

test('main.js: spooler travado, sessão própria e impressora decidida pelo main', () => {
    const src = ler('main.js');
    assert.match(src, /lockSpooler\(persistentSpoolerWindow\.webContents/);
    assert.match(src, /partition: 'spooler'/);
    assert.match(src, /event\.sender !== persistentSpoolerWindow\.webContents/);
    assert.match(src, /pendingSpoolerJobs\.get\(id\)/);
    assert.match(src, /const \{ printerName, widthMicrons \} = job;/);
    // O handler é registrado uma vez só (fora de createPersistentSpooler).
    const create = src.slice(src.indexOf('function createPersistentSpooler'), src.indexOf('function registerSpoolerReadyHandler'));
    assert.doesNotMatch(create, /ipcMain\.on\('spooler-ready-to-print'/);
});

test('preloadSpooler: não repassa o evento IPC (event.sender) para a página', () => {
    const src = ler('preloadSpooler.js');
    assert.match(src, /\(_event, dados\) => callback\(dados\)/);
    assert.doesNotMatch(src, /ipcRenderer\.on\('inject-html-for-print', callback\)/);
    assert.match(src, /send\('spooler-ready-to-print', \{ id \}\)/);
});

// ── 8 e 9. Sessão e logout ──────────────────────────────────────────────────

test('auth: regrava a sessão a cada renovação e não guarda mais a senha', () => {
    const src = ler('src/core/auth.js');
    assert.match(src, /onAuthStateChange\(/);
    assert.match(src, /TOKEN_REFRESHED/);
    assert.doesNotMatch(src, /async saveCredentials\(/);
    assert.match(src, /writeFileSync\(SESSION_FILE, encrypted, \{ mode: 0o600 \}\)/);
    const controllers = ler('src/api/controllers.js');
    assert.doesNotMatch(controllers, /saveCredentials\(/);
    assert.match(controllers, /manterConectado: !!remember/);
});

test('auth: todo signOut é local (não derruba o usuário em outros aparelhos)', () => {
    const src = ler('src/core/auth.js');
    const chamadas = src.match(/signOut\([^)]*\)/g) || [];
    assert.ok(chamadas.length >= 2);
    for (const c of chamadas) assert.equal(c, "signOut({ scope: 'local' })");
});

// ── 10. Reimpressão ─────────────────────────────────────────────────────────

test('socket: não busca de novo trabalho "processing" recente', () => {
    const src = ler('src/core/socket.js');
    assert.doesNotMatch(src, /\.in\('status', \['pending', 'processing'\]\)/);
    assert.match(src, /status\.eq\.pending,and\(status\.eq\.processing,updated_at\.lt\./);
});

test('agent: reserva o trabalho antes de imprimir e lembra o que já imprimiu', () => {
    const src = ler('agent.js');
    const job = src.slice(src.indexOf('const processJob'), src.indexOf('const runQueue'));
    assert.match(job, /database\.claimJob\(id\)/);
    assert.ok(job.indexOf('claimJob') < job.indexOf("job_type === 'pdf'"), 'reserva vem antes de imprimir');
    assert.doesNotMatch(job, /updateJobStatus\(id, 'processing'\)/);
    assert.match(job, /printedJobIds\.set\(id/);
    assert.match(src, /if \(printedJobIds\.has\(job\.id\)\)/);
});

function fakeSupabase(resposta) {
    const chamadas = [];
    const cadeia = {
        update(v) { chamadas.push(['update', v]); return cadeia; },
        eq(c, v) { chamadas.push(['eq', c, v]); return cadeia; },
        or(f) { chamadas.push(['or', f]); return cadeia; },
        select(c) { chamadas.push(['select', c]); return Promise.resolve(resposta); },
        then(ok, erro) { return Promise.resolve(resposta).then(ok, erro); },
    };
    return { chamadas, from: (t) => { chamadas.push(['from', t]); return cadeia; } };
}

test('database.claimJob: só reserva se ainda estiver pending (ou processing abandonado)', async () => {
    const auth = require('../src/core/auth');
    const state = require('../src/config/state');
    const database = require('../src/core/database');
    const original = auth.client;
    state.setSession({ access_token: 'x' }, {}, 'empresa-1');
    try {
        let fake = fakeSupabase({ data: [{ id: 'j1' }], error: null });
        auth.client = fake;
        assert.equal(await database.claimJob('j1'), true);
        const or = fake.chamadas.find((c) => c[0] === 'or')[1];
        assert.match(or, /^status\.eq\.pending,and\(status\.eq\.processing,updated_at\.lt\."\d{4}-/);
        assert.deepEqual(fake.chamadas.find((c) => c[0] === 'eq'), ['eq', 'id', 'j1']);
        assert.equal(fake.chamadas.find((c) => c[0] === 'update')[1].status, 'processing');

        fake = fakeSupabase({ data: [], error: null });
        auth.client = fake;
        assert.equal(await database.claimJob('j1'), false, 'outro agent já pegou');

        auth.client = fakeSupabase({ data: null, error: { message: 'rede' } });
        await assert.rejects(() => database.claimJob('j1'), /rede/);
    } finally {
        auth.client = original;
        state.reset();
    }
});

test('database.updateJobStatus: tenta de novo quando a gravação falha', async () => {
    const auth = require('../src/core/auth');
    const state = require('../src/config/state');
    const database = require('../src/core/database');
    const original = auth.client;
    state.setSession({ access_token: 'x' }, {}, 'empresa-1');
    let tentativas = 0;
    auth.client = {
        from: () => ({
            update: () => ({
                eq: () => {
                    tentativas++;
                    return Promise.resolve(tentativas < 2 ? { error: { message: 'rede' } } : { error: null });
                },
            }),
        }),
    };
    try {
        assert.equal(await database.updateJobStatus('j1', 'printed', null, { tentativas: 3 }), true);
        assert.equal(tentativas, 2);
    } finally {
        auth.client = original;
        state.reset();
    }
});
