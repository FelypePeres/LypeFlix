// src/components/Login.jsx
import { useState } from 'react';
import { getServerUrl, getAuthHeader } from '../api/jellyfin';

export default function Login({ onLoginSuccess, onChangeServer }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const serverUrl = getServerUrl();

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await fetch(`${serverUrl}/Users/AuthenticateByName`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Emby-Authorization': getAuthHeader(),
        },
        body: JSON.stringify({
          Username: username,
          Pw: password,
        }),
      });

      if (!response.ok) {
        throw new Error('Credenciais inválidas');
      }

      const data = await response.json();
      localStorage.setItem('jellyfin_token', data.AccessToken);
      localStorage.setItem('jellyfin_user_id', data.User.Id);
      onLoginSuccess();
    } catch (err) {
      console.error('Erro no login:', err);
      setError('Usuário ou senha incorretos.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-black bg-[radial-gradient(ellipse_at_top,rgba(229,9,20,0.06),transparent_60%)] text-white flex items-center justify-center font-sans px-6 select-none">
      <div className="w-full max-w-md lype-glass-modal rounded-3xl p-10 animate-in fade-in zoom-in-95 duration-500">
        
        <div className="text-center mb-8">
          <h1 className="text-4xl font-extrabold tracking-tight text-white mb-2">TauriTV</h1>
          <p className="text-white/40 text-xs font-semibold truncate">{serverUrl}</p>
        </div>

        <form onSubmit={handleLogin} className="space-y-5">
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-white/60 mb-2">
              Usuário
            </label>
            <input
              type="text"
              required
              placeholder="Digite seu usuário"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full lype-glass-input text-white px-4 py-3.5 rounded-xl focus:border-white outline-none transition-colors text-sm font-medium"
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-white/60 mb-2">
              Senha
            </label>
            <input
              type="password"
              placeholder="Digite sua senha"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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
            {loading ? 'Entrando...' : 'Entrar'}
          </button>
        </form>

        <div className="mt-6 text-center">
          <button
            type="button"
            onClick={onChangeServer}
            className="text-xs font-semibold text-white/50 hover:text-white transition-colors uppercase tracking-wider cursor-pointer"
          >
            Trocar Servidor ({serverUrl})
          </button>
        </div>
      </div>
    </div>
  );
}