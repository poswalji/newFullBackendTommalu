const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '.env') });
const MONGO_URI = process.env.MONGO_URI;

async function seedFirst20() {
    await mongoose.connect(MONGO_URI);
    const Promotion = require('../models/promotion');
    const User = require('../models/user');

    const admin = await User.findOne({});
    const adminId = admin ? admin._id : new mongoose.Types.ObjectId();

    const first20 = {
        code: 'FIRST20',
        name: 'First Order Special',
        description: 'Flat ₹20 OFF on your first delicious order!',
        type: 'fixed',
        discountValue: 20,
        minOrderAmount: 90,
        applicableTo: 'all',
        targetUsers: 'new_users',
        maxUsesPerUser: 1,
        validFrom: new Date('2024-01-01'),
        validUntil: new Date('2030-12-31'),
        isActive: true,
        createdBy: adminId
    };

    const res = await Promotion.findOneAndUpdate(
        { code: first20.code },
        { $set: first20 },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    console.log(`Successfully seeded/updated promotion: ${res.code}`);

    console.log('Done!');
    process.exit(0);
}

seedFirst20().catch(err => {
    console.error('Error seeding FIRST20:', err);
    process.exit(1);
});
