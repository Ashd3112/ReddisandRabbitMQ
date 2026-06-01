import React, { useState, useEffect } from 'react';
import { RoleGuard } from './RoleGuard';

export const ProductCard = ({ product, onSimulateOrder, onUpdateInventory, maxStock }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [stockInput, setStockInput] = useState(product.stock);
  const [priceInput, setPriceInput] = useState(product.price);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setStockInput(product.stock);
    setPriceInput(product.price);
  }, [product]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    
    const parsedStock = parseInt(stockInput, 10);
    const parsedPrice = parseFloat(priceInput);

    if (isNaN(parsedStock) || parsedStock < 0) {
      setErrorMsg('Stock must be a non-negative integer.');
      return;
    }
    if (isNaN(parsedPrice) || parsedPrice < 0) {
      setErrorMsg('Price must be a non-negative number.');
      return;
    }

    const success = await onUpdateInventory(product.id, parsedStock, parsedPrice);
    if (success) {
      setIsEditing(false);
    } else {
      setErrorMsg('Failed to update inventory. Check permissions.');
    }
  };

  const percent = Math.min(Math.max((product.stock / maxStock) * 100, 0), 100);
  let colorClass = 'stock-high';
  if (percent <= 20) {
    colorClass = 'stock-low';
  } else if (percent <= 50) {
    colorClass = 'stock-medium';
  }

  const isOutOfStock = product.stock <= 0;

  return (
    <div className="product-row" id={`prod-row-${product.id}`}>
      <div className="product-info">
        <span className="product-name">{product.name}</span>
        <span className="product-price">${product.price.toFixed(2)}</span>
      </div>

      <div className="stock-bar-container">
        <div className="stock-labels">
          <span>Stock Level</span>
          <span>{product.stock} units left</span>
        </div>
        <div className="stock-track">
          <div className={`stock-fill ${colorClass}`} style={{ width: `${percent}%` }}></div>
        </div>
      </div>

      {!isEditing ? (
        <div className="product-actions">
          <RoleGuard roles={['Admin', 'Manager']}>
            <button 
              className="btn btn-secondary btn-small"
              onClick={() => setIsEditing(true)}
              style={{ marginRight: 'auto' }}
            >
              ✏️ Adjust Stock
            </button>
          </RoleGuard>

          <button 
            className="btn btn-order" 
            onClick={() => onSimulateOrder(product.id)}
            disabled={isOutOfStock}
            style={isOutOfStock ? { opacity: 0.5, cursor: 'not-allowed', background: '#374151' } : {}}
          >
            {isOutOfStock ? 'Out of Stock' : 'Simulate Order'}
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="inline-edit-form">
          <div className="form-grid">
            <div className="form-field">
              <label>Stock</label>
              <input 
                type="number" 
                value={stockInput} 
                onChange={(e) => setStockInput(e.target.value)} 
                min="0"
                step="1"
              />
            </div>
            <div className="form-field">
              <label>Price ($)</label>
              <input 
                type="number" 
                value={priceInput} 
                onChange={(e) => setPriceInput(e.target.value)} 
                min="0"
                step="0.01"
              />
            </div>
          </div>
          {errorMsg && <div className="form-error">{errorMsg}</div>}
          <div className="form-actions">
            <button type="button" className="btn btn-secondary btn-small" onClick={() => setIsEditing(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-save btn-small">
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
