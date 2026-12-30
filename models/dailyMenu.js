const mongoose = require('mongoose');

const dailyMenuSchema = new mongoose.Schema({
    date: {
        type: String, // Format: YYYY-MM-DD
        required: true,
        unique: true
    },
    dayOfWeek: {
        type: String,
        enum: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
        required: true
    },
    // Emergency / Manual Service Off
    isServiceOff: {
        type: Boolean,
        default: false
    },
    // Weekday Configuration
    weekdayMenu: {
        lunchSabji: { type: String, default: '' },
        dinnerSabji: { type: String, default: '' },
        paneerSabji: { type: String, default: 'Paneer Butter Masala' },
        fixedPrice: { type: Number, default: 99 },
        // Distinct Menu Items for Lunch vs Dinner
        lunchItems: {
            type: [String],
            default: ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney', 'Chach']
        },
        dinnerItems: {
            type: [String],
            default: ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney']
        },
        // Deprecated but kept for backward compatibility (can be removed later)
        fixedItems: {
            type: [String],
            default: []
        },
        availableRotis: [{
            type: { type: String, required: false, default: 'Ghee Roti' }, // e.g., 'Wheat', 'Bajra'
            priceExtra: { type: Number, default: 0 },
            isDefault: { type: Boolean, default: false }
        }],
        extraRotiPrice: { type: Number, default: 10 },
        rotiType: { type: String, default: 'Ghee Roti' },
        defaultRotiQty: { type: Number, default: 4 }
    },
    // Three Thali Options (Regular, Desi Special, Paneer Special)
    thalis: {
        regular: {
            name: { type: String, default: 'Regular Thali' },
            description: { type: String, default: 'Daily comfort meal with home-style goodness' },
            price: { type: Number, default: 99 },
            isAvailable: { type: Boolean, default: true },
            image: { type: String, default: '/thali-regular.jpg' },
            dinnerImage: { type: String },
            uniqueItems: {
                type: [String],
                default: []
            },
            items: {
                type: [String],
                default: ['1 Seasonal Sabji', '4 Roti, Dal', 'Rice', 'Salad']
            }
        },
        desiSpecial: {
            name: { type: String, default: 'Desi Special Thali' },
            description: { type: String, default: 'Rich meal with extra roti, raita & garlic chutney' },
            price: { type: Number, default: 119 },
            isAvailable: { type: Boolean, default: false },
            image: { type: String, default: '/thali-desi.jpg' },
            dinnerImage: { type: String },
            uniqueItems: {
                type: [String],
                default: ['Boondi Raita', 'Lahsun Chutney']
            },
            items: {
                type: [String],
                default: ['1 Seasonal Sabji', 'Dal', '6 Ghee Roti / Chawal', 'Boondi Raita', 'Lahsun Chutney', 'Salad']
            }
        },
        paneerSpecial: {
            name: { type: String, default: 'Paneer Special Thali' },
            description: { type: String, default: 'Premium royal feast with rich paneer delicacy & sweet' },
            price: { type: Number, default: 199 },
            isAvailable: { type: Boolean, default: false },
            image: { type: String, default: '/thali-paneer.jpg' },
            dinnerImage: { type: String },
            uniqueItems: {
                type: [String],
                default: ['Boondi Raita', '1 Gulab Jamun']
            },
            items: {
                type: [String],
                default: ['1 Paneer Sabji', 'Dal', '4 Ghee Roti', 'Jeera Rice', 'Boondi Raita', 'Salad', '1 Gulab Jamun']
            }
        }
    },
    // Sunday Configuration
    sundayMenu: {
        // Sunday Lunch: Paratha Special Menu
        lunchItemName: { type: String, default: 'Sunday Special Paratha Menu' },
        lunchPrice: { type: Number, default: 99 },
        parathaTypes: { type: String, default: 'Aloo Paratha, Paneer Paratha, Pyaj Paratha' },
        lunchAccompaniments: { type: String, default: 'Fresh Dahi, Amul Butter, Hari Chutney, Achar' },
        lunchImage: { type: String, default: '/thali-enhanced.jpg' },
        isLunchSlotOpen: { type: Boolean, default: true },

        // Sunday Dinner: Special Feast
        specialItemName: { type: String, default: '' },
        price: { type: Number, default: 0 }, // Admin editable
        isDinnerSlotOpen: { type: Boolean, default: false }, // Admin toggle
        image: { type: String, default: '' },
        specialSabzi: { type: String, default: '' },
        dal: { type: String, default: '' },
        rice: { type: String, default: '' },
        rotiPuri: { type: String, default: '' },
        salad: { type: String, default: '' },
        dessert: { type: String, default: '' },
        description: { type: String, default: '' },
        isConfigured: { type: Boolean, default: false }
    },
    // Stats (Denormalized for quick access, or computed)
    stats: {
        lunchOrders: { type: Number, default: 0 },
        dinnerOrders: { type: Number, default: 0 },
        revenue: { type: Number, default: 0 }
    }
}, { timestamps: true });

module.exports = mongoose.model('DailyMenu', dailyMenuSchema);
