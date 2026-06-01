// test-simulation.js - Automated Concurrent Load Simulation
const http = require('http');

const API_HOST = 'localhost';
const API_PORT = 3000;

// Helper to make POST request to Order API
function placeOrder(productId, quantity) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ productId, quantity });
    
    const options = {
      hostname: API_HOST,
      port: API_PORT,
      path: '/api/orders',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': data.length
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(JSON.parse(body));
        } else {
          reject(new Error(`Status Code: ${res.statusCode}, Body: ${body}`));
        }
      });
    });

    req.on('error', (err) => reject(err));
    req.write(data);
    req.end();
  });
}

// Helper to fetch current state
function getJSON(path) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: API_HOST, port: API_PORT, path }, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          resolve(JSON.parse(body));
        } else {
          reject(new Error(`Failed to fetch ${path}, status code: ${res.statusCode}`));
        }
      });
    }).on('error', reject);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSimulation() {
  console.log('=== STARTING CONCURRENT ORDER SIMULATION ===');
  console.log('Fetching initial state...');

  try {
    const initialInventory = await getJSON('/api/inventory');
    const initialAnalytics = await getJSON('/api/analytics');
    
    console.log('\nInitial Inventory levels:');
    initialInventory.forEach(p => console.log(` - ${p.id}: Stock = ${p.stock}`));
    console.log(`Initial Successful Orders: ${initialAnalytics.metrics.successfulOrders}`);

    // Generate a burst of concurrent orders
    // We will place 15 orders of Laptops (initial stock is 10), so exactly 10 should succeed and 5 should fail!
    // We will also place 10 orders of Phones (initial stock is 20), so all 10 should succeed!
    console.log('\nPlacing 25 concurrent orders...');
    const orderPromises = [];
    
    // 15 Laptop orders
    for (let i = 0; i < 15; i++) {
      orderPromises.push(placeOrder('LAPTOP', 1));
    }
    // 10 Phone orders
    for (let i = 0; i < 10; i++) {
      orderPromises.push(placeOrder('PHONE', 1));
    }

    console.log('All API orders sent to Order Service. Awaiting queue processing...');
    const results = await Promise.allSettled(orderPromises);
    
    const fulfilled = results.filter(r => r.status === 'fulfilled').length;
    const rejected = results.filter(r => r.status === 'rejected').length;
    console.log(`HTTP Requests Completed: Fulfilled = ${fulfilled}, Rejected = ${rejected}`);

    // Wait for the background worker services (RabbitMQ queues & Redis writes) to finish processing
    console.log('Waiting 3 seconds for workers to process messages...');
    await sleep(3000);

    // Fetch new status
    const finalInventory = await getJSON('/api/inventory');
    const finalAnalytics = await getJSON('/api/analytics');

    console.log('\n=== SIMULATION RESULTS SUMMARY ===');
    console.log('Final Inventory levels:');
    finalInventory.forEach(p => {
      const initial = initialInventory.find(i => i.id === p.id).stock;
      console.log(` - ${p.id}: Stock: ${initial} -> ${p.stock} (Change: ${p.stock - initial})`);
    });

    console.log('\nAnalytics Metrics:');
    console.log(` - Total Orders Placed:  ${finalAnalytics.metrics.totalOrders}`);
    console.log(` - Processed Success:    ${finalAnalytics.metrics.successfulOrders}`);
    console.log(` - Processed Failed:     ${finalAnalytics.metrics.failedOrders}`);
    console.log(` - Total Revenue:        $${finalAnalytics.metrics.totalRevenue.toFixed(2)}`);

    console.log('\nSales Leaderboard:');
    finalAnalytics.leaderboard.forEach(item => {
      console.log(` - ${item.productId}: ${item.unitsSold} units sold`);
    });

    // Validations
    console.log('\nPerforming Assertions:');
    const laptopProd = finalInventory.find(p => p.id === 'LAPTOP');
    const phoneProd = finalInventory.find(p => p.id === 'PHONE');

    let allPassed = true;

    // Laptop stock must be exactly 0 (since we ordered 15 and had 10)
    if (laptopProd.stock === 0) {
      console.log('✅ PASS: LAPTOP stock reduced to 0 (no over-deduction).');
    } else {
      console.log(`❌ FAIL: LAPTOP stock is ${laptopProd.stock}, expected 0.`);
      allPassed = false;
    }

    // Phone stock must be exactly 10 (since we ordered 10 and had 20)
    if (phoneProd.stock === 10) {
      console.log('✅ PASS: PHONE stock reduced correctly to 10.');
    } else {
      console.log(`❌ FAIL: PHONE stock is ${phoneProd.stock}, expected 10.`);
      allPassed = false;
    }

    // Processed success should have increased by exactly 20 (10 laptops + 10 phones)
    const successDiff = finalAnalytics.metrics.successfulOrders - initialAnalytics.metrics.successfulOrders;
    if (successDiff === 20) {
      console.log('✅ PASS: Successful orders count increased by exactly 20.');
    } else {
      console.log(`❌ FAIL: Success count increased by ${successDiff}, expected 20.`);
      allPassed = false;
    }

    // Failed orders count should have increased by exactly 5 (the excess laptop orders)
    const failDiff = finalAnalytics.metrics.failedOrders - initialAnalytics.metrics.failedOrders;
    if (failDiff === 5) {
      console.log('✅ PASS: Failed orders count increased by exactly 5.');
    } else {
      console.log(`❌ FAIL: Failed count increased by ${failDiff}, expected 5.`);
      allPassed = false;
    }

    if (allPassed) {
      console.log('\n🎉 ALL SIMULATION TESTS PASSED! Microservices handled race-conditions perfectly.');
    } else {
      console.log('\n⚠️ SOME SIMULATION TESTS FAILED. Verify logs above.');
    }

  } catch (error) {
    console.error('Error during simulation run:', error);
  }
}

runSimulation();
