const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
const dns = require('dns');

dns.setServers(['8.8.8.8', '1.1.1.1']);

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const MONGO_URI = process.env.MONGO_URI;

if (!MONGO_URI) {
  console.error('MONGO_URI not found in .env');
  process.exit(1);
}

async function run() {
  try {
    console.log('Connecting to MongoDB Atlas...');
    await mongoose.connect(MONGO_URI);
    console.log('Connected successfully.');

    const DailyMenu = mongoose.model('DailyMenu', new mongoose.Schema({}, { strict: false }), 'dailymenus');
    const MenuItem = mongoose.model('MenuItem', new mongoose.Schema({}, { strict: false }), 'menuitems');

    // 1. Update DailyMenu records
    const dailyMenus = await DailyMenu.find({});
    console.log(`Found ${dailyMenus.length} DailyMenu records.`);

    for (const menu of dailyMenus) {
      const thalis = menu.get('thalis') || {};
      let modified = false;

      if (!thalis.regular) {
        thalis.regular = { name: 'Regular Thali', price: 99, isAvailable: true };
        modified = true;
      }

      if (!thalis.desiSpecial) {
        thalis.desiSpecial = { name: 'Desi Special Thali', price: 119, isAvailable: false };
        modified = true;
      } else if (thalis.desiSpecial.isAvailable !== false) {
        thalis.desiSpecial.isAvailable = false;
        modified = true;
      }

      if (!thalis.paneerSpecial) {
        thalis.paneerSpecial = { name: 'Paneer Special Thali', price: 199, isAvailable: false };
        modified = true;
      } else if (thalis.paneerSpecial.isAvailable !== false) {
        thalis.paneerSpecial.isAvailable = false;
        modified = true;
      }

      if (modified) {
        menu.set('thalis', thalis);
        menu.markModified('thalis');
        await menu.save();
        console.log(`Updated DailyMenu for date: ${menu.get('date')} -> Desi & Paneer thalis set to unavailable.`);
      } else {
        console.log(`DailyMenu for date: ${menu.get('date')} already had Desi & Paneer unavailable.`);
      }
    }

    // 2. Update MenuItem records (if any for thalis)
    const thaliMenuItems = await MenuItem.find({
      name: { $regex: /desi.*thali|paneer.*thali/i }
    });
    console.log(`Found ${thaliMenuItems.length} matching MenuItem records.`);

    for (const item of thaliMenuItems) {
      item.set('isAvailable', false);
      item.set('inStock', false);
      await item.save();
      console.log(`Updated MenuItem: ${item.get('name')} -> isAvailable: false, inStock: false.`);
    }

    console.log('\n[SUCCESS] Desi Special Thali and Paneer Special Thali are now UNAVAILABLE in MongoDB.');
    console.log('Admin can edit/enable them anytime via Daily Menu Editor or Inventory page.\n');

    await mongoose.disconnect();
    console.log('MongoDB disconnected.');
    process.exit(0);
  } catch (err) {
    console.error('Error during execution:', err);
    process.exit(1);
  }
}

run();
