const express = require('express');
const cors = require('cors');
const path = require('path');
const { createClient } = require('redis');
const amqp = require('amqplib');
const crypto = require('crypto');
const seed = require('./seed');

const PORT = process.env.PORT || 3000;
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
const EXCHANGE_NAME = 'microservices_orders';

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let redisClient;
let rabbitChannel;
let sseClients = [];

// Helper to sleep
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Connect to Redis with retry logic
async function connectRedis() {
  redisClient = createClient({ url: REDIS_URL });
  redisClient.on('error', (err) => console.error('Redis Client Error', err));
  
  for (let i = 0; i < 10; i++) {
    try {
      await redisClient.connect();
      console.log('Order Service connected to Redis.');
      
      // Check if inventory is seeded, if not run seed
      const keys = await redisClient.keys('inventory:*');
      if (keys.length === 0) {
        console.log('No inventory found. Seeding Redis...');
        await seed();
      }
      return;
    } catch (err) {
      console.log(`Redis connection attempt ${i + 1} failed. Retrying in 2s...`);
      await sleep(2000);
    }
  }
  throw new Error('Failed to connect to Redis after multiple attempts.');
}

// Connect to RabbitMQ with retry logic
async function connectRabbitMQ() {
  for (let i = 0; i < 15; i++) {
    try {
      const connection = await amqp.connect(RABBITMQ_URL);
      rabbitChannel = await connection.createChannel();
      
      // Declare the topic exchange
      await rabbitChannel.assertExchange(EXCHANGE_NAME, 'topic', { durable: true });
      
      console.log('Order Service connected to RabbitMQ.');

      // Setup a queue for the Order Service to monitor all order events for real-time UI updates
      const q = await rabbitChannel.assertQueue('', { exclusive: true });
      // Bind queue to exchange for all relevant routing keys
      await rabbitChannel.bindQueue(q.queue, EXCHANGE_NAME, 'order.*');
      
      // Consume messages to broadcast to connected clients via SSE
      rabbitChannel.consume(q.queue, (msg) => {
        if (msg !== null) {
          const content = msg.content.toString();
          const routingKey = msg.fields.routingKey;
          const data = JSON.parse(content);
          
          console.log(`Received message on Order Service queue [${routingKey}]:`, data);
          
          // Broadcast to SSE clients
          broadcastSSE({
            event: routingKey,
            data: data
          });
          
          rabbitChannel.ack(msg);
        }
      });

      return;
    } catch (err) {
      console.log(`RabbitMQ connection attempt ${i + 1} failed. Retrying in 2s...`);
      await sleep(2000);
    }
  }
  throw new Error('Failed to connect to RabbitMQ after multiple attempts.');
}

// Send event to all connected SSE clients
function broadcastSSE(data) {
  sseClients.forEach((client) => {
    client.res.write(`data: ${JSON.stringify(data)}\n\n`);
  });
}

// REST API Endpoints

// 1. Get all inventory items
app.get('/api/inventory', async (req, res) => {
  try {
    const keys = await redisClient.keys('inventory:*');
    const products = [];
    for (const key of keys) {
      const details = await redisClient.hGetAll(key);
      products.push({
        id: details.id,
        name: details.name,
        stock: parseInt(details.stock, 10),
        price: parseFloat(details.price)
      });
    }
    // Sort products by id
    products.sort((a, b) => a.id.localeCompare(b.id));
    res.json(products);
  } catch (error) {
    console.error('Error fetching inventory:', error);
    res.status(500).json({ error: 'Failed to fetch inventory from Redis.' });
  }
});

// 2. Place a new order
app.post('/api/orders', async (req, res) => {
  const { productId, quantity } = req.body;
  
  if (!productId || !quantity || quantity <= 0) {
    return res.status(400).json({ error: 'Invalid order input. Ensure productId and positive quantity are provided.' });
  }

  try {
    // 1. Fetch product details from Redis
    const productKey = `inventory:${productId}`;
    const productExists = await redisClient.exists(productKey);
    if (!productExists) {
      return res.status(404).json({ error: `Product ${productId} not found.` });
    }

    const product = await redisClient.hGetAll(productKey);
    const unitPrice = parseFloat(product.price);
    const stockAvailable = parseInt(product.stock, 10);
    const totalPrice = unitPrice * quantity;
    const orderId = crypto.randomUUID();

    // 2. Cache Order Status as PENDING in Redis
    const orderData = {
      id: orderId,
      productId: productId,
      productName: product.name,
      quantity: quantity.toString(),
      price: totalPrice.toFixed(2),
      status: 'PENDING',
      timestamp: new Date().toISOString()
    };

    await redisClient.hSet(`order:${orderId}`, orderData);
    
    // 3. Increment overall total orders metric
    await redisClient.incr('metrics:total_orders');

    // 4. Publish order_created message to RabbitMQ
    const message = {
      orderId,
      productId,
      productName: product.name,
      quantity,
      price: totalPrice,
      timestamp: orderData.timestamp
    };

    rabbitChannel.publish(
      EXCHANGE_NAME,
      'order.created',
      Buffer.from(JSON.stringify(message)),
      { persistent: true }
    );

    console.log(`[Order Service] Created order ${orderId} for ${quantity}x ${productId}. Event published.`);
    
    // Respond back to client with Pending state
    res.status(202).json({
      message: 'Order created and pending processing.',
      order: orderData
    });

  } catch (error) {
    console.error('Error creating order:', error);
    res.status(500).json({ error: 'Failed to process order creation.' });
  }
});

