import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from './context/AuthContext';
import { Sidebar } from './components/Sidebar';
import { ProductCard } from './components/ProductCard';
import { RoleGuard } from './components/RoleGuard';

const API_BASE = 'http://localhost:5000';

const PRODUCT_MAX_STOCK = {
  'LAPTOP': 10,
  'PHONE': 20,
  'TABLET': 15,
  'WATCH': 30,
  'HEADPHONES': 25
};

function App() {
  const { user, hasRole } = useAuth();
  const [activeView, setActiveView] = useState('dashboard');
  const [products, setProducts] = useState([]);
  const [metrics, setMetrics] = useState({
    totalOrders: 0,
    processedOrders: 0,
    successfulOrders: 0,
    failedOrders: 0,
    totalRevenue: 0
  });
  const [leaderboard, setLeaderboard] = useState([]);
  const [logs, setLogs] = useState([]);
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(true);
  const [healthStatus, setHealthStatus] = useState('Checking...');
  const [orders, setOrders] = useState([]);
  
  const eventSourceRef = useRef(null);

  const checkHealth = async () => {
    try {
      const res = await fetch(`${API_BASE}/health`);
      if (res.ok) {
        const text = await res.text();
        setHealthStatus(text); // Healthy
      } else {
        setHealthStatus('Unhealthy');
      }
    } catch (err) {
      setHealthStatus('Offline');
    }
  };

  useEffect(() => {
    fetchData();
    setupSSE();
    checkHealth();
    const interval = setInterval(checkHealth, 10000);

    return () => {
      clearInterval(interval);
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
    };
  }, []);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 4000);
  };

  const fetchData = async () => {
    try {
      setLoading(true);
      const [invRes, anaRes, ordRes] = await Promise.all([
        fetch(`${API_BASE}/api/inventory`),
        fetch(`${API_BASE}/api/analytics`),
        fetch(`${API_BASE}/api/orders`)
      ]);
      
      if (invRes.ok && anaRes.ok && ordRes.ok) {
        setProducts(await invRes.json());
        const anaData = await anaRes.json();
        setMetrics(anaData.metrics);
        setLeaderboard(anaData.leaderboard);
        setOrders(await ordRes.json());
      }
    } catch (err) {
      console.error('Error fetching data:', err);
      showToast('Connection to backend API failed', 'danger');
    } finally {
      setLoading(false);
    }
  };

  const setupSSE = () => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    const es = new EventSource(`${API_BASE}/api/events`);
    eventSourceRef.current = es;

    es.onopen = () => {
      console.log('SSE connection opened.');
    };

    es.onerror = (err) => {
      console.error('SSE Error:', err);
    };

    es.onmessage = (event) => {
      const envelope = JSON.parse(event.data);
      const { event: eventName, data } = envelope;

      if (eventName === 'connected') {
        addLog('connection', 'SSE Channel established', { status: 'OK' });
        return;
      }

      if (eventName === 'system.reset') {
        addLog('system-reset', 'System Data Reset', { action: 'Database reseeded, queue counters purged' });
        // Refetch everything
        fetchData();
        return;
      }

      if (eventName === 'order.created') {
        addLog('order-created', 'Event [order.created]', data);
        // Refresh analytics stats
        refreshAnalytics();
        return;
      }

      if (eventName === 'order.processed') {
        addLog('order-processed', 'Event [order.processed]', data);
        showToast(`Order processed successfully! ID: ${data.orderId.substring(0, 8)}`, 'success');
        refreshAll();
        return;
      }

      if (eventName === 'order.failed') {
        addLog('order-failed', 'Event [order.failed]', data);
        showToast(`Order failed: ${data.reason}`, 'danger');
        refreshAll();
        return;
      }

      if (eventName === 'inventory.updated') {
        addLog('inventory-updated', 'Inventory Adjusted', data);
        refreshAll();
        return;
      }
    };
  };

  const refreshAnalytics = async () => {
    try {
      const [anaRes, ordRes] = await Promise.all([
        fetch(`${API_BASE}/api/analytics`),
        fetch(`${API_BASE}/api/orders`)
      ]);
      if (anaRes.ok && ordRes.ok) {
        const data = await anaRes.json();
        setMetrics(data.metrics);
        setLeaderboard(data.leaderboard);
        setOrders(await ordRes.json());
      }
    } catch (err) {
      console.error(err);
    }
  };

  const refreshAll = async () => {
    try {
      const [invRes, anaRes, ordRes] = await Promise.all([
        fetch(`${API_BASE}/api/inventory`),
        fetch(`${API_BASE}/api/analytics`),
        fetch(`${API_BASE}/api/orders`)
      ]);
      if (invRes.ok && anaRes.ok && ordRes.ok) {
        setProducts(await invRes.json());
        const anaData = await anaRes.json();
        setMetrics(anaData.metrics);
        setLeaderboard(anaData.leaderboard);
        setOrders(await ordRes.json());
      }
    } catch (err) {
      console.error(err);
    }
  };

  const addLog = (type, label, payload) => {
    const timeStr = new Date().toLocaleTimeString();
    setLogs(prev => [
      { id: Math.random(), type, label, payload, time: timeStr },
      ...prev.slice(0, 19) // Limit to 20 logs
    ]);
  };

  const handleSimulateOrder = async (productId) => {
    try {
      const res = await fetch(`${API_BASE}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': user.role
        },
        body: JSON.stringify({ productId, quantity: 1 })
      });

      if (!res.ok) {
        const data = await res.json();
        if (data.errors) {
          const validationMsgs = Object.entries(data.errors)
            .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
            .join(' | ');
          showToast(`Validation: ${validationMsgs}`, 'danger');
        } else {
          showToast(data.detail || data.error || 'Failed to place order', 'danger');
        }
      }
    } catch (err) {
      console.error(err);
      showToast('Server API unreachable', 'danger');
    }
  };

  const handleUpdateInventory = async (productId, stock, price) => {
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${productId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': user.role // Enforce active role header
        },
        body: JSON.stringify({ stock, price })
      });

      const data = await res.json();
      if (res.ok) {
        showToast(`Updated ${productId} stock and price successfully!`, 'success');
        return true;
      } else {
        if (data.errors) {
          const validationMsgs = Object.entries(data.errors)
            .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
            .join(' | ');
          showToast(`Validation: ${validationMsgs}`, 'danger');
        } else {
          showToast(data.detail || data.error || 'Unauthorised operation.', 'danger');
        }
        return false;
      }
    } catch (err) {
      console.error(err);
      showToast('Connection error updating stock', 'danger');
      return false;
    }
  };

  const handleResetSystem = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/reset`, {
        method: 'POST',
        headers: {
          'x-user-role': user.role
        }
      });

      const data = await res.json();
      if (res.ok) {
        showToast('System data reset and seeded successfully!', 'success');
        setLogs([]);
      } else {
        showToast(data.error || 'Access Denied: Admin role required.', 'danger');
      }
    } catch (err) {
      console.error(err);
      showToast('Reset request failed', 'danger');
    }
  };

  return (
    <div className="app-container">
      <div className="glass-bg"></div>
      <div className="glow-orb orb-1"></div>
      <div className="glow-orb orb-2"></div>

      <Sidebar activeView={activeView} setActiveView={setActiveView} />

      <main className="main-content">
        <header className="main-header">
          <div className="header-title-wrapper">
            <h1>SyncPulse Dashboard</h1>
            <p className="subtitle" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span>Real-time status tracking for order microservices</span>
              <span style={{ color: 'rgba(255, 255, 255, 0.3)' }}>|</span>
              <span className={`health-status-badge ${healthStatus.toLowerCase()}`} style={{
                padding: '3px 10px',
                borderRadius: '12px',
                fontSize: '11px',
                fontWeight: '600',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: healthStatus === 'Healthy' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                color: healthStatus === 'Healthy' ? '#10b981' : '#ef4444',
                border: `1px solid ${healthStatus === 'Healthy' ? 'rgba(16, 185, 129, 0.25)' : 'rgba(239, 68, 68, 0.25)'}`
              }}>
                <span style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  background: healthStatus === 'Healthy' ? '#10b981' : '#ef4444',
                  boxShadow: healthStatus === 'Healthy' ? '0 0 8px #10b981' : '0 0 8px #ef4444'
                }}></span>
                API System: {healthStatus}
              </span>
            </p>
          </div>

          <div className="header-actions">
            <div className="user-profile-badge">
              <span className="profile-avatar">👤</span>
              <div className="profile-text">
                <span className="profile-name">{user?.name}</span>
                <span className="profile-role-tag">{user?.role}</span>
              </div>
            </div>

            <RoleGuard roles={['Admin']}>
              <button className="btn btn-reset-system" onClick={handleResetSystem}>
                🔄 Reset System
              </button>
            </RoleGuard>
          </div>
        </header>

        {loading ? (
          <div className="dashboard-loading">
            <div className="loading-spinner"></div>
            <p>Loading database states from Redis...</p>
          </div>
        ) : (
          <div className="dashboard-layout-grid" style={{
            gridTemplateColumns: activeView === 'dashboard' ? '360px 1fr 380px' : '1fr',
            display: activeView === 'dashboard' ? 'grid' : 'block'
          }}>
            {activeView === 'dashboard' && (
              <>
                {/* Column 1: Order Simulator */}
                <div className="dashboard-panel" style={{ height: '620px' }}>
                  <div className="panel-header">
                    <h2>Order Simulator & Stock</h2>
                    <span className="tag tag-blue">API WRITE</span>
                  </div>
                  <p className="panel-desc">Place simulated orders. Out of stock items automatically trigger rollback events.</p>
                  
                  <div className="products-container">
                    {products.map(p => (
                      <ProductCard
                        key={p.id}
                        product={p}
                        onSimulateOrder={handleSimulateOrder}
                        onUpdateInventory={handleUpdateInventory}
                        maxStock={PRODUCT_MAX_STOCK[p.id] || 30}
                      />
                    ))}
                  </div>
                </div>

                {/* Column 2: Statistics & Leaderboard */}
                <div className="dashboard-middle-col" style={{ height: '620px' }}>
                  <div className="metrics-grid">
                    <div className="metric-box box-total">
                      <span className="metric-icon">📦</span>
                      <span className="metric-value">{metrics.totalOrders}</span>
                      <span className="metric-label">Total Orders</span>
                    </div>
                    <div className="metric-box box-revenue">
                      <span className="metric-icon">💰</span>
                      <span className="metric-value">${metrics.totalRevenue.toFixed(2)}</span>
                      <span className="metric-label">Revenue</span>
                    </div>
                    <div className="metric-box box-success">
                      <span className="metric-icon">✅</span>
                      <span className="metric-value">{metrics.successfulOrders}</span>
                      <span className="metric-label">Successes</span>
                    </div>
                    <div className="metric-box box-failed">
                      <span className="metric-icon">❌</span>
                      <span className="metric-value">{metrics.failedOrders}</span>
                      <span className="metric-label">Failures</span>
                    </div>
                  </div>

                  <div className="dashboard-panel leaderboard-panel" style={{ flex: 1 }}>
                    <div className="panel-header">
                      <h2>Best Sellers</h2>
                      <span className="tag tag-green">REDIS ZSET</span>
                    </div>
                    <div className="leaderboard-container">
                      {leaderboard.length === 0 ? (
                        <p className="panel-desc">No orders processed yet.</p>
                      ) : (
                        leaderboard.map((item, index) => {
                          const prodName = products.find(p => p.id === item.productId)?.name || item.productId;
                          return (
                            <div key={item.productId} className="leaderboard-item">
                              <span className={`rank-badge rank-${index + 1}`}>#{index + 1}</span>
                              <div className="lead-item-details">
                                <span className="lead-prod-name">{prodName}</span>
                                <span className="lead-prod-id">{item.productId}</span>
                              </div>
                              <div className="lead-sales">
                                <strong>{item.unitsSold}</strong> units
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeView === 'orders' && (
              <div className="dashboard-panel" style={{ height: '620px', width: '100%' }}>
                <div className="panel-header">
                  <h2>Order Ledger</h2>
                  <span className="tag tag-blue">REDIS HASHES</span>
                </div>
                <p className="panel-desc">Auditable record of all order operations processed through our pipeline.</p>
                
                <div style={{ overflowX: 'auto', flex: 1, background: 'rgba(0, 0, 0, 0.2)', borderRadius: '12px', padding: '1rem' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--color-text-muted)' }}>
                        <th style={{ padding: '10px' }}>Order ID</th>
                        <th style={{ padding: '10px' }}>Product</th>
                        <th style={{ padding: '10px' }}>Qty</th>
                        <th style={{ padding: '10px' }}>Price</th>
                        <th style={{ padding: '10px' }}>Status</th>
                        <th style={{ padding: '10px' }}>Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orders.length === 0 ? (
                        <tr>
                          <td colSpan="6" style={{ padding: '20px', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                            No orders recorded in Redis. Place an order to begin.
                          </td>
                        </tr>
                      ) : (
                        orders.map(o => (
                          <tr key={o.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.02)' }}>
                            <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--secondary)' }}>
                              {o.id ? o.id.substring(0, 8) : 'N/A'}...
                            </td>
                            <td style={{ padding: '10px', fontWeight: '600' }}>{o.productName || 'N/A'}</td>
                            <td style={{ padding: '10px' }}>{o.quantity || '0'}</td>
                            <td style={{ padding: '10px', color: 'var(--success)', fontFamily: 'var(--font-mono)' }}>
                              ${o.price ? parseFloat(o.price).toFixed(2) : '0.00'}
                            </td>
                            <td style={{ padding: '10px' }}>
                              <span style={{
                                padding: '3px 8px',
                                borderRadius: '12px',
                                fontSize: '10px',
                                fontWeight: '700',
                                display: 'inline-block',
                                background: o.status === 'PROCESSED' ? 'rgba(52, 211, 153, 0.12)' :
                                            o.status === 'PENDING' ? 'rgba(56, 189, 248, 0.12)' : 'rgba(248, 113, 113, 0.12)',
                                color: o.status === 'PROCESSED' ? '#34d399' :
                                       o.status === 'PENDING' ? '#38bdf8' : '#f87171',
                                border: `1px solid ${
                                  o.status === 'PROCESSED' ? 'rgba(52, 211, 153, 0.25)' :
                                  o.status === 'PENDING' ? 'rgba(56, 189, 248, 0.25)' : 'rgba(248, 113, 113, 0.25)'
                                }`
                              }}>
                                {o.status}
                              </span>
                            </td>
                            <td style={{ padding: '10px', color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>
                              {o.timestamp ? new Date(o.timestamp).toLocaleString() : 'N/A'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeView === 'logs' && (
              <div className="dashboard-panel event-log-panel" style={{ height: '620px' }}>
                <div className="panel-header">
                  <h2>RabbitMQ Queue Logs</h2>
                  <span className="tag tag-purple">SSE CLIENT</span>
                </div>
                <p className="panel-desc">Monitor queue logs. Content visibility restricted by active roles.</p>
                
                <div className="logs-scroll-area">
                  {hasRole(['Admin', 'Manager']) ? (
                    logs.length === 0 ? (
                      <div className="empty-logs-placeholder">
                        <div className="scanning-radar"></div>
                        <p>Listening to queue events... Place an order to see it update.</p>
                      </div>
                    ) : (
                      logs.map(log => (
                        <div key={log.id} className={`log-card log-type-${log.type}`}>
                          <div className="log-card-header">
                            <span className="log-label">{log.label}</span>
                            <span className="log-time">{log.time}</span>
                          </div>
                          {hasRole(['Admin']) ? (
                            <pre className="log-json">{JSON.stringify(log.payload, null, 2)}</pre>
                          ) : (
                            <div className="log-masked">
                              🔐 <em>Payload masked for Manager role</em>
                            </div>
                          )}
                        </div>
                      ))
                    )
                  ) : (
                    <div className="logs-access-denied">
                      <span className="denied-icon">🔒</span>
                      <h3>Access Denied</h3>
                      <p>Your role (Staff) does not have authorization to view live system logs. Switch to Manager or Admin to unlock.</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeView === 'diagnostics' && (
              <div className="dashboard-panel" style={{ height: '620px', width: '100%' }}>
                <div className="panel-header">
                  <h2>System Diagnostics</h2>
                  <span className="tag tag-purple">POLLY & HEALTH</span>
                </div>
                <p className="panel-desc">Resilience configuration, middleware parameters, and service connection lifecycles.</p>
                
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', flex: 1, overflowY: 'auto' }}>
                  {/* Service Connections card */}
                  <div style={{ background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border-color)', borderRadius: '12px', padding: '1.25rem' }}>
                    <h3 style={{ fontSize: '1rem', marginBottom: '1rem' }}>🔌 Connection Health status</h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem', background: 'rgba(255,255,255,0.01)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                        <div>
                          <strong style={{ display: 'block', fontSize: '0.85rem' }}>ASP.NET Web API</strong>
                          <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>Port 5000</span>
                        </div>
                        <span style={{ fontSize: '0.75rem', fontWeight: '700', padding: '2px 8px', borderRadius: '10px', background: healthStatus !== 'Offline' ? 'rgba(52,211,153,0.12)' : 'rgba(248,113,113,0.12)', color: healthStatus !== 'Offline' ? '#34d399' : '#f87171' }}>
                          ONLINE
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem', background: 'rgba(255,255,255,0.01)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                        <div>
                          <strong style={{ display: 'block', fontSize: '0.85rem' }}>Redis Key Value store</strong>
                          <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>Port 6379</span>
                        </div>
                        <span style={{ fontSize: '0.75rem', fontWeight: '700', padding: '2px 8px', borderRadius: '10px', background: healthStatus === 'Healthy' ? 'rgba(52,211,153,0.12)' : 'rgba(248,113,113,0.12)', color: healthStatus === 'Healthy' ? '#34d399' : '#f87171' }}>
                          {healthStatus === 'Healthy' ? 'HEALTHY' : 'UNHEALTHY'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem', background: 'rgba(255,255,255,0.01)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                        <div>
                          <strong style={{ display: 'block', fontSize: '0.85rem' }}>RabbitMQ message Broker</strong>
                          <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>Port 5672</span>
                        </div>
                        <span style={{ fontSize: '0.75rem', fontWeight: '700', padding: '2px 8px', borderRadius: '10px', background: healthStatus === 'Healthy' ? 'rgba(52,211,153,0.12)' : 'rgba(248,113,113,0.12)', color: healthStatus === 'Healthy' ? '#34d399' : '#f87171' }}>
                          {healthStatus === 'Healthy' ? 'HEALTHY' : 'UNHEALTHY'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Resilience policies card */}
                  <div style={{ background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border-color)', borderRadius: '12px', padding: '1.25rem' }}>
                    <h3 style={{ fontSize: '1rem', marginBottom: '1rem' }}>🛡️ Polly & DLQ Resilience Policies</h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                      <div style={{ background: 'rgba(255,255,255,0.01)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '0.6rem 0.8rem' }}>
                        <strong style={{ color: '#fff', display: 'block', marginBottom: '0.2rem' }}>Polly Retry with Jitter</strong>
                        All Redis & RabbitMQ connection and publication operations execute inside an exponential backoff loop with randomized jitter (Max 3 retries, base delay 1s).
                      </div>
                      <div style={{ background: 'rgba(255,255,255,0.01)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '0.6rem 0.8rem' }}>
                        <strong style={{ color: '#fff', display: 'block', marginBottom: '0.2rem' }}>Dead Letter Queue (DLQ)</strong>
                        Failing consumer events in `InventoryWorker` and `AnalyticsWorker` automatically route to dead letter exchange `microservices_orders.dlx` and end up in `.dlq` queues.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {toast && (
        <div className={`app-toast toast-${toast.type}`}>
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}

export default App;
