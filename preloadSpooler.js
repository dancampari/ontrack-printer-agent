const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronSpoolerAPI', {
    // v3.9.10: só os dados vão para a página. Repassar o evento expunha event.sender
    // (o ipcRenderer inteiro) ao HTML do recibo.
    onInjectHtml: (callback) => ipcRenderer.on('inject-html-for-print', (_event, dados) => callback(dados)),
    // v3.9.10: só o id volta; impressora e largura ficam com o processo principal.
    sendReadyToPrint: (id) => ipcRenderer.send('spooler-ready-to-print', { id })
});
