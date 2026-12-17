/**
 * v3.11.1 — chave pública nova do Supabase.
 *
 * A chave anon antiga (JWT) para de funcionar no fim de 2026 e será desligada antes disso.
 * O agent passa a usar a publishable (sb_publishable_), que só o supabase-js 2.119+ trata.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CONSTANTS = require('../src/config/constants');

test('agent usa a chave pública nova, nunca a anon antiga em JWT', () => {
    assert.match(CONSTANTS.SUPABASE_ANON_KEY, /^sb_publishable_[A-Za-z0-9_-]+$/);
    assert.ok(!CONSTANTS.SUPABASE_ANON_KEY.startsWith('eyJ'));
});

test('agent nunca carrega chave secreta', () => {
    const fonte = fs.readFileSync(path.join(ROOT, 'src/config/constants.js'), 'utf8');
    assert.ok(!/sb_secret_|service_role/.test(fonte));
});

test('supabase-js instalado entende a chave nova (2.119 ou mais nova)', () => {
    const pacote = path.join(ROOT, 'node_modules', '@supabase', 'supabase-js', 'package.json');
    const versao = JSON.parse(fs.readFileSync(pacote, 'utf8')).version;
    const [maior, menor] = versao.split('.').map(Number);
    assert.ok(maior > 2 || (maior === 2 && menor >= 119), `supabase-js ${versao}`);
});
