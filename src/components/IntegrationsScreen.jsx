// src/components/IntegrationsScreen.jsx
import { useState, useEffect, useCallback } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { clearGamepadFocus } from '../hooks/useGamepadNavigation';
import {
  getOpenSubtitlesStatus,
  saveAndConnectOpenSubtitles,
  testOpenSubtitlesConnection,
  disconnectOpenSubtitles,
  OPENSUBTITLES_LANGUAGES,
} from '../api/opensubtitles';
import {
  getOmdbStatus,
  saveAndTestOmdbKey,
  testOmdbConnection,
  disconnectOmdb,
  clearOmdbSessionCache,
} from '../api/omdb';

function EyeToggleIcon({ visible }) {
  if (visible) {
    return (
      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.9}
          d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18"
        />
      </svg>
    );
  }
  return (
    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.9}
        d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
      />
    </svg>
  );
}

function PlugIcon({ spinning = false }) {
  if (spinning) {
    return (
      <span className="w-3.5 h-3.5 border-2 border-white/80 border-t-transparent rounded-full animate-spin shrink-0" />
    );
  }
  return (
    <svg className="w-4 h-4 shrink-0 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.9}
        d="M9 3v4m6-4v4M7 7h10v3a5 5 0 01-10 0V7zm5 8v6"
      />
    </svg>
  );
}

