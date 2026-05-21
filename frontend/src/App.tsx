import React, { useState, useEffect, useRef } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { 
  Search, 
  Settings as SettingsIcon, 
  FolderGit, 
  RefreshCw, 
  Code, 
  FileCode,
  X,
  Database
} from 'lucide-react';

interface Settings {
  colab_url: string;
  exclude_dirs: string[];
}

interface SearchResult {
  path: string;
  score: float;
  start_line: number;
  end_line: number;
  content: string;
  full_code: string;
}

type float = number;

const BACKEND_URL = 'http://localhost:8080';

export default function App() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [activeResult, setActiveResult] = useState<SearchResult | null>(null);
  
  const [colabConnected, setColabConnected] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>('Checking connection...');
  const [statusType, setStatusType] = useState<'ok' | 'warning' | 'error' | 'loading'>('loading');
  const [isIndexing, setIsIndexing] = useState<boolean>(false);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [settings, setSettings] = useState<Settings>({ colab_url: '', exclude_dirs: [] });
  const [excludeDirsText, setExcludeDirsText] = useState<string>('');
  
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const decorationsRef = useRef<string[]>([]);

  useEffect(() => {
    checkStatus();
    loadSettings();
  }, []);

  useEffect(() => {
    if (editorRef.current && monacoRef.current && activeResult) {
      const editor = editorRef.current;
      const monaco = monacoRef.current;

      if (decorationsRef.current.length > 0) {
        decorationsRef.current = editor.deltaDecorations(decorationsRef.current, []);
      }

      decorationsRef.current = editor.deltaDecorations([], [
        {
          range: new monaco.Range(activeResult.start_line, 1, activeResult.end_line, 100),
          options: {
            isWholeLine: true,
            className: 'monaco-line-highlight',
            minimap: {
              color: '#6366f144',
              position: 1
            }
          }
        }
      ]);

      editor.revealLineInCenter(activeResult.start_line);
    }
  }, [activeResult]);

  const checkStatus = async () => {
    try {
      setStatusType('loading');
      setStatusMessage('Checking connections...');
      const res = await fetch(`${BACKEND_URL}/api/status`);
      const data = await res.json();
      setColabConnected(data.colab_connected);
      setStatusMessage(data.message);
      setStatusType(data.status);
    } catch (err: any) {
      setColabConnected(false);
      setStatusMessage('Go backend is offline. Start port 8080.');
      setStatusType('error');
    }
  };

  const loadSettings = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/settings`);
      const data = await res.json();
      setSettings(data);
      setExcludeDirsText(data.exclude_dirs.join(', '));
    } catch (err) {
      console.error('Failed to load settings', err);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const updatedExcludeDirs = excludeDirsText
        .split(',')
        .map(s => s.trim())
        .filter(s => s !== '');
      
      const payload = {
        colab_url: settings.colab_url,
        exclude_dirs: updatedExcludeDirs
      };

      const res = await fetch(`${BACKEND_URL}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      setSettings(data);
      setShowSettings(false);
      checkStatus();
    } catch (err) {
      alert('Failed to save settings');
    }
  };

  const handleIndex = async () => {
    if (isIndexing) return;
    setIsIndexing(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/index`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        alert(`Indexing complete! Processed ${data.files_count} files.`);
      } else {
        alert(`Indexing failed: ${data.error}`);
      }
    } catch (err) {
      alert('Indexing failed. Connection to backend lost.');
    } finally {
      setIsIndexing(false);
      checkStatus();
    }
  };

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!query.trim()) return;
    setIsSearching(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/search?q=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (res.ok) {
        setResults(data);
        if (data.length > 0) {
          setActiveResult(data[0]);
        } else {
          setActiveResult(null);
        }
      } else {
        alert(`Search error: ${data.error}`);
      }
    } catch (err) {
      alert('Search failed. Connection lost.');
    } finally {
      setIsSearching(false);
    }
  };

  const handleEditorDidMount = (editor: any, monaco: any) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
  };

  const getLanguageFromPath = (path: string): string => {
    const ext = path.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'go': return 'go';
      case 'py': return 'python';
      case 'js':
      case 'jsx': return 'javascript';
      case 'ts':
      case 'tsx': return 'typescript';
      case 'json': return 'json';
      case 'html': return 'html';
      case 'css': return 'css';
      case 'md': return 'markdown';
      default: return 'plaintext';
    }
  };

  return (
    <div className="app-container">
      <style>{`
        .monaco-line-highlight {
          background-color: rgba(99, 102, 241, 0.12) !important;
          border-left: 3px solid #6366f1 !important;
        }
      `}</style>

      <header className="header">
        <div className="logo-section">
          <Code size={20} className="logo-icon" />
          <span>Semantic Code Search</span>
        </div>

        <div className="status-indicators">
          <div className="status-badge" title={statusMessage}>
            <span className={`dot ${
              statusType === 'ok' ? 'green' : 
              statusType === 'warning' ? 'yellow' : 
              statusType === 'error' ? 'red' : 'yellow'
            }`} />
            <span style={{ color: 'var(--text)' }}>
              {statusType === 'ok' ? 'Colab Connected' : 
               statusType === 'warning' ? 'Config Required' : 
               statusType === 'error' ? 'Offline' : 'Loading...'}
            </span>
          </div>
          
          <button 
            className="btn" 
            onClick={handleIndex} 
            disabled={isIndexing || !colabConnected}
            title={!colabConnected ? 'Connect Colab first' : 'Index Workspace'}
          >
            <RefreshCw size={14} className={isIndexing ? 'spinner' : ''} />
            <span>{isIndexing ? 'Indexing...' : 'Index Workspace'}</span>
          </button>

          <button className="btn" onClick={() => setShowSettings(true)}>
            <SettingsIcon size={14} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <main className="main-content">
        <div className="sidebar">
          <div className="search-section">
            <form onSubmit={handleSearch} className="search-bar-container">
              <input
                type="text"
                placeholder="Ask about your code (e.g. 'auth logic')"
                className="search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Search size={16} className="search-icon-inside" />
              <button type="submit" style={{ display: 'none' }} />
            </form>
          </div>

          <div className="results-container">
            {isSearching ? (
              <div className="empty-state">
                <RefreshCw size={24} className="spinner text-muted" />
                <p>Searching vectors...</p>
              </div>
            ) : results.length === 0 ? (
              <div className="empty-state">
                <Database size={24} />
                <p>Search results will appear here.</p>
                <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                  Type a query and press Enter.
                </span>
              </div>
            ) : (
              results.map((res, idx) => (
                <div
                  key={idx}
                  className={`result-card ${activeResult === res ? 'active' : ''}`}
                  onClick={() => setActiveResult(res)}
                >
                  <div className="result-header">
                    <span className="file-info">
                      <FileCode size={14} style={{ color: 'var(--accent)' }} />
                      {res.path.split('/').pop()}
                    </span>
                    <span className="score-badge">
                      {Math.round(res.score * 100)}% Match
                    </span>
                  </div>
                  <div className="file-path" title={res.path}>
                    {res.path}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                    <span className="line-range">
                      Lines {res.start_line} - {res.end_line}
                    </span>
                  </div>
                  <pre className="code-preview">
                    {res.content.split('\n')[0] || '...'}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="editor-panel">
          {activeResult ? (
            <>
              <div className="editor-header">
                <div className="active-file-title">
                  <FileCode size={14} style={{ color: 'var(--accent)' }} />
                  <span>{activeResult.path}</span>
                  <span style={{ color: 'var(--text-muted)' }}>—</span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    Match lines {activeResult.start_line} to {activeResult.end_line}
                  </span>
                </div>
              </div>
              <div className="editor-container">
                <MonacoEditor
                  height="100%"
                  language={getLanguageFromPath(activeResult.path)}
                  theme="vs-dark"
                  value={activeResult.full_code || activeResult.content}
                  options={{
                    readOnly: true,
                    fontSize: 13,
                    fontFamily: 'JetBrains Mono, Fira Code, monospace',
                    minimap: { enabled: true },
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                    lineNumbers: 'on',
                    wordWrap: 'on'
                  }}
                  onMount={handleEditorDidMount}
                />
              </div>
            </>
          ) : (
            <div className="no-file-selected">
              <FolderGit size={48} className="no-file-icon" />
              <p>Select a search result to view code details</p>
            </div>
          )}
        </div>
      </main>

      {showSettings && (
        <div className="modal-overlay">
          <div className="modal-content">
            <div className="modal-header">
              <h3 className="modal-title">Workspace Search Settings</h3>
              <button className="close-btn" onClick={() => setShowSettings(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveSettings}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Google Colab / Local API URL</label>
                  <input
                    type="url"
                    required
                    placeholder="https://xxx.loca.lt or http://localhost:8000"
                    className="form-input"
                    value={settings.colab_url}
                    onChange={(e) => setSettings({ ...settings, colab_url: e.target.value })}
                  />
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                    URL of the FastAPI microservice running inside Google Colab (exposed via localtunnel/ngrok).
                  </span>
                </div>

                <div className="form-group">
                  <label className="form-label">Excluded Directories (comma-separated)</label>
                  <input
                    type="text"
                    placeholder=".git, node_modules, dist"
                    className="form-input"
                    value={excludeDirsText}
                    onChange={(e) => setExcludeDirsText(e.target.value)}
                  />
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                    Folders that will not be indexed or searched.
                  </span>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn" onClick={() => setShowSettings(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Settings
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
