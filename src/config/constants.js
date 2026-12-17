const CONSTANTS = {
    SUPABASE_URL: "https://dwkgbggxubtqdohntkyr.supabase.co",
    // Chave pública nova do Supabase (sb_publishable_). A anon antiga (JWT) deixa de
    // funcionar no fim de 2026. Pública por natureza: quem protege o banco é o RLS.
    SUPABASE_ANON_KEY: "sb_publishable_rdtU3PPaApOo8hGMx08-qw_FE96dyF3",

    // Configurações Padrão
    HTTP_PORT: 9876,
    RECONNECT_INTERVAL: 15000,
    MAX_RETRIES: 5
};

module.exports = CONSTANTS;