export default function IntegrationsScreen({ onBack }) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [statusMessage, setStatusMessage] = useState(null); // { type: 'success' | 'error' | 'info', text: string }

  // Status seguro retornado pelo backend
  const [osStatus, setOsStatus] = useState(null);

  // Campos do formulário OpenSubtitles
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [preferredLanguage, setPreferredLanguage] = useState('pt-br');

  // Estados da integração OMDb API
  const [omdbStatus, setOmdbStatus] = useState(null);
  const [omdbApiKey, setOmdbApiKey] = useState('');
  const [showOmdbApiKey, setShowOmdbApiKey] = useState(false);
  const [omdbSubmitting, setOmdbSubmitting] = useState(false);
  const [omdbTesting, setOmdbTesting] = useState(false);
  const [omdbDisconnecting, setOmdbDisconnecting] = useState(false);

  const showNotification = useCallback((type, text) => {
    setStatusMessage({ type, text });
  }, []);

  const handleOpenExternalLink = useCallback(async (e, url) => {
    e.preventDefault();
    try {
      await openUrl(url);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, []);

  const loadStatus = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const [osRes, omdbRes] = await Promise.all([
          getOpenSubtitlesStatus().catch((err) => {
            console.error('Erro ao consultar OpenSubtitles:', err);
            return null;
          }),
          getOmdbStatus().catch((err) => {
            console.error('Erro ao consultar OMDb:', err);
            return null;
          }),
        ]);

        if (osRes) {
          setOsStatus(osRes);
          if (osRes.preferred_language) {
            setPreferredLanguage(osRes.preferred_language);
          }
          if (osRes.username) {
            setUsername(osRes.username);
          }
        }

        if (omdbRes) {
          setOmdbStatus(omdbRes);
        }
      } catch (err) {
        console.error('Erro ao carregar status das integrações:', err);
        showNotification('error', 'Falha ao carregar status das integrações.');
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [showNotification]
  );

  useEffect(() => {
    clearGamepadFocus();
    loadStatus();
  }, [loadStatus]);

  // Teclado Escape para voltar
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onBack]);

  const handleSaveAndConnect = async (e) => {
    if (e) e.preventDefault();
    setSubmitting(true);
    setStatusMessage(null);

    try {
      const updatedStatus = await saveAndConnectOpenSubtitles({
        apiKey: apiKey.trim() || null,
        username: username.trim() || null,
        password: password || null,
        preferredLanguage,
      });
      setOsStatus(updatedStatus);
      // Limpa os campos de senha da memória do componente após envio
      setPassword('');
      setApiKey('');
      showNotification(
        'success',
        updatedStatus.message || 'Configurações salvas e conexão estabelecida com sucesso!'
      );
    } catch (err) {
      console.error('Erro ao salvar OpenSubtitles:', err);
      showNotification(
        'error',
        typeof err === 'string' ? err : 'Erro ao conectar ao OpenSubtitles.com'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setStatusMessage(null);
    try {
      const result = await testOpenSubtitlesConnection();
      setOsStatus(result);
      showNotification('success', result.message || 'Conexão testada e funcionando perfeitamente!');
    } catch (err) {
      console.error('Erro ao testar conexão:', err);
      showNotification(
        'error',
        typeof err === 'string' ? err : 'Falha ao testar conexão com o OpenSubtitles.'
      );
    } finally {
      setTesting(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      !window.confirm(
        'Deseja realmente desconectar e remover as credenciais salvas do OpenSubtitles?'
      )
    ) {
      return;
    }
    setDisconnecting(true);
    setStatusMessage(null);
    try {
      const result = await disconnectOpenSubtitles();
      setOsStatus(result);
      setApiKey('');
      setUsername('');
      setPassword('');
      showNotification('info', result.message || 'Conta desconectada e credenciais removidas.');
    } catch (err) {
      console.error('Erro ao desconectar:', err);
      showNotification('error', typeof err === 'string' ? err : 'Erro ao desconectar conta.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSaveOmdb = async (e) => {
    if (e) e.preventDefault();
    const cleanKey = omdbApiKey.trim();
    if (!cleanKey) {
      showNotification('error', 'Digite a chave da API OMDb para validar e salvar.');
      return;
    }
    setOmdbSubmitting(true);
    setStatusMessage(null);

    try {
      const updatedStatus = await saveAndTestOmdbKey(cleanKey);
      setOmdbStatus(updatedStatus);
      setOmdbApiKey('');
      clearOmdbSessionCache();
      showNotification(
        'success',
        updatedStatus.message || 'Chave da OMDb API validada e salva com sucesso!'
      );
    } catch (err) {
      console.error('Erro ao salvar OMDb:', err);
      showNotification('error', typeof err === 'string' ? err : 'Erro ao conectar à OMDb API.');
    } finally {
      setOmdbSubmitting(false);
    }
  };

  const handleTestOmdb = async () => {
    setOmdbTesting(true);
    setStatusMessage(null);
    try {
      const result = await testOmdbConnection();
      setOmdbStatus(result);
      showNotification('success', result.message || 'Conexão com a OMDb API testada com sucesso!');
    } catch (err) {
      console.error('Erro ao testar conexão OMDb:', err);
      showNotification(
        'error',
        typeof err === 'string' ? err : 'Falha ao testar conexão com a OMDb.'
      );
    } finally {
      setOmdbTesting(false);
    }
  };

  const handleDisconnectOmdb = async () => {
    if (
      !window.confirm(
        'Deseja realmente remover a chave da OMDb API? As avaliações já salvas no cache de 30 dias serão preservadas.'
      )
    ) {
      return;
    }
    setOmdbDisconnecting(true);
    setStatusMessage(null);
    try {
      const result = await disconnectOmdb();
      setOmdbStatus(result);
      setOmdbApiKey('');
      clearOmdbSessionCache();
      showNotification('info', result.message || 'Chave da OMDb removida com sucesso.');
    } catch (err) {
      console.error('Erro ao remover OMDb:', err);
      showNotification('error', typeof err === 'string' ? err : 'Erro ao remover chave da OMDb.');
    } finally {
      setOmdbDisconnecting(false);
    }
  };

  const isConnected = Boolean(osStatus?.is_authenticated);
  const hasKeyOnly = Boolean(osStatus?.has_api_key && !osStatus?.is_authenticated);
  const isOmdbConnected = Boolean(omdbStatus?.has_api_key);

  return (
    <div
      data-gamepad-scope="integrations-screen"
      className="min-h-screen pt-24 sm:pt-28 px-6 sm:px-10 lg:px-14 pb-20 bg-black text-white animate-in fade-in duration-300 select-none"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Cabeçalho */}
        <div
          data-gamepad-row="integrations-header"
          className="flex flex-wrap items-center justify-between gap-4 pb-2"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              title="Voltar para a Tela Principal (ESC)"
              aria-label="Voltar para a Tela Principal"
              className="!p-0 w-9 h-9 rounded-full lype-glass-pill flex items-center justify-center text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none shrink-0"
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white text-left truncate">
                Integrações
              </h1>
              <p className="text-white/55 text-xs sm:text-sm mt-0.5">
                Legendas e avaliações
              </p>
            </div>
          </div>

          {osStatus?.is_configured && (
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing || submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs font-semibold text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50 shrink-0"
            >
              <PlugIcon spinning={testing} />
              <span>{testing ? 'Testando...' : 'Testar conexão'}</span>
            </button>
          )}
        </div>

        {/* Notificação / Status */}
        {statusMessage && (
          <div
            role="status"
            className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-4 text-xs sm:text-sm font-medium transition-all ${
              statusMessage.type === 'success'
                ? 'bg-white/[0.08] border-white/[0.16] text-white'
                : statusMessage.type === 'error'
                ? 'bg-red-500/15 border-red-500/35 text-red-200'
                : 'bg-white/[0.06] border-white/[0.14] text-white/90'
            }`}
          >
            <div className="flex items-center gap-3">
              <span className="w-2 h-2 rounded-full bg-current shrink-0" />
              <span>{statusMessage.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              aria-label="Fechar aviso"
              className="!p-0 w-6 h-6 rounded-md !bg-transparent !border-0 !shadow-none flex items-center justify-center text-white/60 hover:text-white cursor-pointer shrink-0"
            >
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {loading && !osStatus && !omdbStatus && (
          <div className="flex items-center justify-center py-10 gap-3 text-xs sm:text-sm text-white/60">
            <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
            <span>Carregando integrações...</span>
          </div>
        )}

        {/* ================================================================ */}
        {/* CARD 1: OPENSUBTITLES.COM                                        */}
        {/* ================================================================ */}
        <section className="lype-glass-panel rounded-2xl p-6 sm:p-7 space-y-5">
          {/* Cabeçalho do Provedor */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <svg
                className="w-5 h-5 shrink-0 text-white/85"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.9}
                  d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"
                />
              </svg>
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-white leading-tight">OpenSubtitles.com</h2>
                <p className="text-xs text-white/50 mt-0.5">Legendas</p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs font-medium shrink-0 pt-0.5">
              {isConnected ? (
                <span className="inline-flex items-center gap-1.5 text-white/95">
                  <svg className="w-4 h-4 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                  </svg>
                  <span>Conectado{osStatus.vip ? ' • VIP' : ''}</span>
                </span>
              ) : hasKeyOnly ? (
                <span className="inline-flex items-center gap-1.5 text-white/80">
                  <span className="w-2 h-2 rounded-full bg-white/75 shrink-0" />
                  <span>Chave ativa (modo anônimo)</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-white/45">
                  <span className="w-2 h-2 rounded-full bg-white/30 shrink-0" />
                  <span>Não configurado</span>
                </span>
              )}
            </div>
          </div>

          {/* Faixa compacta de status e cota */}
          {osStatus?.is_configured && (
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3 pt-1">
              <div className="min-w-0">
                <dt className="text-xs text-white/50">Downloads restantes</dt>
                <dd className="text-sm font-semibold text-white/95 tabular-nums mt-0.5">
                  {osStatus.remaining_downloads} de {osStatus.allowed_downloads || 20}
                </dd>
              </div>

              <div className="min-w-0">
                <dt className="text-xs text-white/50">Nível da conta</dt>
                <dd className="text-sm font-semibold text-white/95 truncate mt-0.5">
                  {osStatus.level || 'Padrão'}
                  {osStatus.vip ? ' • VIP' : ''}
                </dd>
              </div>

              <div className="min-w-0">
                <dt className="text-xs text-white/50">Conta ativa</dt>
                <dd className="text-sm font-semibold text-white/95 truncate mt-0.5">
                  {osStatus.username || 'Apenas chave'}
                </dd>
              </div>

              <div className="min-w-0">
                <dt className="text-xs text-white/50">Idioma padrão</dt>
                <dd className="text-sm font-semibold text-white/95 uppercase mt-0.5">
                  {osStatus.preferred_language || 'pt-br'}
                </dd>
              </div>
            </dl>
          )}

          {/* Formulário OpenSubtitles */}
          <form onSubmit={handleSaveAndConnect} className="space-y-4">
            {/* Linha 1: Chave de API + Idioma preferencial */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="os-api-key" className="text-xs font-medium text-white/75">
                    Chave de API
                  </label>
                  {osStatus?.has_api_key && (
                    <span className="text-[11px] font-mono text-white/55">
                      Salva: {osStatus.api_key_preview}
                    </span>
                  )}
                </div>

                <div className="relative">
                  <input
                    id="os-api-key"
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      osStatus?.has_api_key
                        ? 'Chave configurada — digite uma nova para substituir'
                        : 'Cole aqui sua Consumer API Key'
                    }
                    className="w-full lype-glass-input text-white px-3.5 py-2.5 pr-11 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none text-xs sm:text-sm font-mono placeholder:text-white/35 placeholder:font-sans select-text"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((prev) => !prev)}
                    title={showApiKey ? 'Ocultar chave' : 'Mostrar chave'}
                    aria-label={showApiKey ? 'Ocultar chave de API' : 'Mostrar chave de API'}
                    className="!p-0 !bg-transparent !border-0 !shadow-none w-9 h-9 absolute right-1 top-1/2 -translate-y-1/2 flex items-center justify-center text-white/50 hover:text-white focus:ring-2 focus:ring-white rounded-md transition-colors cursor-pointer outline-none"
                  >
                    <EyeToggleIcon visible={showApiKey} />
                  </button>
                </div>

                <p className="text-[11px] text-white/45 mt-1.5 flex flex-wrap items-center gap-x-1.5">
                  <a
                    href="https://www.opensubtitles.com/consumers"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) =>
                      handleOpenExternalLink(e, 'https://www.opensubtitles.com/consumers')
                    }
                    className="text-white/75 hover:text-white underline underline-offset-2 font-medium focus:ring-2 focus:ring-white rounded outline-none"
                  >
                    Obter chave
                  </a>
                  <span>em opensubtitles.com/consumers</span>
                </p>
              </div>

              <div>
                <label
                  htmlFor="os-preferred-lang"
                  className="block text-xs font-medium text-white/75 mb-1.5"
                >
                  Idioma preferencial
                </label>
                <div className="relative">
                  <select
                    id="os-preferred-lang"
                    value={preferredLanguage}
                    onChange={(e) => setPreferredLanguage(e.target.value)}
                    className="w-full appearance-none lype-glass-input text-white px-3.5 py-2.5 pr-9 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none text-xs sm:text-sm font-medium cursor-pointer"
                  >
                    {OPENSUBTITLES_LANGUAGES.map((lang) => (
                      <option key={lang.value} value={lang.value} className="bg-neutral-900 text-white">
                        {lang.label} ({lang.tag})
                      </option>
                    ))}
                  </select>
                  <svg
                    className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-white/60"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M19 9l-7 7-7-7" />
                  </svg>
                </div>
                <p className="text-[11px] text-white/45 mt-1.5">
                  Selecionado por padrão e priorizado nas buscas automáticas.
                </p>
              </div>
            </div>

            {/* Linha 2: Usuário ou e-mail + Senha */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <div>
                <label
                  htmlFor="os-username"
                  className="block text-xs font-medium text-white/75 mb-1.5"
                >
                  Usuário ou e-mail
                </label>
                <input
                  id="os-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Seu usuário no OpenSubtitles (opcional)"
                  className="w-full lype-glass-input text-white px-3.5 py-2.5 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none text-xs sm:text-sm placeholder:text-white/35 select-text"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="os-password" className="text-xs font-medium text-white/75">
                    Senha
                  </label>
                  {isConnected && (
                    <span className="text-[11px] text-white/55">Credencial salva</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="os-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={isConnected ? '••••••••••••' : 'Sua senha (opcional)'}
                    className="w-full lype-glass-input text-white px-3.5 py-2.5 pr-11 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none text-xs sm:text-sm placeholder:text-white/35 select-text"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    className="!p-0 !bg-transparent !border-0 !shadow-none w-9 h-9 absolute right-1 top-1/2 -translate-y-1/2 flex items-center justify-center text-white/50 hover:text-white focus:ring-2 focus:ring-white rounded-md transition-colors cursor-pointer outline-none"
                  >
                    <EyeToggleIcon visible={showPassword} />
                  </button>
                </div>
              </div>
            </div>

            {/* Ações OpenSubtitles */}
            <div
              data-gamepad-row="opensubtitles-actions"
              className="flex flex-wrap items-center justify-between gap-3 pt-2"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={submitting || testing}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white text-black text-xs sm:text-sm font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                >
                  {submitting ? (
                    <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
                  ) : (
                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                  <span>{submitting ? 'Conectando...' : 'Salvar e conectar'}</span>
                </button>

                {osStatus?.is_configured && (
                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={testing || submitting}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs sm:text-sm font-medium text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                  >
                    <PlugIcon spinning={testing} />
                    <span>{testing ? 'Testando...' : 'Testar conexão'}</span>
                  </button>
                )}
              </div>

              {osStatus?.is_configured && (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  disabled={disconnecting || submitting}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs sm:text-sm font-medium text-white/80 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                >
                  {disconnecting ? (
                    <span className="w-3.5 h-3.5 border-2 border-white/80 border-t-transparent rounded-full animate-spin shrink-0" />
                  ) : (
                    <svg className="w-4 h-4 shrink-0 text-white/75" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={1.9}
                        d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
                      />
                    </svg>
                  )}
                  <span>{disconnecting ? 'Desconectando...' : 'Desconectar conta'}</span>
                </button>
              )}
            </div>
          </form>
        </section>

        {/* ================================================================ */}
        {/* CARD 2: OMDB API                                                 */}
        {/* ================================================================ */}
        <section className="lype-glass-panel rounded-2xl p-6 sm:p-7 space-y-5">
          {/* Cabeçalho do Provedor */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <svg
                className="w-5 h-5 shrink-0 text-white/85"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.9}
                  d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z"
                />
              </svg>
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-white leading-tight">OMDb API</h2>
                <p className="text-xs text-white/50 mt-0.5">
                  Avaliações do IMDb e Rotten Tomatoes
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs font-medium shrink-0 pt-0.5">
              {isOmdbConnected ? (
                <span className="inline-flex items-center gap-1.5 text-white/95">
                  <svg className="w-4 h-4 shrink-0 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
                  </svg>
                  <span>Chave ativa</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-white/45">
                  <span className="w-2 h-2 rounded-full bg-white/30 shrink-0" />
                  <span>Não configurado</span>
                </span>
              )}
            </div>
          </div>

          {/* Faixa compacta de métricas OMDb */}
          {isOmdbConnected && (
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3 pt-1">
              <div className="min-w-0">
                <dt className="text-xs text-white/50">Chave salva</dt>
                <dd className="text-sm font-semibold text-white/95 font-mono truncate mt-0.5">
                  {omdbStatus.api_key_preview || '••••••••'}
                </dd>
              </div>

              <div className="min-w-0">
                <dt className="text-xs text-white/50">Itens em cache</dt>
                <dd
                  className="text-sm font-semibold text-white/95 tabular-nums mt-0.5"
                  title="Cache local de 30 dias"
                >
                  {(omdbStatus.cached_items_count || 0).toLocaleString('pt-BR')} títulos
                </dd>
              </div>

              <div className="min-w-0">
                <dt className="text-xs text-white/50">Requisições hoje</dt>
                <dd className="text-sm font-semibold text-white/95 tabular-nums mt-0.5">
                  {(omdbStatus.daily_requests || 0).toLocaleString('pt-BR')} de 1.000
                </dd>
              </div>

              <div className="min-w-0">
                <dt className="text-xs text-white/50">Estado da cota</dt>
                <dd
                  className={`text-sm font-semibold mt-0.5 ${
                    omdbStatus.quota_exhausted ? 'text-red-300' : 'text-white/95'
                  }`}
                >
                  {omdbStatus.quota_exhausted ? 'Esgotada hoje' : 'Disponível'}
                </dd>
              </div>
            </dl>
          )}

          {/* Formulário OMDb */}
          <form onSubmit={handleSaveOmdb} className="space-y-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label htmlFor="omdb-api-key" className="text-xs font-medium text-white/75">
                  Chave de API
                </label>
                {isOmdbConnected && (
                  <span className="text-[11px] font-mono text-white/55">
                    Ativa: {omdbStatus.api_key_preview}
                  </span>
                )}
              </div>

              <div className="relative">
                <input
                  id="omdb-api-key"
                  type={showOmdbApiKey ? 'text' : 'password'}
                  value={omdbApiKey}
                  onChange={(e) => setOmdbApiKey(e.target.value)}
                  placeholder={
                    isOmdbConnected
                      ? 'Chave configurada — digite uma nova para substituir'
                      : 'Cole aqui sua OMDb API Key (ex: a1b2c3d4)'
                  }
                  className="w-full lype-glass-input text-white px-3.5 py-2.5 pr-11 rounded-lg focus:border-white focus:ring-1 focus:ring-white outline-none text-xs sm:text-sm font-mono placeholder:text-white/35 placeholder:font-sans select-text"
                />
                <button
                  type="button"
                  onClick={() => setShowOmdbApiKey((prev) => !prev)}
                  title={showOmdbApiKey ? 'Ocultar chave' : 'Mostrar chave'}
                  aria-label={showOmdbApiKey ? 'Ocultar chave da OMDb API' : 'Mostrar chave da OMDb API'}
                  className="!p-0 !bg-transparent !border-0 !shadow-none w-9 h-9 absolute right-1 top-1/2 -translate-y-1/2 flex items-center justify-center text-white/50 hover:text-white focus:ring-2 focus:ring-white rounded-md transition-colors cursor-pointer outline-none"
                >
                  <EyeToggleIcon visible={showOmdbApiKey} />
                </button>
              </div>

              <p className="text-[11px] text-white/45 mt-1.5 leading-relaxed">
                <a
                  href="https://www.omdbapi.com/apikey.aspx"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) =>
                    handleOpenExternalLink(e, 'https://www.omdbapi.com/apikey.aspx')
                  }
                  className="text-white/75 hover:text-white underline underline-offset-2 font-medium focus:ring-2 focus:ring-white rounded outline-none"
                >
                  Obter chave
                </a>{' '}
                gratuita (FREE, 1.000 requisições/dia) em omdbapi.com/apikey.aspx — ative pelo link enviado ao seu e-mail.
              </p>
            </div>

            {/* Ações OMDb */}
            <div
              data-gamepad-row="omdb-actions"
              className="flex flex-wrap items-center justify-between gap-3 pt-2"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={omdbSubmitting || omdbTesting}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white text-black text-xs sm:text-sm font-bold hover:bg-white/90 focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                >
                  {omdbSubmitting ? (
                    <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin shrink-0" />
                  ) : (
                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                  <span>{omdbSubmitting ? 'Validando...' : 'Salvar e validar'}</span>
                </button>

                {isOmdbConnected && (
                  <button
                    type="button"
                    onClick={handleTestOmdb}
                    disabled={omdbTesting || omdbSubmitting}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs sm:text-sm font-medium text-white/90 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                  >
                    <PlugIcon spinning={omdbTesting} />
                    <span>{omdbTesting ? 'Testando...' : 'Testar conexão'}</span>
                  </button>
                )}
              </div>

              {isOmdbConnected && (
                <button
                  type="button"
                  onClick={handleDisconnectOmdb}
                  disabled={omdbDisconnecting || omdbSubmitting}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg lype-glass-pill text-xs sm:text-sm font-medium text-white/80 hover:text-white focus:ring-2 focus:ring-white transition-all cursor-pointer outline-none disabled:opacity-50"
                >
                  {omdbDisconnecting ? (
                    <span className="w-3.5 h-3.5 border-2 border-white/80 border-t-transparent rounded-full animate-spin shrink-0" />
                  ) : (
                    <svg className="w-4 h-4 shrink-0 text-white/75" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={1.9}
                        d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                      />
                    </svg>
                  )}
                  <span>{omdbDisconnecting ? 'Removendo...' : 'Remover chave'}</span>
                </button>
              )}
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
