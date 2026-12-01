const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');
const CONSTANTS = require('../config/constants');
const state = require('../config/state');
const logger = require('../utils/logger');

// Init Supabase Client
const supabase = createClient(CONSTANTS.SUPABASE_URL, CONSTANTS.SUPABASE_ANON_KEY);

// IPC Promise Manager for SafeStorage
const pendingRequests = new Map();

// Helper para gerar IDs únicos para IPC
const generateId = () => Math.random().toString(36).substring(7);

// Listener do IPC
process.on('message', (msg) => {
    if (msg.type === 'ENCRYPT_RESULT' || msg.type === 'DECRYPT_RESULT') {
        const resolver = pendingRequests.get(msg.id);
        if (resolver) {
            if (msg.success) resolver.resolve(msg.data);
            else resolver.reject(new Error(msg.error));
            pendingRequests.delete(msg.id);
        }
    }
});

/**
 * Solicita encriptação ao Processo Principal (Electron)
 */
function safeEncrypt(text) {
    return new Promise((resolve, reject) => {
        if (!process.send) return reject(new Error('IPC não disponível'));
        const id = generateId();
        pendingRequests.set(id, { resolve, reject });
        process.send({ type: 'ENCRYPT', id, data: text });

        // Timeout de segurança
        setTimeout(() => {
            if (pendingRequests.has(id)) {
                pendingRequests.delete(id);
                reject(new Error('Timeout na encriptação'));
            }
        }, 5000);
    });
}

/**
 * Solicita decriptação ao Processo Principal (Electron)
 */
function safeDecrypt(hex) {
    return new Promise((resolve, reject) => {
        if (!process.send) return reject(new Error('IPC não disponível'));
        const id = generateId();
        pendingRequests.set(id, { resolve, reject });
        process.send({ type: 'DECRYPT', id, dataHex: hex });

        setTimeout(() => {
            if (pendingRequests.has(id)) {
                pendingRequests.delete(id);
                reject(new Error('Timeout na decriptação'));
            }
        }, 5000);
    });
}

const SESSION_FILE = path.join(logger.getLogPath(), '..', 'session.secure');

