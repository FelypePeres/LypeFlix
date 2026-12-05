// src/components/ServerScreen.jsx
import { useState } from 'react';
import { setServerUrl, getServerUrl } from '../api/jellyfin';

export default function ServerScreen({ onServerConnected }) {
  // Se já havia um servidor salvo antes, pré-preenche para facilitar
  const existingUrl = getServerUrl();
  const [host, setHost] = useState(existingUrl ? existingUrl.replace(/:\d+$/, '') : '');
  const [port, setPort] = useState('8096');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleConnect = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    const finalUrl = setServerUrl(host, port);

    try {
      // Testa se o servidor Jellyfin está realmente acessível neste IP e Porta
      const res = await fetch(`${finalUrl}/System/Info/Public`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });

      if (!res.ok) {
        throw new Error('Servidor não respondeu corretamente.');
      }

      const data = await res.json();
      if (data && data.Id) {
        onServerConnected(finalUrl);
      } else {
        throw new Error('O endereço informado não parece ser um servidor Jellyfin.');
      }
    } catch (err) {
      console.error('Erro ao conectar ao servidor:', err);
      setError('Não foi possível conectar ao servidor. Verifique o IP e a Porta.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-black bg-[radial-gradient(ellipse_at_top,rgba(229,9,20,0.06),transparent_60%)] text-white flex items-center justify-center font-sans px-6 select-none">
      <div className="w-full max-w-md lype-glass-modal rounded-3xl p-10 animate-in fade-in zoom-in-95 duration-500">
        
        <div className="text-center mb-8">
          <h1 className="text-4xl font-extrabold tracking-tight text-white mb-2">LypeFlix</h1>
          <p className="text-white/50 text-sm font-medium">
            Informe o endereço e a porta do seu servidor Jellyfin
          </p>
        </div>

        <form onSubmit={handleConnect} className="space-y-5">
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-white/60 mb-2">
              Endereço do Servidor (IP ou URL)
            </label>
            <input
              type="text"
              required
              placeholder="Ex: http://192.168.1.100 ou https://jellyfin.seudominio.com"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              className="w-full lype-glass-input text-white px-4 py-3.5 rounded-xl focus:border-white outline-none transition-colors text-sm font-medium"
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-white/60 mb-2">
              Porta
            </label>
            <input
              type="text"
              placeholder="8096"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              className="w-full lype-glass-input text-white px-4 py-3.5 rounded-xl focus:border-white outline-none transition-colors text-sm font-medium"
            />
          </div>

          {error && (
            <div className="p-3.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs font-semibold text-center">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 bg-white text-black rounded-full font-bold text-base hover:bg-neutral-200 transition-all duration-300 shadow-xl cursor-pointer disabled:opacity-50 mt-2"
          >
            {loading ? 'Conectando...' : 'Conectar ao Servidor'}
          </button>
        </form>
      </div>
    </div>
  );
}