// 3. Fetch single order status
app.get('/api/orders/:id', async (req, res) => {
  const orderId = req.params.id;
  try {
    const orderExists = await redisClient.exists(`order:${orderId}`);
    if (!orderExists) {
      return res.status(404).json({ error: `Order ${orderId} not found.` });
    }
    const order = await redisClient.hGetAll(`order:${orderId}`);
    res.json(order);
  } catch (error) {
    console.error('Error fetching order status:', error);
    res.status(500).json({ error: 'Failed to fetch order.' });
  }
});

// 4. Get general statistics and leaderboards from Redis
app.get('/api/analytics', async (req, res) => {
  try {
    const totalOrders = await redisClient.get('metrics:total_orders') || '0';
    const processedOrders = await redisClient.get('metrics:processed_orders') || '0';
    const successfulOrders = await redisClient.get('metrics:successful_orders') || '0';
    const failedOrders = await redisClient.get('metrics:failed_orders') || '0';
    const totalRevenue = await redisClient.get('metrics:total_revenue') || '0';

    // Fetch leaderboard
    const leaderboardRaw = await redisClient.zRangeWithScores('sales:leaderboard', 0, -1);
    
    // ZSET is sorted in ascending order, so reverse it for descending sales
    const leaderboard = leaderboardRaw.map(item => ({
      productId: item.value,
      unitsSold: item.score
    })).reverse();

    res.json({
      metrics: {
        totalOrders: parseInt(totalOrders, 10),
        processedOrders: parseInt(processedOrders, 10),
        successfulOrders: parseInt(successfulOrders, 10),
        failedOrders: parseInt(failedOrders, 10),
        totalRevenue: parseFloat(totalRevenue)
      },
      leaderboard
    });
  } catch (error) {
    console.error('Error fetching analytics:', error);
    res.status(500).json({ error: 'Failed to fetch analytics from Redis.' });
  }
});

// 5. SSE Endpoint for real-time events push
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const clientId = Date.now();
  const newClient = { id: clientId, res };
  sseClients.push(newClient);

  console.log(`SSE Client connected: ${clientId}. Total clients: ${sseClients.length}`);

  // Send initial connection message
  res.write(`data: ${JSON.stringify({ event: 'connected', timestamp: new Date().toISOString() })}\n\n`);

  req.on('close', () => {
    sseClients = sseClients.filter(c => c.id !== clientId);
    console.log(`SSE Client disconnected: ${clientId}. Total clients: ${sseClients.length}`);
  });
});

// Simple RBAC authorization middleware
function authorize(allowedRoles = []) {
  return (req, res, next) => {
    const userRole = req.headers['x-user-role'];
    if (!userRole) {
      return res.status(401).json({ error: 'Authentication required. No role header provided.' });
    }
    
    const role = userRole.toLowerCase();
    if (!allowedRoles.map(r => r.toLowerCase()).includes(role)) {
      return res.status(403).json({ error: `Forbidden. Role '${userRole}' does not have permission for this action.` });
    }
    next();
  };
}

// 6. Update product inventory levels (Manager & Admin only)
app.put('/api/inventory/:id', authorize(['admin', 'manager']), async (req, res) => {
  const productId = req.params.id;
  const { stock, price } = req.body;
  
  if (stock === undefined && price === undefined) {
    return res.status(400).json({ error: 'Please provide stock or price to update.' });
  }

  try {
    const productKey = `inventory:${productId}`;
    const productExists = await redisClient.exists(productKey);
    if (!productExists) {
      return res.status(404).json({ error: `Product ${productId} not found.` });
    }

    const updates = {};
    if (stock !== undefined) {
      if (parseInt(stock, 10) < 0) {
        return res.status(400).json({ error: 'Stock cannot be negative.' });
      }
      updates.stock = parseInt(stock, 10).toString();
    }
    if (price !== undefined) {
      if (parseFloat(price) < 0) {
        return res.status(400).json({ error: 'Price cannot be negative.' });
      }
      updates.price = parseFloat(price).toString();
    }

    await redisClient.hSet(productKey, updates);
    const updatedProduct = await redisClient.hGetAll(productKey);

    // Broadcast the update via SSE
    broadcastSSE({
      event: 'inventory.updated',
      data: {
        id: productId,
        name: updatedProduct.name,
        stock: parseInt(updatedProduct.stock, 10),
        price: parseFloat(updatedProduct.price)
      }
    });

    console.log(`[Order Service] Product ${productId} updated by role ${req.headers['x-user-role']}:`, updates);
    res.json({
      message: 'Product updated successfully.',
      product: {
        id: productId,
        name: updatedProduct.name,
        stock: parseInt(updatedProduct.stock, 10),
        price: parseFloat(updatedProduct.price)
      }
    });
  } catch (error) {
    console.error('Error updating product:', error);
    res.status(500).json({ error: 'Failed to update product in Redis.' });
  }
});

// Reset endpoint for convenience (Admin only)
app.post('/api/reset', authorize(['admin']), async (req, res) => {
  try {
    await seed();
    broadcastSSE({ event: 'system.reset', timestamp: new Date().toISOString() });
    res.json({ message: 'Database reset and seeded successfully.' });
  } catch (error) {
    console.error('Error resetting database:', error);
    res.status(500).json({ error: 'Failed to reset database.' });
  }
});

// Start Server
async function start() {
  try {
    await connectRedis();
    await connectRabbitMQ();
    app.listen(PORT, () => {
      console.log(`Order Service API running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Order Service start failed:', error);
    process.exit(1);
  }
}

start();
