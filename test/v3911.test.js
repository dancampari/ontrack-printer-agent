/**
 * v3.9.11 — itens restantes da auditoria de 30/11/2026 (menos a assinatura do instalador).
 *
 *  7/12. Impressora de rede só na rede local; origens de desenvolvimento exatas.
 *    13. "Corrigir fila" apaga só os trabalhos deste usuário do Windows.
 * 15/16. Restos do LabelChef e do pkg removidos.
 *    17. E-mails mascarados no log; /api/health sem o estado do auto-update.
 *    18. Notas de versão lidas por DOMParser (documento inerte).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('isPrivateIPv4: só endereços da rede local', () => {
    const { isPrivateIPv4 } = require('../src/utils/printerValidator');
    for (const ip of ['192.168.0.50', '10.0.0.1', '172.16.5.4', '172.31.255.255', '169.254.1.1']) {
        assert.equal(isPrivateIPv4(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '200.1.2.3', '192.169.0.1', '256.1.1.1', 'impressora.local', '', null, '192.168.0.50:9100']) {
        assert.equal(isPrivateIPv4(ip), false, String(ip));
    }
});

test('printerNetwork e saveConfig recusam IP fora da rede local', () => {
    assert.match(ler('src/services/printerNetwork.js'), /if \(!isPrivateIPv4\(ip\)\) throw/);
    assert.match(ler('src/api/controllers.js'), /if \(!isPrivateIPv4\(printerIp\)\)/);
});

test('origens de desenvolvimento: só as portas do projeto', () => {
    const { isAllowedWebOrigin } = require('../src/api/requestGuard');
    assert.equal(isAllowedWebOrigin('http://localhost:3005'), true);
    assert.equal(isAllowedWebOrigin('http://localhost:3000'), true);
    assert.equal(isAllowedWebOrigin('http://127.0.0.1:3005'), true);
    for (const o of ['http://localhost:4000', 'http://localhost:8080', 'http://localhost', 'https://localhost:3005']) {
        assert.equal(isAllowedWebOrigin(o), false, o);
    }
});

test('fixQueue apaga só os trabalhos do usuário atual do Windows', () => {
    const src = ler('src/services/printerUSB.js');
    const fix = src.slice(src.indexOf('async fixQueue'));
    assert.match(fix, /Where-Object \{ \$_\.UserName -eq \$env:USERNAME \}/);
    assert.doesNotMatch(fix, /Get-PrintJob -PrinterName \$p -ErrorAction SilentlyContinue \| Remove-PrintJob/);
});

test('logger mascara e-mails', () => {
    const logger = require('../src/utils/logger');
    logger.info('TESTE', 'Tentativa de login para: fulano.silva@empresa.com.br');
    const ultima = logger.getBuffer().at(-1);
    assert.doesNotMatch(JSON.stringify(ultima), /fulano\.silva@/);
    assert.match(JSON.stringify(ultima), /fu\*\*\*@empresa\.com\.br/);
});

test('/api/health não expõe o estado do auto-update', () => {
    const src = ler('src/api/controllers.js');
    const health = src.slice(src.indexOf('health: (req, res)'), src.indexOf('getStatus:'));
    assert.doesNotMatch(health, /update:\s*state\.updateStatus/);
});

test('notas de versão: DOMParser em vez de innerHTML', () => {
    const src = ler('public/js/dashboard.js');
    const fn = src.slice(src.indexOf('function stripHtml'), src.indexOf('function escapeAttr'));
    assert.match(fn, /new DOMParser\(\)\.parseFromString/);
    assert.doesNotMatch(fn, /innerHTML/);
});

test('sem restos do LabelChef nem do pkg no código', () => {
    const arquivos = ['src/utils/logger.js', 'src/services/printerPDF.js', 'public/js/dashboard.js'];
    for (const f of arquivos) {
        assert.doesNotMatch(ler(f), /labelchef/i, f);
        assert.doesNotMatch(ler(f), /process\.pkg/, f);
    }
    assert.equal(fs.existsSync(path.join(ROOT, 'public', 'tray.html')), false, 'tray.html não era usado');
    assert.equal(JSON.parse(ler('package.json')).dependencies.pkg, undefined);
});

test('controllers: getStatus sem chave config duplicada', () => {
    const src = ler('src/api/controllers.js');
    const status = src.slice(src.indexOf('getStatus: (req, res)'), src.indexOf('saveConfig:'));
    assert.equal((status.match(/config: safeConfig/g) || []).length, 1);
});

// ── v3.10.0: Electron com suporte e pacote sem arquivos locais ──────────────

test('Electron com suporte (44+) e electron-updater atualizado', () => {
    const pkg = JSON.parse(ler('package.json'));
    const major = (v) => Number(String(v).replace(/^[^\d]*/, '').split('.')[0]);
    assert.ok(major(pkg.devDependencies.electron) >= 44, pkg.devDependencies.electron);
    assert.ok(major(pkg.devDependencies['electron-builder']) >= 26);
    const [, minor] = pkg.dependencies['electron-updater'].replace(/^[^\d]*/, '').split('.').map(Number);
    assert.ok(minor >= 8, pkg.dependencies['electron-updater']);
});

test('pacote não leva log local, scripts nem relatórios (.md)', () => {
    const files = JSON.parse(ler('package.json')).build.files;
    for (const f of ['!data/**', '!scripts/**', '!*.md', '!test/**']) assert.ok(files.includes(f), f);
});
