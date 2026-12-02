/**
 * v3.11.0 — lote de recibos mais rápido, um trabalho por recibo (o corte da impressora
 * continua no fim de cada documento, como vem de fábrica).
 *
 *  - Janela de impressão acordada enquanto há recibo (60 quadros/s, sem estrangular) e
 *    de volta a 1 quadro/s com estrangulamento alguns segundos depois do último.
 *  - Intervalo entre trabalhos da fila: 150 ms (eram 500 ms).
 *  - Checagem da impressora antes de imprimir: no máximo uma vez a cada 15 s.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ler = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('spooler acorda a cada recibo e volta a dormir depois', () => {
    const main = ler('main.js');
    // Continua nascendo estrangulado (custo zero parado).
    assert.match(main, /backgroundThrottling:\s*true/);
    assert.match(main, /setFrameRate\(1\)/);
    // Acorda antes de mandar o recibo para a página.
    assert.match(main, /pendingSpoolerJobs\.set\(id, \{ printerName, widthMicrons \}\);\s*acordarSpooler\(\);/);
    assert.match(main, /function acordarSpooler\(\)[\s\S]*setBackgroundThrottling\(false\)[\s\S]*setFrameRate\(60\)/);
    // Volta a dormir depois do print (e sozinha, se a página não responder).
    assert.match(main, /\(success, failureReason\) => \{\s*agendarSonoDoSpooler\(\);/);
    assert.match(main, /function agendarSonoDoSpooler\(\)[\s\S]*setBackgroundThrottling\(true\)[\s\S]*setFrameRate\(1\)/);
    assert.match(main, /const SPOOLER_DORME_APOS_MS = \d+;/);
});

test('fila: 150 ms entre trabalhos e checagem da impressora no máximo a cada 15 s', () => {
    const agent = ler('agent.js');
    assert.match(agent, /const INTERVALO_ENTRE_JOBS_MS = 150;/);
    assert.match(agent, /setTimeout\(r, INTERVALO_ENTRE_JOBS_MS\)/);
    assert.doesNotMatch(agent, /setTimeout\(r, 500\)/);
    assert.match(agent, /const PRE_PRINT_REFRESH_MIN_MS = 15_000;/);
    assert.match(agent, /Date\.now\(\) - ultimaChecagem > PRE_PRINT_REFRESH_MIN_MS\) \{\s*monitor\.onDeviceChange\('pre-print'\)/);
});

test('cada recibo continua sendo um trabalho separado na impressora', () => {
    const controllers = ler('src/api/controllers.js');
    // O lote é empilhado item a item na fila, um trabalho por recibo.
    assert.match(controllers, /for \(const j of jobs\)[\s\S]*global\.enqueueLocalJob\(\{/);
});
