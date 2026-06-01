const amqp = require('amqplib');
const { createClient } = require('redis');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
const EXCHANGE_NAME = 'microservices_orders';
const QUEUE_NAME = 'analytics_queue';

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
      console.log('Analytics Service connected to Redis.');
      return;
    } catch (err) {
      console.log(`Analytics Service: Redis connection attempt ${i + 1} failed. Retrying in 2s...`);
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
      
      // Declare exchange
      await rabbitChannel.assertExchange(EXCHANGE_NAME, 'topic', { durable: true });
      
      // Declare worker queue
      await rabbitChannel.assertQueue(QUEUE_NAME, { durable: true });
      
      // Bind worker queue to both processed and failed keys
      await rabbitChannel.bindQueue(QUEUE_NAME, EXCHANGE_NAME, 'order.processed');
      await rabbitChannel.bindQueue(QUEUE_NAME, EXCHANGE_NAME, 'order.failed');
      
      // Set prefetch to 1 for fair dispatch
      await rabbitChannel.prefetch(1);
      
      console.log('Analytics Service connected to RabbitMQ and listening on order.processed / order.failed.');
      return;
    } catch (err) {
      console.log(`Analytics Service: RabbitMQ connection attempt ${i + 1} failed. Retrying in 2s...`);
      await sleep(2000);
    }
  }
  throw new Error('Failed to connect to RabbitMQ after multiple attempts.');
}

async function handleEvent(msg) {
  const content = msg.content.toString();
  const routingKey = msg.fields.routingKey;
  const data = JSON.parse(content);
  
  const { orderId, productId, quantity, price, status } = data;
  console.log(`[Analytics Service] Received event [${routingKey}] for order ${orderId}`);

  try {
    // 1. Increment total processed count
    await redisClient.incr('metrics:processed_orders');

    if (routingKey === 'order.processed') {
      // 2. Increment successful orders count
      await redisClient.incr('metrics:successful_orders');

      // 3. Increment total revenue (use float since prices can have decimals)
      if (price) {
        await redisClient.incrByFloat('metrics:total_revenue', parseFloat(price));
      }

      // 4. Update sales leaderboard (increment product's sold quantity in ZSET)
      if (productId && quantity) {
        await redisClient.zIncrBy('sales:leaderboard', parseInt(quantity, 10), productId);
        console.log(`[Analytics Service] Leaderboard updated: ${productId} += ${quantity}`);
      }
    } else if (routingKey === 'order.failed') {
      // 5. Increment failed orders count
      await redisClient.incr('metrics:failed_orders');
    }

    // Acknowledge message
    rabbitChannel.ack(msg);
  } catch (error) {
    console.error('Error recording analytics in worker:', error);
    // Nack and requeue
    rabbitChannel.nack(msg, false, true);
  }
}

async function start() {
  try {
    await connectRedis();
    await connectRabbitMQ();
    
    // Start consuming
    rabbitChannel.consume(QUEUE_NAME, handleEvent, { noAck: false });
  } catch (err) {
    console.error('Analytics Service startup failed:', err);
    process.exit(1);
  }
}

start();
