/**
 * printerValidator — defesa central do nome da impressora.
 *
 * 1. Contra "default printer fallback" do SO: webContents.print({ deviceName })
 *    com nome vazio/inválido usa a IMPRESSORA PADRÃO do Windows. Em ambientes
 *    compartilhados isso pode imprimir recibo OnTrack na impressora de outro setor.
 * 2. Contra injeção no PowerShell persistente (v3.9.9, auditoria 30/11/2026):
 *    o nome vem do banco e da tela do agent e entra em comandos do PSHost, que
 *    separa blocos por linha. Um nome com quebra de linha executava comandos.
 *    Agora o nome é recusado se tiver qualquer caractere de controle ou
 *    separador de linha, e os scripts recebem o nome codificado (ver
 *    pshost.psString), nunca colado no texto do comando.
 *
 * Usado em agent.js, main.js, controllers.js, monitor.js, printerUSB.js,
 * state.js e database.js. Cada camada valida porque um bug em uma não pode
 * vazar para a impressora padrão nem para o PowerShell.
 */

const MAX_PRINTER_NAME_LENGTH = 256;

// Controles ASCII (0x00–0x1F, 0x7F), controles C1 (0x80–0x9F, inclui NEL
// U+0085) e separadores de linha/parágrafo Unicode (U+2028, U+2029).
const FORBIDDEN_CHARS = new RegExp('[\x00-\x1f\x7f-\x9f' + String.fromCharCode(0x2028, 0x2029) + ']');

/**
 * Nome aceito: string não vazia, até 256 caracteres, sem caracteres de
 * controle nem separadores de linha (inclusive nas pontas, antes do trim).
 * Não restringe o resto: impressoras têm espaços, hífens, parênteses, barras
 * (\\servidor\fila), acentos etc.
 */
function isValidPrinterName(name) {
    if (typeof name !== 'string') return false;
    if (FORBIDDEN_CHARS.test(name)) return false;
    const trimmed = name.trim();
    if (!trimmed) return false;
    if (trimmed.length > MAX_PRINTER_NAME_LENGTH) return false;
    if (trimmed.includes('###END_OF_BLOCK###')) return false;
    return true;
}

/**
 * Devolve o primeiro candidato válido, já com trim aplicado. Retorna null se
 * NENHUM for válido — chamador DEVE rejeitar o job (não cair para default).
 *
 * Uso típico: safePrinterName(req.body.printerName, state.currentConfig.printerName)
 */
function safePrinterName(...candidates) {
    for (const c of candidates) {
        if (isValidPrinterName(c)) return c.trim();
    }
    return null;
}

module.exports = {
    isValidPrinterName,
    safePrinterName,
    MAX_PRINTER_NAME_LENGTH,
};
