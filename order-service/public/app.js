// App.js - Real-time Dashboard Sync logic

const API_BASE = window.location.origin;
let eventSource = null;
let productsData = {};

document.addEventListener('DOMContentLoaded', () => {
  initDashboard();
  setupEventListeners();
});

// Main initialization
async function initDashboard() {
  await fetchInventory();
  await fetchAnalytics();
  setupEventSource();
}

// Setup Event Listeners
function setupEventListeners() {
  document.getElementById('btn-reset').addEventListener('click', resetSystem);
}

// Fetch Inventory levels
async function fetchInventory() {
  try {
    const res = await fetch(`${API_BASE}/api/inventory`);
    const products = await res.json();
    
    // Store in global dictionary
    products.forEach(p => {
      productsData[p.id] = p;
    });

    renderInventory();
  } catch (error) {
    console.error('Failed to load inventory:', error);
    showToast('Failed to load inventory from API', 'danger');
  }
}

// Fetch Analytics stats and Leaderboard
async function fetchAnalytics() {
  try {
    const res = await fetch(`${API_BASE}/api/analytics`);
    const data = await res.json();
    
    updateMetrics(data.metrics);
    renderLeaderboard(data.leaderboard);
  } catch (error) {
    console.error('Failed to load analytics:', error);
  }
}

