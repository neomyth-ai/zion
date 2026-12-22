import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';

declare global {
  interface Window {
    __ZION_API_TOKEN__?: string;
  }
}

(function bootstrapLocalApiAuth() {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      window.__ZION_API_TOKEN__ = urlToken;
      sessionStorage.setItem('zion_api_token', urlToken);
      params.delete('token');
      const nextQuery = params.toString();
      const cleanUrl = `${window.location.pathname}${
        nextQuery ? `?${nextQuery}` : ''
      }${window.location.hash}`;
      window.history.replaceState(null, '', cleanUrl);
    } else if (!window.__ZION_API_TOKEN__) {
      const saved = sessionStorage.getItem('zion_api_token');
      if (saved) window.__ZION_API_TOKEN__ = saved;
    }

    const origFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const token = window.__ZION_API_TOKEN__;
      if (!token) return origFetch(input, init);
      const reqUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url;
      const isSameOriginApi =
        reqUrl.startsWith('/api/') ||
        reqUrl.startsWith(`${window.location.origin}/api/`);
      if (!isSameOriginApi) return origFetch(input, init);
      const headers = new Headers(
        init?.headers || (input instanceof Request ? input.headers : undefined)
      );
      if (!headers.has('X-Zion-Token')) {
        headers.set('X-Zion-Token', token);
      }
      return origFetch(input, { ...init, headers });
    };
  } catch {
    // non-fatal
  }
})();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
