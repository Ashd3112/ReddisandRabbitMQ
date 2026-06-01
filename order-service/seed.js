const { createClient } = require('redis');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

async function seed() {
  const client = createClient({ url: REDIS_URL });
  
  client.on('error', (err) => console.error('Redis Client Error', err));
  
  try {
    await client.connect();
    console.log('Connected to Redis for seeding.');

    // Clear previous simulation keys to ensure a clean state
    const keys = await client.keys('inventory:*');
    const orderKeys = await client.keys('order:*');
    const metricKeys = await client.keys('metrics:*');
    const leaderboardKeys = await client.keys('sales:*');

    const allKeys = [...keys, ...orderKeys, ...metricKeys, ...leaderboardKeys];
    if (allKeys.length > 0) {
      await client.del(allKeys);
      console.log(`Cleared ${allKeys.length} existing keys.`);
    }

    // Seed products
    const products = {
      'LAPTOP': { name: 'Premium Laptop', stock: 10, price: 1299 },
      'PHONE': { name: 'Smart Phone X', stock: 20, price: 799 },
      'TABLET': { name: 'Pro Tablet 11', stock: 15, price: 499 },
      'WATCH': { name: 'Fitness Smartwatch', stock: 30, price: 199 },
      'HEADPHONES': { name: 'Noise-Cancelling Headphones', stock: 25, price: 149 }
    };

    for (const [id, details] of Object.entries(products)) {
      await client.hSet(`inventory:${id}`, {
        id: id,
        name: details.name,
        stock: details.stock.toString(),
        price: details.price.toString()
      });
      console.log(`Seeded inventory:${id} - ${details.name} (Stock: ${details.stock})`);
    }

    // Initialize metrics
    await client.set('metrics:total_orders', '0');
    await client.set('metrics:processed_orders', '0');
    await client.set('metrics:successful_orders', '0');
    await client.set('metrics:failed_orders', '0');
    await client.set('metrics:total_revenue', '0');

    // Initialize leaderboard with zero sales
    for (const id of Object.keys(products)) {
      await client.zAdd('sales:leaderboard', { score: 0, value: id });
    }

    console.log('Seeding complete! Redis is ready.');
  } catch (error) {
    console.error('Failed to seed Redis database:', error);
  } finally {
    await client.disconnect();
  }
}

// Check if running from CLI directly
if (require.main === module) {
  seed();
}

module.exports = seed;
