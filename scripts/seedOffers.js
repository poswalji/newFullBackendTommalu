const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '.env') });
const MONGO_URI = process.env.MONGO_URI;

async function seedPromos() {
    await mongoose.connect(MONGO_URI);
    const Promotion = require('../models/promotion');
    const User = require('../models/user');

    const admin = await User.findOne({});
    const adminId = admin ? admin._id : new mongoose.Types.ObjectId();

    const promos = [
        {
            code: 'THALI30',
            name: 'Save ₹30 on 3+ Thalis',
            description: 'Order 3 or more thalis and get flat ₹30 discount!',
            type: 'fixed',
            discountValue: 30,
            minOrderAmount: 250,
            applicableTo: 'all',
            targetUsers: 'all',
            maxUsesPerUser: 100,
            validFrom: new Date('2024-01-01'),
            validUntil: new Date('2030-12-31'),
            isActive: true,
            createdBy: adminId
        },
        {
            code: 'TOMMALU20',
            name: 'Flat ₹20 OFF',
            description: 'Enjoy ₹20 off on orders above ₹200.',
            type: 'fixed',
            discountValue: 20,
            minOrderAmount: 200,
            applicableTo: 'all',
            targetUsers: 'all',
            maxUsesPerUser: 100,
            validFrom: new Date('2024-01-01'),
            validUntil: new Date('2030-12-31'),
            isActive: true,
            createdBy: adminId
        },
        {
            code: 'FEAST50',
            name: 'Family Feast ₹50 OFF',
            description: 'Flat ₹50 off on group orders above ₹390.',
            type: 'fixed',
            discountValue: 50,
            minOrderAmount: 390,
            applicableTo: 'all',
            targetUsers: 'all',
            maxUsesPerUser: 100,
            validFrom: new Date('2024-01-01'),
            validUntil: new Date('2030-12-31'),
            isActive: true,
            createdBy: adminId
        },
        {
            code: 'FIRSTMEAL',
            name: 'Welcome ₹25 OFF',
            description: 'Welcome offer! Get flat ₹25 off on your meal.',
            type: 'fixed',
            discountValue: 25,
            minOrderAmount: 99,
            applicableTo: 'all',
            targetUsers: 'all',
            maxUsesPerUser: 100,
            validFrom: new Date('2024-01-01'),
            validUntil: new Date('2030-12-31'),
            isActive: true,
            createdBy: adminId
        }
    ];

    for (const p of promos) {
        await Promotion.findOneAndUpdate(
            { code: p.code },
            { $set: p },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );
        console.log(`Upserted promotion: ${p.code}`);
    }

    console.log('Done!');
    process.exit(0);
}

seedPromos().catch(err => {
    console.error(err);
    process.exit(1);
});