class Auth {
    constructor() {
        this.client = supabase;
        // v3.9.10: "Manter conectado". Com ele ligado, a sessão fica em disco e é
        // regravada a cada renovação; desligado, nada fica salvo.
        this.manterConectado = false;

        // v3.9.10 (item 8 da auditoria): o Supabase troca o refresh token a cada
        // renovação (~1h) e o antigo deixa de valer. Antes a sessão só era gravada no
        // login, então no boot seguinte a sessão em disco já estava vencida e o agent
        // dependia da senha guardada. Agora cada renovação é gravada.
        supabase.auth.onAuthStateChange((event, session) => {
            if (!session || !this.manterConectado) return;
            if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
                this.persistSession(session).catch(() => {});
            }
        });
    }

    async init() {
        logger.info('AUTH', 'Inicializando módulo de autenticação...');
        try {
            if (fs.existsSync(SESSION_FILE)) {
                const encrypted = fs.readFileSync(SESSION_FILE, 'utf8');
                logger.info('AUTH', 'Sessão encontrada em disco. Tentando decriptar...');

                let sessionJson;
                try {
                    sessionJson = await safeDecrypt(encrypted);
                } catch (e) {
                    logger.error('AUTH', 'Falha ao decriptar sessão (chave inválida ou ambiente diferente).', e.message);
                    return false;
                }

                // Parse da sessão
                let sessionData;
                try {
                    sessionData = JSON.parse(sessionJson);
                } catch (e) {
                    // Fallback: se não for JSON, assume que é só o access_token (compatibilidade)
                    sessionData = { access_token: sessionJson, refresh_token: sessionJson };
                }

                // Restaura a sessão no cliente Supabase. Se o access token venceu, o
                // setSession renova e a sessão nova é gravada logo abaixo.
                this.manterConectado = true;
                const { data: restoredSession, error: sessionError } = await supabase.auth.setSession({
                    access_token: sessionData.access_token,
                    refresh_token: sessionData.refresh_token
                });

                if (sessionError || !restoredSession.user) {
                    logger.warn('AUTH', 'Token expirado ou inválido.', sessionError ? sessionError.message : '');
                    await this.logout();
                    return false; // Precisa relogar
                }
                // Grava já a sessão restaurada (pode ter sido renovada agora).
                if (restoredSession.session) await this.persistSession(restoredSession.session);

                // Sessão válida! Agora busca o context (company_id)
                logger.info('AUTH', 'Sessão restaurada para usuário:', restoredSession.user.email);
                return await this.loadUserContext(restoredSession.user);
            }
        } catch (e) {
            logger.error('AUTH', 'Erro na inicialização da auth', e.message);
        }
        return false;
    }

    async login(email, password, { manterConectado = true } = {}) {
        logger.info('AUTH', `Tentativa de login para: ${email}`);

        const { data, error } = await supabase.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            logger.warn('AUTH', 'Falha no login', error.message);
            throw error;
        }

        // Login Sucesso
        const success = await this.loadUserContext(data.user);
        if (success) {
            this.manterConectado = !!manterConectado;
            if (this.manterConectado) {
                // Salva sessão completa (access + refresh tokens) para persistência longa
                await this.persistSession(data.session);
            } else {
                this.removeSessionFile();
            }
        }
        return success;
    }

    async loadUserContext(user) {
        // Busca o Usuário para pegar o tenant_id
        const { data: profile, error } = await supabase
            .from('users')
            .select('*')
            .eq('id', user.id)
            .single();

        if (error || !profile) {
            logger.error('AUTH', 'Usuário sem perfil vinculado. ' + (error ? error.message : ''));
            return false;
        }

        if (!profile.tenant_id) {
            logger.error('AUTH', 'CRÍTICO: Usuário não tem empresa (tenant_id) vinculada. Acesso negado.');
            await supabase.auth.signOut({ scope: 'local' });
            return false;
        }

        // Busca o nome da empresa em configuracoes_sistema (coluna company, campo nome no JSON)
        let companyName = profile.company || null;
        const { data: configRow } = await supabase
            .from('configuracoes_sistema')
            .select('company')
            .eq('tenant_id', profile.tenant_id)
            .maybeSingle();

        if (configRow && configRow.company) {
            try {
                const company = typeof configRow.company === 'string' ? JSON.parse(configRow.company) : configRow.company;
                companyName = company?.nome || company?.name || companyName;
            } catch (e) {
                logger.warn('AUTH', 'JSON company inválido em configuracoes_sistema', e.message);
            }
        }

        const profileWithCompany = { ...profile, company_name: companyName };

        // Atualiza estado global
        // Precisamos reconstruir um objeto "session" mínimo se viemos do persistence (apenas token)
        // Se viemos do login, temos data.session completo.
        // Aqui simplificamos usando o user e company.
        state.setSession({ access_token: 'valid' }, profileWithCompany, profile.tenant_id);

        logger.info('AUTH', `Contexto carregado. Empresa: ${companyName || profile.tenant_id} (ID: ${profile.tenant_id})`);
        return true;
    }

    async persistSession(session) {
        try {
            // Salva a sessão completa como JSON
            const sessionJson = JSON.stringify({
                access_token: session.access_token,
                refresh_token: session.refresh_token
            });
            const encrypted = await safeEncrypt(sessionJson);
            fs.writeFileSync(SESSION_FILE, encrypted, { mode: 0o600 });
            logger.info('AUTH', 'Sessão salva em disco com segurança (SafeStorage).');
        } catch (e) {
            logger.error('AUTH', 'Falha ao salvar sessão em disco', e.message);
        }
    }

    removeSessionFile() {
        try { if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE); } catch { /* ignore */ }
    }

    async logout() {
        // v3.9.10 (item 9 da auditoria): scope 'local' encerra só a sessão deste
        // agent. O padrão (global) derrubava o mesmo usuário no navegador e no celular.
        this.manterConectado = false;
        try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* sem rede: limpa local mesmo assim */ }
        state.reset();
        this.removeSessionFile();
        logger.info('AUTH', 'Logout efetuado.');
    }

    // --- Credential Persistence (Remember Me) ---

    getCredentialsPath() {
        return path.join(logger.getLogPath(), '..', 'credentials.secure');
    }

    // v3.9.10: a senha não é mais guardada. "Manter conectado" usa só a sessão
    // (regravada a cada renovação). loadLegacyCredentials lê o arquivo antigo de quem
    // atualizou, uma única vez, para entrar sem pedir a senha; depois ele é apagado.
    async loadLegacyCredentials() {
        try {
            const filePath = this.getCredentialsPath();
            if (!fs.existsSync(filePath)) return null;

            const encrypted = fs.readFileSync(filePath, 'utf8');
            const decrypted = await safeDecrypt(encrypted);
            return JSON.parse(decrypted);
        } catch (e) {
            logger.warn('AUTH', 'Não foi possível carregar credenciais salvas (pode estar vazio ou corrompido).');
            return null;
        }
    }

    async clearCredentials() {
        try {
            const filePath = this.getCredentialsPath();
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                logger.info('AUTH', 'Credenciais salvas removidas.');
            }
        } catch (e) {
            logger.error('AUTH', 'Erro ao limpar credenciais:', e.message);
        }
    }
}

// Exporta a instância como default + helpers IPC para outros módulos que
// precisam de criptografia em disco (agentToken).
const authInstance = new Auth();
module.exports = authInstance;
module.exports.safeEncrypt = safeEncrypt;
module.exports.safeDecrypt = safeDecrypt;
