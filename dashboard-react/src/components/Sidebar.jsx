import React from 'react';
import { useAuth } from '../context/AuthContext';

export const Sidebar = ({ activeView, setActiveView }) => {
  const { user, login, allUsers } = useAuth();

  return (
    <aside className="sidebar">
      <div className="sidebar-logo">
        <span className="logo-spark">⚡</span>
        <div>
          <h2>SyncPulse</h2>
          <span className="logo-badge">React RBAC</span>
        </div>
      </div>

      <nav className="sidebar-nav">
        <div className="nav-section-title">Views</div>
        <button 
          onClick={() => setActiveView('dashboard')} 
          className={`nav-item ${activeView === 'dashboard' ? 'active' : ''}`}
          style={{ background: 'none', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' }}
        >
          <span className="nav-icon">📊</span> Dashboard
        </button>
        <button 
          onClick={() => setActiveView('orders')} 
          className={`nav-item ${activeView === 'orders' ? 'active' : ''}`}
          style={{ background: 'none', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' }}
        >
          <span className="nav-icon">🛍️</span> Order Ledger
        </button>
        <button 
          onClick={() => setActiveView('logs')} 
          className={`nav-item ${activeView === 'logs' ? 'active' : ''}`}
          style={{ background: 'none', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' }}
        >
          <span className="nav-icon">📜</span> Message Streams
        </button>
        <button 
          onClick={() => setActiveView('diagnostics')} 
          className={`nav-item ${activeView === 'diagnostics' ? 'active' : ''}`}
          style={{ background: 'none', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' }}
        >
          <span className="nav-icon">⚙️</span> System Diagnostics
        </button>
      </nav>

      <div className="sidebar-footer">
        <div className="nav-section-title">Switch Active Role</div>
        <p className="role-switch-desc">Change user below to live-test access levels and API restrictions:</p>
        
        <div className="users-selector">
          {allUsers.map((u) => {
            const isActive = user?.username === u.username;
            return (
              <button
                key={u.username}
                className={`user-select-btn ${isActive ? 'active' : ''}`}
                onClick={() => login(u.username)}
              >
                <div className="user-select-info">
                  <span className="user-select-name">{u.name}</span>
                  <span className="user-select-role">{u.role}</span>
                </div>
                {isActive && <span className="active-dot">●</span>}
              </button>
            );
          })}
        </div>

        <div className="active-permissions-card">
          <h4>Active Role: <strong>{user?.role}</strong></h4>
          <ul className="permissions-list">
            <li>✅ Place Orders (All)</li>
            <li>{['Admin', 'Manager'].includes(user?.role) ? '✅' : '❌'} Edit Stock (Manager+)</li>
            <li>{user?.role === 'Admin' ? '✅' : '❌'} Reset System (Admin Only)</li>
            <li>{['Admin', 'Manager'].includes(user?.role) ? '✅' : '❌'} View full JSON Logs</li>
          </ul>
        </div>
      </div>
    </aside>
  );
};