// Render product list with simulated ordering buttons and stock tracks
function renderInventory() {
  const container = document.getElementById('products-container');
  if (!container) return;

  const sortedProducts = Object.values(productsData).sort((a, b) => a.id.localeCompare(b.id));

  if (sortedProducts.length === 0) {
    container.innerHTML = '<p class="card-desc">No products available.</p>';
    return;
  }

  container.innerHTML = sortedProducts.map(p => {
    // Determine progress bar color based on stock percentage
    const maxStock = p.id === 'LAPTOP' ? 10 : (p.id === 'PHONE' ? 20 : (p.id === 'TABLET' ? 15 : (p.id === 'WATCH' ? 30 : 25)));
    const percent = Math.min(Math.max((p.stock / maxStock) * 100, 0), 100);
    
    let colorClass = 'stock-high';
    if (percent <= 20) {
      colorClass = 'stock-low';
    } else if (percent <= 50) {
      colorClass = 'stock-medium';
    }

    const isOutOfStock = p.stock <= 0;

    return `
      <div class="product-row" id="prod-row-${p.id}">
        <div class="product-info">
          <span class="product-name">${p.name}</span>
          <span class="product-price">$${p.price.toFixed(2)}</span>
        </div>
        <div class="stock-bar-container">
          <div class="stock-labels">
            <span>Stock Status</span>
            <span>${p.stock} units left</span>
          </div>
          <div class="stock-track">
            <div class="stock-fill ${colorClass}" style="width: ${percent}%"></div>
          </div>
        </div>
        <div class="product-actions">
          <button 
            class="btn btn-order" 
            onclick="simulateOrder('${p.id}')"
            ${isOutOfStock ? 'disabled' : ''}
            style="${isOutOfStock ? 'opacity: 0.5; cursor: not-allowed; background: #374151;' : ''}">
            ${isOutOfStock ? 'Out of Stock' : 'Simulate Order'}
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Update metrics panel stats
function updateMetrics(metrics) {
  animateValue('stat-total', metrics.totalOrders);
  animateValue('stat-revenue', metrics.totalRevenue, true);
  animateValue('stat-success', metrics.successfulOrders);
  animateValue('stat-failed', metrics.failedOrders);
}

// Animate numbers updating
function animateValue(id, value, isCurrency = false) {
  const el = document.getElementById(id);
  if (!el) return;
  const valEl = el.querySelector('.stat-val');
  if (!valEl) return;

  const currentText = valEl.innerText.replace('$', '').replace(/,/g, '');
  const start = parseFloat(currentText) || 0;
  const end = parseFloat(value);
  
  if (start === end) return;

  const duration = 500;
  const startTime = performance.now();

  function update(currentTime) {
    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const current = start + (end - start) * progress;

    if (isCurrency) {
      valEl.innerText = `$${current.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    } else {
      valEl.innerText = Math.floor(current).toLocaleString();
    }

    if (progress < 1) {
      requestAnimationFrame(update);
    }
  }

  requestAnimationFrame(update);
}

// Render top selling products leaderboard
function renderLeaderboard(leaderboard) {
  const container = document.getElementById('leaderboard-container');
  if (!container) return;

  if (!leaderboard || leaderboard.length === 0) {
    container.innerHTML = '<p class="card-desc">No sales recorded yet.</p>';
    return;
  }

  container.innerHTML = leaderboard.map((item, index) => {
    const prod = productsData[item.productId] || { name: item.productId };
    return `
      <div class="leaderboard-item">
        <div class="leaderboard-rank">#${index + 1}</div>
        <div class="leaderboard-details">
          <div class="leaderboard-prod-name">${prod.name}</div>
          <div class="leaderboard-prod-id">${item.productId}</div>
        </div>
        <div class="leaderboard-value">
          <span class="leaderboard-score">${item.unitsSold}</span>
          <span class="leaderboard-suffix">units</span>
        </div>
      </div>
    `;
  }).join('');
}

// Simulate Order posting
async function simulateOrder(productId) {
  try {
    const response = await fetch(`${API_BASE}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        productId: productId,
        quantity: 1
      })
    });
    
    if (!response.ok) {
      const errData = await response.json();
      showToast(errData.error || 'Failed to place order', 'danger');
    }
  } catch (error) {
    console.error('API Error placing simulated order:', error);
    showToast('Failed to connect to Order Service API.', 'danger');
  }
}

// Reset entire database
async function resetSystem() {
  try {
    const res = await fetch(`${API_BASE}/api/reset`, { method: 'POST' });
    if (res.ok) {
      showToast('System data reset and seeded successfully!', 'success');
      // Clear logs immediately
      const logContainer = document.getElementById('event-log-container');
      logContainer.innerHTML = '';
    } else {
      showToast('Failed to reset system.', 'danger');
    }
  } catch (err) {
    console.error(err);
    showToast('Network error during reset.', 'danger');
  }
}

// Setup EventSource for SSE
function setupEventSource() {
  const statusIndicator = document.getElementById('sse-status');

  if (eventSource) {
    eventSource.close();
  }

  eventSource = new EventSource(`${API_BASE}/api/events`);

  eventSource.onopen = () => {
    statusIndicator.className = 'status-indicator connected';
    statusIndicator.querySelector('span:not(.pulse-dot)').innerText = 'SSE Gateway Connected';
  };

  eventSource.onerror = (err) => {
    console.error('SSE Error:', err);
    statusIndicator.className = 'status-indicator disconnected';
    statusIndicator.querySelector('span:not(.pulse-dot)').innerText = 'Gateway Reconnecting...';
  };

  eventSource.onmessage = (event) => {
    const envelope = JSON.parse(event.data);
    handleSSEMessage(envelope);
  };
}

// Parse SSE message type and handle side effects
function handleSSEMessage(envelope) {
  const { event, data } = envelope;

  if (event === 'connected') {
    addEventLog('connection', 'SSE Channel established', { status: 'OK' });
    return;
  }

  if (event === 'system.reset') {
    addEventLog('system-reset', 'System Data Reset', { action: 'Database reseeded, queue counters purged' });
    initDashboard();
    return;
  }

  // Handle order.created
  if (event === 'order.created') {
    addEventLog('order-created', 'Event [order.created]', data);
    fetchAnalytics(); // reload stats
    return;
  }

  // Handle order.processed
  if (event === 'order.processed') {
    addEventLog('order-processed', 'Event [order.processed]', data);
    showToast(`Order processed successfully! ID: ${data.orderId.substring(0, 8)}`, 'success');
    // Reload state
    fetchInventory();
    fetchAnalytics();
    return;
  }

  // Handle order.failed
  if (event === 'order.failed') {
    addEventLog('order-failed', 'Event [order.failed]', data);
    showToast(`Order failed: ${data.reason}`, 'danger');
    // Reload state
    fetchInventory();
    fetchAnalytics();
    return;
  }
}

// Add styled logs to the RabbitMQ Event Stream pane
function addEventLog(type, label, payload) {
  const container = document.getElementById('event-log-container');
  if (!container) return;

  // Remove placeholder if present
  const placeholder = container.querySelector('.log-placeholder');
  if (placeholder) {
    placeholder.remove();
  }

  const timeStr = new Date().toLocaleTimeString();
  const entry = document.createElement('div');
  entry.className = `event-entry ${type}`;
  
  // Format Payload as pretty-printed JSON
  const formattedPayload = JSON.stringify(payload, null, 2);

  entry.innerHTML = `
    <div class="event-header">
      <span>${label}</span>
      <span class="event-time">${timeStr}</span>
    </div>
    <div class="event-body">${formattedPayload}</div>
  `;

  // Prepend to show latest at the top
  container.insertBefore(entry, container.firstChild);

  // Keep a max of 20 log entries to prevent memory exhaustion
  if (container.children.length > 25) {
    container.removeChild(container.lastChild);
  }
}

// Show temporary toast message
function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  if (!toast) return;

  toast.className = `toast toast-${type} show`;
  toast.innerText = message;

  setTimeout(() => {
    toast.className = 'toast hidden';
  }, 3500);
}
