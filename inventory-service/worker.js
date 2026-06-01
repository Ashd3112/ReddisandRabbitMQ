const amqp = require('amqplib');
const { createClient } = require('redis');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
const EXCHANGE_NAME = 'microservices_orders';
const QUEUE_NAME = 'inventory_queue';

let redisClient;
let rabbitChannel;

// Helper to sleep
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectRedis() {
  redisClient = createClient({ url: REDIS_URL });
  redisClient.on('error', (err) => console.error('Redis Client Error', err));
  
  for (let i = 0; i < 10; i++) {
    try {
      await redisClient.connect();
      console.log('Inventory Service connected to Redis.');
      return;
    } catch (err) {
      console.log(`Inventory Service: Redis connection attempt ${i + 1} failed. Retrying in 2s...`);
      await sleep(2000);
    }
  }
  throw new Error('Failed to connect to Redis after multiple attempts.');
}

async function connectRabbitMQ() {
  for (let i = 0; i < 15; i++) {
    try {
      const connection = await amqp.connect(RABBITMQ_URL);
      rabbitChannel = await connection.createChannel();
      
      // Declare exchange (should match publisher)
      await rabbitChannel.assertExchange(EXCHANGE_NAME, 'topic', { durable: true });
      
      // Declare worker queue
      await rabbitChannel.assertQueue(QUEUE_NAME, { durable: true });
      
      // Bind worker queue to order.created routing key
      await rabbitChannel.bindQueue(QUEUE_NAME, EXCHANGE_NAME, 'order.created');
      
      // Set prefetch to 1 for fair dispatch and safe sequence handling
      await rabbitChannel.prefetch(1);
      
      console.log('Inventory Service connected to RabbitMQ and listening on order.created.');
      return;
    } catch (err) {
      console.log(`Inventory Service: RabbitMQ connection attempt ${i + 1} failed. Retrying in 2s...`);
      await sleep(2000);
    }
  }
  throw new Error('Failed to connect to RabbitMQ after multiple attempts.');
}

async function processOrder(msg) {
  const content = msg.content.toString();
  const order = JSON.parse(content);
  const { orderId, productId, quantity, price, productName } = order;

  console.log(`[Inventory Service] Received order processing request for ${orderId}: ${quantity}x ${productId}`);

  try {
    const productKey = `inventory:${productId}`;
    
    // 1. Perform atomic stock check and decrement in Redis
    const newStock = await redisClient.hIncrBy(productKey, 'stock', -quantity);
    
    if (newStock < 0) {
      // Out of stock: revert stock back to previous value
      await redisClient.hIncrBy(productKey, 'stock', quantity);
      
      console.log(`[Inventory Service] Out of stock for order ${orderId}. Reverting changes.`);

      // Update order status in Redis cache
      await redisClient.hSet(`order:${orderId}`, {
        status: 'FAILED_OUT_OF_STOCK'
      });

      // Publish failure back to RabbitMQ
      const failureEvent = {
        orderId,
        productId,
        productName,
        quantity,
        status: 'FAILED_OUT_OF_STOCK',
        reason: `Insufficient stock for ${productName} (Requested ${quantity})`,
        timestamp: new Date().toISOString()
      };

      rabbitChannel.publish(
        EXCHANGE_NAME,
        'order.failed',
        Buffer.from(JSON.stringify(failureEvent)),
        { persistent: true }
      );
    } else {
      // Success: Stock reserved successfully!
      console.log(`[Inventory Service] Stock successfully deducted. New stock of ${productId}: ${newStock}`);

      // Update order status in Redis cache
      await redisClient.hSet(`order:${orderId}`, {
        status: 'PROCESSED'
      });

      // Publish success back to RabbitMQ
      const successEvent = {
        orderId,
        productId,
        productName,
        quantity,
        price,
        status: 'PROCESSED',
        timestamp: new Date().toISOString()
      };

      rabbitChannel.publish(
        EXCHANGE_NAME,
        'order.processed',
        Buffer.from(JSON.stringify(successEvent)),
        { persistent: true }
      );
    }

    // Acknowledge message from queue
    rabbitChannel.ack(msg);
  } catch (error) {
    console.error('Error processing order in worker:', error);
    
    // Nack the message to requeue it or discard it
    // Here we requeue it if it was a temporary connection error
    console.log('[Inventory Service] Requeuing message due to processing error.');
    rabbitChannel.nack(msg, false, true);
  }
}

async function start() {
  try {
    await connectRedis();
    await connectRabbitMQ();
    
    // Start consuming
    rabbitChannel.consume(QUEUE_NAME, processOrder, { noAck: false });
  } catch (err) {
    console.error('Inventory Service startup failed:', err);
    process.exit(1);
  }
}

start();
