const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '.env') });
const MONGO_URI = process.env.MONGO_URI;

async function check() {
    await mongoose.connect(MONGO_URI);
    const Promotion = require('../models/promotion');
    const promos = await Promotion.find({});
    console.log('Promotions count:', promos.length);
    promos.forEach(p => {
        console.log(`- Code: ${p.code}, Name: ${p.name}, Type: ${p.type}, Value: ${p.value}, MinOrder: ${p.minOrderAmount}, Active: ${p.isActive}`);
    });
    process.exit(0);
}

check().catch(err => {
    console.error(err);
    process.exit(1);
});
