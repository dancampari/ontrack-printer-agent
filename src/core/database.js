const state = require('../config/state');
const logger = require('../utils/logger');
const auth = require('./auth'); // Para acessar o client supabase

/** Trabalho "processing" parado há mais que isso é considerado abandonado (agent fechou no meio). */
const STALE_JOB_MS = 10 * 60 * 1000;

class Database {
    get supabase() {
        return auth.client;
    }

    /**
     * Sincroniza a configuração da impressora do Cloud para o Local.
     */
    async syncConfig() {
        if (!state.isAuthenticated()) {
            logger.error('DB', 'Tentativa de sync sem autenticação.');
            return false;
        }

        try {
            logger.info('DB', `Buscando configurações para empresa: ${state.companyId}...`);

            const { data, error } = await this.supabase
                .from('printer_settings')
                .select('*')
                .eq('company_id', state.companyId)
                .maybeSingle();

            if (error) {
                logger.error('DB', 'Erro ao buscar printer_settings', error.message);
                return false; // Falha de rede/banco
            }

            if (data) {
                // Configuração existe no banco
                state.setConfig(data);
                logger.info('DB', 'Configurações sincronizadas com sucesso.');
                return true;
            } else {
                // Configuração não existe
                logger.warn('DB', 'Nenhuma configuração encontrada no servidor.');
                return true; // Sucesso (simplesmente não tem config)
            }
        } catch (e) {
            logger.error('DB', 'Exceção no Sync', e.message);
            return false;
        }
    }

    /**
     * Salva a configuração local no Cloud (UPSERT manual).
     */
    async saveConfig(newConfig) {
        if (!state.isAuthenticated()) throw new Error("Não autenticado");

        const payload = {
            company_id: state.companyId,
            name: newConfig.printerName || state.currentConfig.printerName,
            printer_type: newConfig.printerType,
            printer_identifier: newConfig.printerIdentifier, // IP ou Nome USB
            updated_at: new Date()
        };

        try {
            // Estratégia Safe Upsert (Check -> Insert/Update)
            // para evitar erro se não houver UNIQUE CONSTRAINT no company_id

            const { data: existing } = await this.supabase
                .from('printer_settings')
                .select('id')
                .eq('company_id', state.companyId)
                .maybeSingle();

            let error;
            if (existing) {
                // Update
                const res = await this.supabase
                    .from('printer_settings')
                    .update(payload)
                    .eq('id', existing.id);
                error = res.error;
            } else {
                // Insert
                const res = await this.supabase
                    .from('printer_settings')
                    .insert([payload]);
                error = res.error;
            }

            if (error) throw error;

            // Atualiza estado local imediatamente
            state.setConfig(payload);
            logger.info('DB', 'Configurações salvas no servidor.');
            return true;
        } catch (e) {
            logger.error('DB', 'Erro ao salvar config', e.message);
            throw e;
        }
    }
    async sendHeartbeat() {
        if (!state.isAuthenticated()) return;

        try {
            // Como o supabase-js não aceita 'now()' facilmente em .update(),
            // usamos o ISO atual, mas vamos aumentar a tolerância no frontend.
            await this.supabase
                .from('printer_settings')
                .update({ last_seen: new Date().toISOString() })
                .eq('company_id', state.companyId);
        } catch (e) {
            // Silent error
        }
    }

    /**
     * SECURITY (v3.9.7) — publica o agent_token em printer_settings para que
     * o frontend autenticado da empresa consiga ler e enviá-lo nos headers de
     * impressão direta. RLS na tabela garante isolamento por company_id.
     *
     * Cria a linha se não existir (caso o user nunca tenha configurado
     * impressora antes — sem isso, frontend não tem onde ler o token).
     */
    async syncAgentToken(token) {
        if (!state.isAuthenticated()) return false;
        try {
            const { data: existing, error: readErr } = await this.supabase
                .from('printer_settings')
                .select('id, agent_token')
                .eq('company_id', state.companyId)
                .maybeSingle();
            if (readErr) {
                logger.warn('DB', 'syncAgentToken: falha ao ler printer_settings', readErr.message);
                return false;
            }

            if (existing) {
                if (existing.agent_token === token) return true;
                const { error } = await this.supabase
                    .from('printer_settings')
                    .update({ agent_token: token, updated_at: new Date().toISOString() })
                    .eq('id', existing.id);
                if (error) {
                    logger.warn('DB', 'syncAgentToken: update falhou', error.message);
                    return false;
                }
                logger.info('DB', 'agent_token atualizado em printer_settings.');
            } else {
                const { error } = await this.supabase
                    .from('printer_settings')
                    .insert([{
                        company_id: state.companyId,
                        agent_token: token,
                        updated_at: new Date().toISOString(),
                    }]);
                if (error) {
                    logger.warn('DB', 'syncAgentToken: insert falhou', error.message);
                    return false;
                }
                logger.info('DB', 'agent_token criado em printer_settings.');
            }
            return true;
        } catch (e) {
            logger.warn('DB', 'syncAgentToken: exceção', e.message);
            return false;
        }
    }

    /**
     * v3.9.10 (item 10 da auditoria): reserva o trabalho antes de imprimir.
     * Só um agent consegue: a atualização exige que o trabalho ainda esteja
     * "pending" — ou "processing" parado há mais de STALE_JOB_MS (o agent que o
     * pegou fechou no meio). Devolve true se a reserva foi nossa.
     */
    async claimJob(id) {
        if (!state.isAuthenticated()) return false;
        const limite = new Date(Date.now() - STALE_JOB_MS).toISOString();
        const { data, error } = await this.supabase
            .from('print_queue')
            .update({ status: 'processing', error_message: null, updated_at: new Date().toISOString() })
            .eq('id', id)
            .or(`status.eq.pending,and(status.eq.processing,updated_at.lt."${limite}")`)
            .select('id');
        if (error) throw new Error(error.message);
        return Array.isArray(data) && data.length > 0;
    }

    /**
     * Grava o status. Antes um erro de rede aqui passava em silêncio e o trabalho
     * ficava "processing" — e era impresso de novo no próximo ciclo. Agora tenta
     * algumas vezes e devolve se conseguiu.
     */
    async updateJobStatus(id, status, errorMsg = null, { tentativas = 3 } = {}) {
        if (!state.isAuthenticated()) return false;
        for (let i = 1; i <= tentativas; i++) {
            try {
                const { error } = await this.supabase
                    .from('print_queue')
                    .update({
                        status,
                        error_message: errorMsg,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', id);
                if (!error) return true;
                logger.warn('DB', `Status do job ${id} não gravado (tentativa ${i}/${tentativas})`, error.message);
            } catch (e) {
                logger.warn('DB', `Status do job ${id} não gravado (tentativa ${i}/${tentativas})`, e.message);
            }
            if (i < tentativas) await new Promise((r) => setTimeout(r, 1000 * i * i));
        }
        logger.error('DB', `Não foi possível gravar o status "${status}" do job ${id}.`);
        return false;
    }
}

module.exports = new Database();
module.exports.STALE_JOB_MS = STALE_JOB_MS;
