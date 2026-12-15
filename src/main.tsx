import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ensureSeedData } from './data/seed';
import './styles/global.css';
import './styles/perio.css';
import './styles/pages.css';
import './styles/ai-theme.css';
import './styles/ai-assistant.css';

const root = ReactDOM.createRoot(document.getElementById('root')!);

ensureSeedData()
  .catch((error) => console.error('本地数据库初始化失败', error))
  .finally(() => {
    root.render(
      <React.StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </React.StrictMode>,
    );
  });
