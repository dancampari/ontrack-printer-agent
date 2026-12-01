/**
 * Calcula o hash do script da janela de impressão (public/blank-spooler.html) e grava
 * na política de conteúdo (CSP). Rode depois de mudar o script:
 *
 *   node scripts/spooler-csp-hash.js
 *
 * Com --check, só confere (usado pelo teste).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ARQUIVO = path.join(__dirname, '..', 'public', 'blank-spooler.html');

function hashDoScript(html) {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    if (!m) throw new Error('blank-spooler.html sem <script> inline');
    // O navegador troca CRLF por LF antes de calcular o hash; o git pode entregar o
    // arquivo com CRLF no Windows. Normalizar aqui deixa o hash certo nos dois casos.
    const texto = m[1].replace(/\r\n?/g, '\n');
    return `sha256-${crypto.createHash('sha256').update(texto, 'utf8').digest('base64')}`;
}

function hashNaPolitica(html) {
    const m = html.match(/script-src '([^']+)'/);
    return m ? m[1] : null;
}

if (require.main === module) {
    const html = fs.readFileSync(ARQUIVO, 'utf8');
    const certo = hashDoScript(html);
    if (process.argv.includes('--check')) {
        const atual = hashNaPolitica(html);
        if (atual !== certo) {
            console.error(`Hash desatualizado: ${atual} (esperado ${certo})`);
            process.exit(1);
        }
        console.log('Hash do spooler em dia.');
    } else {
        const novo = html.replace(/script-src '[^']+'/, `script-src '${certo}'`);
        fs.writeFileSync(ARQUIVO, novo);
        console.log(`Gravado: ${certo}`);
    }
}

module.exports = { hashDoScript, hashNaPolitica, ARQUIVO };
