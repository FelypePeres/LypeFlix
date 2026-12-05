// src/App.jsx
import { useState } from 'react';
import { getServerUrl, clearServerUrl } from './api/jellyfin';
import ServerScreen from './components/ServerScreen';
import Login from './components/Login';
import Dashboard from './components/Dashboard';

export default function App() {
  const [hasServer, setHasServer] = useState(() => Boolean(getServerUrl()));
  const [isAuthenticated, setIsAuthenticated] = useState(() =>
    Boolean(localStorage.getItem('jellyfin_token'))
  );

  // 1ª Tela: Configurar URL e Porta do Servidor
  if (!hasServer) {
    return <ServerScreen onServerConnected={() => setHasServer(true)} />;
  }

  // 2ª Tela: Login do Usuário
  if (!isAuthenticated) {
    return (
      <Login
        onLoginSuccess={() => setIsAuthenticated(true)}
        onChangeServer={() => {
          clearServerUrl();
          setHasServer(false);
        }}
      />
    );
  }

  // 3ª Tela: Dashboard Principal
  return <Dashboard />;
}