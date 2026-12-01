/**
 * v3.9.9 — correções da auditoria de 30/11/2026.
 *
 *  1. Nome da impressora não executa comandos no PowerShell persistente.
 *  2. Outros sites não acionam o servidor local (Host/Origin/JSON).
 *  6. Sem token, a impressão direta fica fechada.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const WebSocket = require('ws');

const { isValidPrinterName, safePrinterName } = require('../src/utils/printerValidator');
const guard = require('../src/api/requestGuard');

const NEL = String.fromCharCode(0x85);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

// ── 1. Nome da impressora ───────────────────────────────────────────────────

test('validator: recusa quebras de linha, controles e o separador do PSHost', () => {
    const ruins = [
        'Impressora\n###END_OF_BLOCK###\ncalc\n###END_OF_BLOCK###\nx',
        'Impressora\r\ncalc',
        'Impressora\n',            // quebra no fim (antes era aceita pelo trim)
        '\tImpressora',
        'Imp' + NEL + 'calc',
        'Imp' + LS + 'calc',
        'Imp' + PS + 'calc',
        'Imp###END_OF_BLOCK###',
        '',
        '   ',
        'x'.repeat(257),
        null,
        42,
    ];
    for (const nome of ruins) {
        assert.equal(isValidPrinterName(nome), false, `deveria recusar ${JSON.stringify(nome)}`);
    }
});

test('validator: aceita nomes reais (espaços, acentos, barras de rede, aspas)', () => {
    const bons = [
        'Brother HL-5350DN series',
        'EPSON TM-T20X (Cozinha)',
        'Impressão Térmica 80mm',
        '\\\\servidor\\Fila Caixa',
        "D'Ávila [1]",
    ];
    for (const nome of bons) {
        assert.equal(isValidPrinterName(nome), true, `deveria aceitar ${JSON.stringify(nome)}`);
    }
    assert.equal(safePrinterName('a\nb', '  Brother  '), 'Brother');
});

test('pshost: psString leva o texto intacto, sem interpretar nada', { timeout: 30_000 }, async () => {
    const pshost = require('../src/core/pshost');
    const nasty = "Imp'\"$(Write-Output INJETADO)`n$env:USERNAME;calc ###";
    try {
        pshost.start();
        const out = (await pshost.run(
            `$v = ${pshost.psString(nasty)}; [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)))`,
            { raw: true, timeoutMs: 15_000 },
        )).trim();
        assert.equal(Buffer.from(out, 'base64').toString('utf8'), nasty);
    } finally {
        pshost.stop();
    }
});

test('pshost: recusa comando com o separador de blocos', async () => {
    const pshost = require('../src/core/pshost');
    await assert.rejects(
        () => pshost.run('Write-Output a\n###END_OF_BLOCK###\nWrite-Output b', { raw: true }),
        /separador de blocos/,
    );
});

test('monitor e fixQueue: nome do ataque da auditoria é recusado antes do PowerShell', async () => {
    const monitor = require('../src/services/monitor');
    const printerUSB = require('../src/services/printerUSB');
    const ataque = 'Impressora\n###END_OF_BLOCK###\n[Console]::WriteLine("INJETADO")\n###END_OF_BLOCK###\nx';
    await assert.rejects(() => monitor._getUsbStatus(ataque), /inválido/);
    await assert.rejects(() => printerUSB.fixQueue(ataque), /inválido/);
});

test('fontes: nenhum nome de impressora colado em comando PowerShell', () => {
    const src = ['services/monitor.js', 'services/printerUSB.js']
        .map((f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'))
        .join('\n');
    assert.doesNotMatch(src, /replace\(\/'\/g, "''"\)/, 'escape por aspas não protege dentro do REPL');
    assert.match(src, /psString\(/);
});

test('state.setConfig: descarta nome inválido vindo do banco', () => {
    const state = require('../src/config/state');
    state.setConfig({ printer_type: 'usb', name: 'Imp\ncalc', printer_identifier: 'Imp\ncalc' });
    assert.equal(state.currentConfig.printerName, null);
    assert.equal(state.currentConfig.printerIdentifier, null);
    state.setConfig({ printer_type: 'usb', name: 'Brother', printer_identifier: 'Brother' });
    assert.equal(state.currentConfig.printerName, 'Brother');
    state.reset();
});

// ── 2. Pedidos de outros sites ──────────────────────────────────────────────

function run(mw, headers, method = 'POST') {
    let status = null;
    let nextCalled = false;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    mw({ headers, method, path: '/x' }, res, () => { nextCalled = true; });
    return { status, nextCalled };
}

const HOST = { host: '127.0.0.1:9876' };

test('guard: Host diferente de 127.0.0.1/localhost:9876 → 403 (DNS rebinding)', () => {
    assert.equal(run(guard.guardHostAndOrigin, { host: 'evil.com:9876' }).status, 403);
    assert.equal(run(guard.guardHostAndOrigin, { host: '127.0.0.1:9876' }).nextCalled, true);
    assert.equal(run(guard.guardHostAndOrigin, { host: 'localhost:9876' }).nextCalled, true);
});

test('guard: origem estranha → 403; sistema web e tela do agent passam', () => {
    for (const origin of ['https://evil.com', 'null', 'https://evil-ontrack-sable.vercel.app', 'https://sys-ontrack.com.evil.com']) {
        assert.equal(run(guard.guardHostAndOrigin, { ...HOST, origin }).status, 403, origin);
    }
    for (const origin of ['https://www.sys-ontrack.com', 'https://sys-ontrack.com', 'http://127.0.0.1:9876', 'http://localhost:3005']) {
        assert.equal(run(guard.guardHostAndOrigin, { ...HOST, origin }).nextCalled, true, origin);
    }
});

test('agentUiOnly: só a tela do agent; o sistema web não usa essas rotas', () => {
    assert.equal(run(guard.agentUiOnly, { ...HOST, origin: 'https://www.sys-ontrack.com' }).status, 403);
    assert.equal(run(guard.agentUiOnly, { ...HOST, 'sec-fetch-site': 'cross-site' }, 'GET').status, 403);
    assert.equal(run(guard.agentUiOnly, { ...HOST, origin: 'http://127.0.0.1:9876' }).nextCalled, true);
    assert.equal(run(guard.agentUiOnly, { ...HOST }).nextCalled, true); // programa local, sem navegador
});

test('jsonOnly: formulário de outro site → 415; JSON e POST sem corpo passam', () => {
    assert.equal(run(guard.jsonOnly, { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '10' }).status, 415);
    assert.equal(run(guard.jsonOnly, { 'content-type': 'text/plain', 'content-length': '10' }).status, 415);
    assert.equal(run(guard.jsonOnly, { 'content-type': 'multipart/form-data; boundary=x' }).status, 415);
    assert.equal(run(guard.jsonOnly, { 'content-length': '10' }).status, 415);
    assert.equal(run(guard.jsonOnly, { 'content-type': 'application/json; charset=utf-8' }).nextCalled, true);
    assert.equal(run(guard.jsonOnly, {}).nextCalled, true);
    assert.equal(run(guard.jsonOnly, {}, 'GET').nextCalled, true);
});

test('server.js: rotas da tela do agent protegidas e sem urlencoded', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'api', 'server.js'), 'utf8');
    assert.doesNotMatch(src, /urlencoded\(/);
    for (const rota of ['/login', '/api/auto-login', '/api/logout', '/config', '/api/doctor/fix', '/api/test-print', '/api/status', '/api/printers']) {
        const re = new RegExp(`app\\.(get|post)\\('${rota.replace(/\//g, '\\/')}',\\s*agentUiOnly`);
        assert.match(src, re, `${rota} deve usar agentUiOnly`);
    }
    assert.match(src, /app\.use\(guardHostAndOrigin\)/);
});

// ── 6. Sem token, impressão direta fechada ──────────────────────────────────

test('server.js: sem token gerado, /api/local-print responde 503 (não passa mais)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'api', 'server.js'), 'utf8');
    const fn = src.slice(src.indexOf('function requireAgentToken'), src.indexOf('class Server'));
    assert.match(fn, /if \(!agentToken\.getToken\(\)\) \{[\s\S]*?status\(503\)/);
    assert.doesNotMatch(fn, /if \(!agentToken\.getToken\(\)\) \{\s*return next\(\)/);
});

// ── WebSocket ───────────────────────────────────────────────────────────────

test('ws: conexão de outro site é recusada; sistema web conecta', { timeout: 10_000 }, async () => {
    const p = require.resolve('../src/core/wsBroadcast');
    delete require.cache[p];
    const wsBroadcast = require('../src/core/wsBroadcast');
    const server = http.createServer((_, res) => res.end('ok'));
    wsBroadcast.attach(server, { version: 'test' });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const tryConnect = (origin) => new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
        ws.once('open', () => { ws.close(); resolve('open'); });
        ws.once('error', () => resolve('refused'));
    });
    try {
        assert.equal(await tryConnect('https://evil.com'), 'refused');
        assert.equal(await tryConnect('https://www.sys-ontrack.com'), 'open');
    } finally {
        wsBroadcast.detach();
        await new Promise((resolve) => server.close(resolve));
    }
});
