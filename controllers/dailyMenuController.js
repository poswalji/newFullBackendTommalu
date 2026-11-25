const mongoose = require('mongoose');
const DailyMenu = require('../models/dailyMenu');
const Order = require('../models/orderSchema');
const Payment = require('../models/payment');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/asyncHandler');
const emailService = require('../utils/emailService');
const notificationService = require('../services/notificationService');
const User = require('../models/user');
const firebase = require('../utils/firebase');
const { normalizeLegacyOrder, normalizeNewOrder, mapStatusToOriginal } = require('../utils/orderNormalizer');

// Helper to get current Indian time
const getIndianTime = () => {
    return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
};

const getTodayDateString = () => {
    const d = getIndianTime();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const getDayName = () => {
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    return days[getIndianTime().getDay()];
};

// Helper to get or create necessary reference documents for strict OrderSchema
const ensureReferences = async () => {
    const Store = require('../models/store');
    const MenuItem = require('../models/menuItems');

    // 1. Get/Create Store
    let store = await Store.findOne({ storeName: "Tommalu Home Kitchen" });
    if (!store) {
        store = await Store.create({
            storeName: "Tommalu Home Kitchen",
            ownerId: new mongoose.Types.ObjectId(), // Placeholder
            address: "Jaipur",
            city: "Jaipur",
            pincode: "302001",
            phone: "9999999999",
            category: "Homemade Food",
            isOpen: true
        });
    }

    // 2. Get/Create Menu Items for the 3 Thalis
    let regularItem = await MenuItem.findOne({ name: "Regular Thali", storeId: store._id });
    if (!regularItem) {
        regularItem = await MenuItem.create({
            storeId: store._id,
            name: "Regular Thali",
            price: 99,
            category: "Homemade Food",
            description: "Regular Thali with 1 Seasonal Sabji, 4 Roti, Dal, Rice, Salad",
            foodType: "veg"
        });
    }

    let desiItem = await MenuItem.findOne({ name: "Desi Special Thali", storeId: store._id });
    if (!desiItem) {
        desiItem = await MenuItem.create({
            storeId: store._id,
            name: "Desi Special Thali",
            price: 119,
            category: "Homemade Food",
            description: "Desi Special Thali with 1 Seasonal Sabji, Dal, 6 Ghee Roti / Chawal, Boondi Raita, Lahsun Chutney, Salad",
            foodType: "veg"
        });
    }

    let paneerItem = await MenuItem.findOne({ name: "Paneer Special Thali", storeId: store._id });
    if (!paneerItem) {
        paneerItem = await MenuItem.create({
            storeId: store._id,
            name: "Paneer Special Thali",
            price: 199,
            category: "Homemade Food",
            description: "Paneer Special Thali with 1 Paneer Sabji, Dal, 4 Ghee Roti, Jeera Rice, Boondi Raita, Salad, 1 Gulab Jamun",
            foodType: "veg"
        });
    }

    // Legacy dailyItem fallback
    let dailyItem = await MenuItem.findOne({ name: "DAILY HOME-MADE THALI", storeId: store._id }) || regularItem;

    return { store, dailyItem, regularItem, desiItem, paneerItem };
};

// --- CORE BUSINESS LOGIC ---

// 1. Get Today's Menu (Public)
exports.getTodayMenu = catchAsync(async (req, res, next) => {
    const todayStr = getTodayDateString();
    const dayName = getDayName();

    let menu = await DailyMenu.findOne({ date: todayStr });

    // Auto-create if not exists (Auto Reset Logic)
    if (!menu) {
        let lunchSabji = 'Sabji';
        let dinnerSabji = 'Sabji';
        let lunchItems = ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney', 'Chach'];
        let dinnerItems = ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney'];

        menu = await DailyMenu.create({
            date: todayStr,
            dayOfWeek: dayName,
            weekdayMenu: {
                lunchSabji: lunchSabji, // Default
                dinnerSabji: dinnerSabji, // Default
                lunchItems: lunchItems,
                dinnerItems: dinnerItems
            }
        });
    }

    const now = getIndianTime();
    const currentHour = now.getHours();
    const currentMinute = now.getMinutes();
    const totalMinutes = currentHour * 60 + currentMinute;

    // Slot Logic
    // Lunch: Closes at 4:00 PM (16:00)
    let isLunchOpen = currentHour < 16;
    // Lunch delivery charge: ₹30 after 1:00 PM (13:00)
    let lunchDeliveryCharge = totalMinutes >= 13 * 60 ? 30 : 0;

    // Dinner: Closes at 11:00 PM (23:00)
    let isDinnerOpen = currentHour < 23;
    // Dinner delivery charge: ₹30 after 9:00 PM (21:00)
    let dinnerDeliveryCharge = totalMinutes >= 21 * 60 ? 30 : 0;

    // Response formatting based on Day
    let responseData = {
        date: menu.date,
        day: menu.dayOfWeek,
        isSunday: menu.dayOfWeek === 'Sunday',
        slots: {
            lunch: {
                isOpen: isLunchOpen,
                deliveryTime: "1:00–2:00 PM",
                deliveryCharge: lunchDeliveryCharge,
                message: isLunchOpen
                    ? (lunchDeliveryCharge > 0 ? "Orders Open (₹30 Delivery)" : "Preorders Open (Free Delivery)")
                    : "Preorders Closed"
            },
            dinner: {
                isOpen: isDinnerOpen,
                deliveryTime: "7:00–8:00 PM",
                deliveryCharge: dinnerDeliveryCharge,
                message: isDinnerOpen
                    ? (dinnerDeliveryCharge > 0 ? "Orders Open (₹30 Delivery)" : "Preorders Open (Free Delivery)")
                    : "Preorders Closed"
            }
        },
        isServiceOff: menu.isServiceOff || false
    };

    if (menu.isServiceOff) {
        responseData.slots.lunch.isOpen = false;
        responseData.slots.dinner.isOpen = false;
        responseData.slots.lunch.message = "Service Off";
        responseData.slots.dinner.message = "Service Off";
    }

    if (menu.dayOfWeek === 'Sunday') {
        const sm = menu.sundayMenu || {};

        // Sunday Lunch: Paratha Special Menu
        const lunchName = sm.lunchItemName || "Sunday Special Paratha Menu";
        const lunchPrice = sm.lunchPrice || 99;
        const parathaTypes = sm.parathaTypes || "Aloo Paratha, Paneer Paratha, Pyaj Paratha";
        const lunchAccompaniments = sm.lunchAccompaniments || "Fresh Dahi, Amul Butter, Hari Chutney, Achar";
        const lunchImage = sm.lunchImage || sm.image || "/thali-enhanced.jpg";

        const lunchIncludes = [
            parathaTypes ? `Parathas: ${parathaTypes}` : null,
            lunchAccompaniments ? `Accompaniments: ${lunchAccompaniments}` : null
        ].filter(Boolean);

        // Sunday Dinner: Special Feast
        const specialName = sm.specialItemName || sm.specialSabzi || "Sunday Special Feast";
        const dinnerPrice = sm.price || 149;
        const dinnerImage = sm.image || "/thali-enhanced.jpg";

        // Build items array from structured fields without any category prefixes
        const cleanDishName = (val) => {
            if (!val || typeof val !== 'string') return '';
            return val
                .replace(/^(special\s*sabzi|special\s*sabji|sabzi|sabji|roti\s*\/\s*puri|puri\s*\/\s*roti|roti\s*puri|dal|rice|salad|dessert|sweet)\s*:\s*/i, '')
                .trim();
        };

        const sundayComponents = [
            sm.rotiPuri ? cleanDishName(sm.rotiPuri) : null,
            sm.dal ? cleanDishName(sm.dal) : null,
            sm.specialSabzi ? cleanDishName(sm.specialSabzi) : null,
            sm.dessert ? cleanDishName(sm.dessert) : null,
            sm.rice ? cleanDishName(sm.rice) : null,
            sm.salad ? cleanDishName(sm.salad) : null
        ].filter(Boolean);

        const dinnerIncludes = sundayComponents.length > 0
            ? sundayComponents
            : ["Special Preparation", "Dessert", "Accompaniments"];

        responseData.product = {
            name: "Sunday Special Menu",
            itemName: specialName,
            price: dinnerPrice,
            description: sm.description || specialName,
            image: dinnerImage,
            specialSabzi: sm.specialSabzi || "",
            dal: sm.dal || "",
            rice: sm.rice || "",
            rotiPuri: sm.rotiPuri || "",
            salad: sm.salad || "",
            dessert: sm.dessert || "",

            // Explicit Slot Products: Lunch = Parathas, Dinner = Special Feast
            lunchProduct: {
                name: lunchName,
                itemName: lunchName,
                price: lunchPrice,
                parathas: parathaTypes,
                accompaniments: lunchAccompaniments,
                image: lunchImage,
                includes: lunchIncludes.length > 0 ? lunchIncludes : ["Special Parathas", "Fresh Dahi", "Butter & Chutney"]
            },
            dinnerProduct: {
                name: specialName,
                itemName: specialName,
                price: dinnerPrice,
                image: dinnerImage,
                includes: dinnerIncludes
            }
        };

        // Sunday Slots Rule
        if (!sm.isDinnerSlotOpen) {
            responseData.slots.dinner.isOpen = false;
            responseData.slots.dinner.message = "No Dinner Service Today";
        }
        if (sm.isLunchSlotOpen === false) {
            responseData.slots.lunch.isOpen = false;
            responseData.slots.lunch.message = "No Lunch Service Today";
        }
        // Include availableRotis for Sunday if configured (using weekdayMenu storage)
        responseData.product.availableRotis = menu.weekdayMenu?.availableRotis || [];
    } else {
        const defaultLunch = ['5 Ghee Roti', 'Salad', 'Dal OR Lahsun Chutney', 'Desi Chhach'];
        const defaultDinner = ['5 Ghee Roti', 'Salad', 'Dal OR Lahsun Chutney', 'Desi Chhach'];

        const lunchItems = (menu.weekdayMenu.lunchItems && menu.weekdayMenu.lunchItems.length > 0)
            ? menu.weekdayMenu.lunchItems
            : (menu.weekdayMenu.fixedItems && menu.weekdayMenu.fixedItems.length > 0) ? menu.weekdayMenu.fixedItems : defaultLunch;

        const dinnerItems = (menu.weekdayMenu.dinnerItems && menu.weekdayMenu.dinnerItems.length > 0)
            ? menu.weekdayMenu.dinnerItems
            : (menu.weekdayMenu.fixedItems && menu.weekdayMenu.fixedItems.length > 0) ? menu.weekdayMenu.fixedItems : defaultDinner;

        responseData.product = {
            name: "DAILY HOME-MADE THALI",
            price: menu.weekdayMenu.fixedPrice || 99,
            lunchItems: lunchItems,
            dinnerItems: dinnerItems,
            // 'includes' legacy
            includes: lunchItems,
            lunchSabji: menu.weekdayMenu.lunchSabji,
            dinnerSabji: menu.weekdayMenu.dinnerSabji,
            rotiType: menu.weekdayMenu.rotiType || "Ghee Roti",
            defaultRotiQty: menu.weekdayMenu.defaultRotiQty || 4,
            availableRotis: menu.weekdayMenu.availableRotis || [],
            extraRotiPrice: menu.weekdayMenu.extraRotiPrice || 10
        };
    }

    // Three Thali Options (Regular, Desi Special, Paneer Special)
    const regularPrice = menu.thalis?.regular?.price || menu.weekdayMenu?.fixedPrice || 99;
    const desiPrice = menu.thalis?.desiSpecial?.price || 119;
    const paneerPrice = menu.thalis?.paneerSpecial?.price || 199;
    const paneerSabji = menu.weekdayMenu?.paneerSabji || "Paneer Butter Masala";

    const regularItems = (menu.thalis?.regular?.items && menu.thalis.regular.items.length > 0)
        ? menu.thalis.regular.items
        : (menu.weekdayMenu?.lunchItems && menu.weekdayMenu.lunchItems.length > 0)
            ? menu.weekdayMenu.lunchItems
            : [
                "1 Seasonal Sabji",
                "4 Roti, Dal",
                "Rice",
                "Salad"
            ];

    const desiItems = (menu.thalis?.desiSpecial?.items && menu.thalis.desiSpecial.items.length > 0)
        ? menu.thalis.desiSpecial.items
        : [
            "1 Seasonal Sabji",
            "Dal",
            "6 Ghee Roti / Chawal",
            "Boondi Raita",
            "Lahsun Chutney",
            "Salad"
        ];

    const paneerItems = (menu.thalis?.paneerSpecial?.items && menu.thalis.paneerSpecial.items.length > 0)
        ? menu.thalis.paneerSpecial.items
        : [
            "1 Paneer Sabji",
            "Dal",
            "4 Ghee Roti",
            "Jeera Rice",
            "Boondi Raita",
            "Salad",
            "1 Gulab Jamun"
        ];

    responseData.paneerSabji = paneerSabji;
    responseData.thalis = {
        regular: {
            id: "regular",
            name: "Regular Thali",
            description: menu.thalis?.regular?.description || "Daily comfort meal with home-style goodness",
            price: regularPrice,
            isAvailable: menu.thalis?.regular?.isAvailable !== false,
            image: menu.thalis?.regular?.image || "/thali-regular.jpg",
            badge: "Everyday Value",
            uniqueItems: menu.thalis?.regular?.uniqueItems || [],
            items: regularItems
        },
        desiSpecial: {
            id: "desiSpecial",
            name: "Desi Special Thali",
            description: menu.thalis?.desiSpecial?.description || "Rich meal with extra roti, raita & garlic chutney",
            price: desiPrice,
            isAvailable: Boolean(menu.thalis?.desiSpecial?.isAvailable),
            image: menu.thalis?.desiSpecial?.image || "/thali-desi.jpg",
            badge: "Desi Ghee & Raita",
            uniqueItems: menu.thalis?.desiSpecial?.uniqueItems || ["Boondi Raita", "Lahsun Chutney"],
            items: desiItems
        },
        paneerSpecial: {
            id: "paneerSpecial",
            name: "Paneer Special Thali",
            description: menu.thalis?.paneerSpecial?.description || "Premium royal feast with rich paneer delicacy & sweet",
            price: paneerPrice,
            isAvailable: Boolean(menu.thalis?.paneerSpecial?.isAvailable),
            image: menu.thalis?.paneerSpecial?.image || "/thali-paneer.jpg",
            badge: "Royal Paneer Feast",
            uniqueItems: menu.thalis?.paneerSpecial?.uniqueItems || ["Boondi Raita", "1 Gulab Jamun"],
            items: paneerItems
        }
    };

    if (menu.dayOfWeek === 'Sunday') {
        // Weekday 3 thalis are disabled on Sunday!
        if (responseData.thalis?.regular) responseData.thalis.regular.isAvailable = false;
        if (responseData.thalis?.desiSpecial) responseData.thalis.desiSpecial.isAvailable = false;
        if (responseData.thalis?.paneerSpecial) responseData.thalis.paneerSpecial.isAvailable = false;
    }

    responseData.sundayMenu = {
        // Sunday Lunch (Paratha Special Menu)
        lunchItemName: menu.sundayMenu?.lunchItemName || 'Sunday Special Paratha Menu',
        lunchPrice: menu.sundayMenu?.lunchPrice || 99,
        parathaTypes: menu.sundayMenu?.parathaTypes || 'Aloo Paratha, Paneer Paratha, Pyaj Paratha',
        lunchAccompaniments: menu.sundayMenu?.lunchAccompaniments || 'Fresh Dahi, Amul Butter, Hari Chutney, Achar',
        lunchImage: menu.sundayMenu?.lunchImage || '',
        isLunchSlotOpen: menu.sundayMenu?.isLunchSlotOpen ?? true,

        // Sunday Dinner (Special Feast)
        specialItemName: menu.sundayMenu?.specialItemName || '',
        price: menu.sundayMenu?.price || 0,
        isDinnerSlotOpen: menu.sundayMenu?.isDinnerSlotOpen ?? false,
        image: menu.sundayMenu?.image || '',
        specialSabzi: menu.sundayMenu?.specialSabzi || '',
        dal: menu.sundayMenu?.dal || '',
        rice: menu.sundayMenu?.rice || '',
        rotiPuri: menu.sundayMenu?.rotiPuri || '',
        salad: menu.sundayMenu?.salad || '',
        dessert: menu.sundayMenu?.dessert || '',
        description: menu.sundayMenu?.description || '',
        isConfigured: menu.sundayMenu?.isConfigured || false
    };

    res.status(200).json({
        success: true,
        data: responseData
    });
});

// 2. Admin Update Menu
exports.updateMenu = catchAsync(async (req, res, next) => {
    // Allow updating future dates
    const targetDate = String(req.body.date || getTodayDateString()).trim();
    let menu = await DailyMenu.findOne({ date: targetDate });

    // Auto-create if not exists (for future dates)
    if (!menu) {
        // Accurately determine day of week for targetDate in India local context
        let dayName = 'Monday';
        const parts = String(targetDate).split('-');
        if (parts.length === 3) {
            const dateObj = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12, 0, 0);
            const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            dayName = days[dateObj.getDay()];
        } else {
            const dateObj = new Date(targetDate);
            const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            dayName = days[dateObj.getDay()];
        }

        let lunchSabji = 'Sabji';
        let dinnerSabji = 'Sabji';
        let lunchItems = ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney', 'Chach'];
        let dinnerItems = ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney'];

        try {
            menu = await DailyMenu.create({
                date: targetDate,
                dayOfWeek: dayName,
                weekdayMenu: {
                    lunchSabji: lunchSabji,
                    dinnerSabji: dinnerSabji,
                    lunchItems: lunchItems,
                    dinnerItems: dinnerItems
                }
            });
        } catch (createErr) {
            menu = await DailyMenu.findOne({ date: targetDate });
        }
    }

    if (!menu) {
        return next(new AppError('Daily menu not initialized', 404));
    }

    if (!menu.weekdayMenu) menu.weekdayMenu = {};
    if (!menu.thalis) menu.thalis = {};
    if (!menu.sundayMenu) menu.sundayMenu = {};
    if (!menu.stats) menu.stats = { lunchOrders: 0, dinnerOrders: 0, revenue: 0 };

    const {
        lunchSabji,
        dinnerSabji,
        weekdayPrice,
        weekdayItems,
        lunchItems,
        dinnerItems,
        sundayItemName,
        sundayPrice,
        sundayDinnerOpen,
        sundayLunchOpen,
        sundayImage,
        specialSabzi,
        dal,
        rice,
        rotiPuri,
        salad,
        dessert,
        sundayDescription,
        description,
        isSundayConfigured,
        extraRotiPrice,
        isServiceOff
    } = req.body;

    // Weekday Sabji & Accompaniments
    if (lunchSabji !== undefined) menu.weekdayMenu.lunchSabji = lunchSabji;
    if (dinnerSabji !== undefined) menu.weekdayMenu.dinnerSabji = dinnerSabji;
    if (weekdayPrice !== undefined) menu.weekdayMenu.fixedPrice = Number(weekdayPrice);

    if (lunchItems !== undefined) menu.weekdayMenu.lunchItems = lunchItems;
    if (dinnerItems !== undefined) menu.weekdayMenu.dinnerItems = dinnerItems;
    if (weekdayItems && !lunchItems) menu.weekdayMenu.fixedItems = weekdayItems;

    if (extraRotiPrice !== undefined) menu.weekdayMenu.extraRotiPrice = Number(extraRotiPrice);
    if (req.body.availableRotis) {
        menu.weekdayMenu.availableRotis = req.body.availableRotis;
    }

    // Sunday Configuration (structured special menu fields)
    if (!menu.sundayMenu) {
        menu.sundayMenu = {};
    }

    // Sunday Lunch (Paratha Special Menu)
    if (req.body.lunchItemName !== undefined) menu.sundayMenu.lunchItemName = String(req.body.lunchItemName).trim();
    if (req.body.sundayLunchItemName !== undefined) menu.sundayMenu.lunchItemName = String(req.body.sundayLunchItemName).trim();

    if (req.body.lunchPrice !== undefined && req.body.lunchPrice !== '') menu.sundayMenu.lunchPrice = Number(req.body.lunchPrice);
    if (req.body.sundayLunchPrice !== undefined && req.body.sundayLunchPrice !== '') menu.sundayMenu.lunchPrice = Number(req.body.sundayLunchPrice);

    if (req.body.parathaTypes !== undefined) menu.sundayMenu.parathaTypes = String(req.body.parathaTypes).trim();
    if (req.body.sundayParathaTypes !== undefined) menu.sundayMenu.parathaTypes = String(req.body.sundayParathaTypes).trim();
    if (req.body.sundayParathas !== undefined) menu.sundayMenu.parathaTypes = String(req.body.sundayParathas).trim();

    if (req.body.lunchAccompaniments !== undefined) menu.sundayMenu.lunchAccompaniments = String(req.body.lunchAccompaniments).trim();
    if (req.body.sundayLunchAccompaniments !== undefined) menu.sundayMenu.lunchAccompaniments = String(req.body.sundayLunchAccompaniments).trim();

    if (req.body.sundayLunchImage !== undefined) menu.sundayMenu.lunchImage = String(req.body.sundayLunchImage).trim();
    if (req.body.sundayLunchOpen !== undefined) menu.sundayMenu.isLunchSlotOpen = Boolean(req.body.sundayLunchOpen);

    // Sunday Dinner (Special Feast)
    if (sundayItemName !== undefined) menu.sundayMenu.specialItemName = String(sundayItemName).trim();
    if (sundayPrice !== undefined && sundayPrice !== '') menu.sundayMenu.price = Number(sundayPrice);
    if (sundayDinnerOpen !== undefined) menu.sundayMenu.isDinnerSlotOpen = Boolean(sundayDinnerOpen);
    if (sundayImage !== undefined) menu.sundayMenu.image = String(sundayImage).trim();
    if (specialSabzi !== undefined) menu.sundayMenu.specialSabzi = String(specialSabzi).trim();
    if (dal !== undefined) menu.sundayMenu.dal = String(dal).trim();
    if (rice !== undefined) menu.sundayMenu.rice = String(rice).trim();
    if (rotiPuri !== undefined) menu.sundayMenu.rotiPuri = String(rotiPuri).trim();
    if (salad !== undefined) menu.sundayMenu.salad = String(salad).trim();
    if (dessert !== undefined) menu.sundayMenu.dessert = String(dessert).trim();
    if (sundayDescription !== undefined || description !== undefined) {
        menu.sundayMenu.description = String(sundayDescription || description || '').trim();
    }

    if (!menu.sundayMenu.specialItemName && menu.sundayMenu.specialSabzi) {
        menu.sundayMenu.specialItemName = menu.sundayMenu.specialSabzi;
    }

    // Mark as configured if items or price exist or explicitly indicated
    if (isSundayConfigured !== undefined) {
        menu.sundayMenu.isConfigured = Boolean(isSundayConfigured);
    } else if (
        menu.sundayMenu.parathaTypes ||
        menu.sundayMenu.specialItemName ||
        menu.sundayMenu.specialSabzi ||
        menu.sundayMenu.dal ||
        (menu.sundayMenu.price > 0 && menu.sundayMenu.rotiPuri)
    ) {
        menu.sundayMenu.isConfigured = true;
    }

    // Update Thalis Configuration (Regular, Desi Special, Paneer Special)
    if (!menu.thalis) {
        menu.thalis = {
            regular: { name: 'Regular Thali', price: 99, isAvailable: true, items: ['1 Seasonal Sabji', '4 Roti, Dal', 'Rice', 'Salad'] },
            desiSpecial: { name: 'Desi Special Thali', price: 119, isAvailable: false, items: ['1 Seasonal Sabji', 'Dal', '6 Ghee Roti / Chawal', 'Boondi Raita', 'Lahsun Chutney', 'Salad'] },
            paneerSpecial: { name: 'Paneer Special Thali', price: 199, isAvailable: false, items: ['1 Paneer Sabji', 'Dal', '4 Ghee Roti', 'Jeera Rice', 'Boondi Raita', 'Salad', '1 Gulab Jamun'] }
        };
    }

    if (req.body.paneerSabji) {
        menu.weekdayMenu.paneerSabji = req.body.paneerSabji;
    }

    if (req.body.regularPrice !== undefined) {
        menu.thalis.regular.price = Number(req.body.regularPrice);
        menu.weekdayMenu.fixedPrice = Number(req.body.regularPrice);
    }
    if (req.body.regularAvailable !== undefined) {
        menu.thalis.regular.isAvailable = Boolean(req.body.regularAvailable);
    }

    if (req.body.desiPrice !== undefined) {
        menu.thalis.desiSpecial.price = Number(req.body.desiPrice);
    }
    if (req.body.desiAvailable !== undefined) {
        menu.thalis.desiSpecial.isAvailable = Boolean(req.body.desiAvailable);
    }

    if (req.body.paneerPrice !== undefined) {
        menu.thalis.paneerSpecial.price = Number(req.body.paneerPrice);
    }
    if (req.body.paneerAvailable !== undefined) {
        menu.thalis.paneerSpecial.isAvailable = Boolean(req.body.paneerAvailable);
    }

    // Save Thali Images (AI generated, uploaded, or default)
    if (req.body.regularImage !== undefined) {
        menu.thalis.regular.image = req.body.regularImage;
    }
    if (req.body.desiImage !== undefined) {
        menu.thalis.desiSpecial.image = req.body.desiImage;
    }
    if (req.body.paneerImage !== undefined) {
        menu.thalis.paneerSpecial.image = req.body.paneerImage;
    }
    if (req.body.sundayImage !== undefined) {
        menu.sundayMenu.image = req.body.sundayImage;
    }

    if (req.body.rotiType !== undefined) menu.weekdayMenu.rotiType = String(req.body.rotiType).trim() || 'Ghee Roti';
    if (req.body.defaultRotiQty !== undefined) menu.weekdayMenu.defaultRotiQty = Math.max(1, Number(req.body.defaultRotiQty) || 4);

    if (req.body.regularDescription !== undefined) menu.thalis.regular.description = String(req.body.regularDescription).trim();
    if (req.body.desiDescription !== undefined) menu.thalis.desiSpecial.description = String(req.body.desiDescription).trim();
    if (req.body.paneerDescription !== undefined) menu.thalis.paneerSpecial.description = String(req.body.paneerDescription).trim();

    // Save Thali Accompaniments / Items
    const parseThaliItems = (val) => {
        if (!val) return null;
        if (Array.isArray(val)) return val.map(s => String(s).trim()).filter(Boolean);
        if (typeof val === 'string') return val.split(',').map(s => s.trim()).filter(Boolean);
        return null;
    };

    // Helper for automatic menu composition and deduplication
    const composeThaliList = (sabji, defaultRoti, commonList = [], uniqueList = []) => {
        const result = [];
        const seen = new Set();
        const normalize = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

        const add = (item) => {
            if (!item || typeof item !== 'string') return;
            const t = item.trim();
            if (!t) return;
            const k = normalize(t);
            if (!seen.has(k)) {
                seen.add(k);
                result.push(t);
            }
        };

        if (sabji) add(sabji);
        const hasRotiInUnique = uniqueList.some(i => i && typeof i === 'string' && i.toLowerCase().includes('roti'));
        if (!hasRotiInUnique && defaultRoti) {
            add(defaultRoti);
        }
        commonList.forEach(add);
        uniqueList.forEach(add);
        return result;
    };

    // Save Thali Unique Items
    if (req.body.regularUniqueItems !== undefined) {
        menu.thalis.regular.uniqueItems = parseThaliItems(req.body.regularUniqueItems) || [];
    }
    if (req.body.desiUniqueItems !== undefined) {
        menu.thalis.desiSpecial.uniqueItems = parseThaliItems(req.body.desiUniqueItems) || [];
    }
    if (req.body.paneerUniqueItems !== undefined) {
        menu.thalis.paneerSpecial.uniqueItems = parseThaliItems(req.body.paneerUniqueItems) || [];
    }

    const defaultRotiStr = `${menu.weekdayMenu.defaultRotiQty || 4} ${menu.weekdayMenu.rotiType || 'Ghee Roti'}`;
    const sharedCommon = menu.weekdayMenu.lunchItems || [];

    if (req.body.regularItems !== undefined) {
        const parsed = parseThaliItems(req.body.regularItems);
        if (parsed) menu.thalis.regular.items = parsed;
    } else if (req.body.regularUniqueItems !== undefined || lunchSabji !== undefined || lunchItems !== undefined) {
        menu.thalis.regular.items = composeThaliList(
            menu.weekdayMenu.lunchSabji || '1 Seasonal Sabji',
            defaultRotiStr,
            sharedCommon,
            menu.thalis.regular.uniqueItems || []
        );
    }

    if (req.body.desiItems !== undefined) {
        const parsed = parseThaliItems(req.body.desiItems);
        if (parsed) menu.thalis.desiSpecial.items = parsed;
    } else if (req.body.desiUniqueItems !== undefined || lunchSabji !== undefined || lunchItems !== undefined) {
        menu.thalis.desiSpecial.items = composeThaliList(
            menu.weekdayMenu.lunchSabji || '1 Seasonal Sabji',
            `${(menu.weekdayMenu.defaultRotiQty || 4) + 1} ${menu.weekdayMenu.rotiType || 'Ghee Roti'}`,
            sharedCommon,
            menu.thalis.desiSpecial.uniqueItems || ['Boondi Raita', 'Lahsun Chutney']
        );
    }

    if (req.body.paneerItems !== undefined) {
        const parsed = parseThaliItems(req.body.paneerItems);
        if (parsed) menu.thalis.paneerSpecial.items = parsed;
    } else if (req.body.paneerUniqueItems !== undefined || req.body.paneerSabji !== undefined || lunchItems !== undefined) {
        menu.thalis.paneerSpecial.items = composeThaliList(
            menu.weekdayMenu.paneerSabji || 'Paneer Butter Masala',
            defaultRotiStr,
            sharedCommon,
            menu.thalis.paneerSpecial.uniqueItems || ['Boondi Raita', '1 Gulab Jamun']
        );
    }

    const wasServiceOff = menu.isServiceOff;

    if (isServiceOff !== undefined) {
        menu.isServiceOff = isServiceOff;
    }

    menu.markModified('weekdayMenu');
    menu.markModified('thalis');
    menu.markModified('sundayMenu');
    menu.markModified('stats');
    await menu.save();

    // Auto-extend subscriptions if service just turned off
    if (isServiceOff === true && !wasServiceOff) {
        try {
            const Subscription = require('../models/subscriptionSchema');
            // Find active subscriptions that overlap with this target date
            const targetDateObj = new Date(targetDate);
            // set targetDateObj to start of day and end of day to check overlap
            const activeSubs = await Subscription.find({
                status: 'active',
                startDate: { $lte: targetDateObj },
                endDate: { $gte: targetDateObj }
            });

            for (const sub of activeSubs) {
                // Check if a system pause for this date already exists
                const pauseExists = sub.pauseRequests.find(pr =>
                    new Date(pr.date).toDateString() === targetDateObj.toDateString() &&
                    pr.reason === 'Service Off by Admin'
                );

                if (!pauseExists) {
                    sub.pauseRequests.push({
                        date: targetDateObj,
                        status: 'approved',
                        reason: 'Service Off by Admin'
                    });

                    const newEndDate = new Date(sub.endDate);
                    newEndDate.setDate(newEndDate.getDate() + 1);
                    sub.endDate = newEndDate;
                    await sub.save();
                }
            }
        } catch (err) {
            console.error("Error auto-extending subscriptions for Service Off:", err);
        }
    }

    res.status(200).json({
        success: true,
        message: 'Menu updated successfully',
        data: menu
    });
});

// 3. Place Order (Strict Rules)
exports.placeOrder = catchAsync(async (req, res, next) => {
    const todayStr = getTodayDateString();
    let menu = await DailyMenu.findOne({ date: todayStr });

    // Auto-create if not exists (Auto Reset Logic - same as getTodayMenu)
    if (!menu) {
        const dayName = getDayName();
        let lunchSabji = 'Sabji';
        let dinnerSabji = 'Sabji';
        let lunchItems = ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney', 'Chach'];
        let dinnerItems = ['4 Roti', 'Rice', 'Salad', 'Dal or Lahsun Chutney'];

        try {
            menu = await DailyMenu.create({
                date: todayStr,
                dayOfWeek: dayName,
                weekdayMenu: {
                    lunchSabji: lunchSabji,
                    dinnerSabji: dinnerSabji,
                    lunchItems: lunchItems,
                    dinnerItems: dinnerItems
                }
            });
        } catch (createErr) {
            menu = await DailyMenu.findOne({ date: todayStr });
        }
    }

    if (!menu) return next(new AppError('Menu not open for today', 400));

    if (menu.isServiceOff) {
        return next(new AppError('Hum abhi next batch prepare kar rahe hain. Best quality maintain karne ke liye thoda break lete hain 🙏', 400));
    }

    const { customerName, mobileNumber, area, customAddress, quantity, slot, locationLink, promoCode, idempotencyKey } = req.body;

    // Idempotency Check (Phase 3)
    if (idempotencyKey) {
        const existingOrder = await Order.findOne({ 'metadata.idempotencyKey': idempotencyKey });
        if (existingOrder) {
            console.log(`[Idempotency] Recovered existing order for key: ${idempotencyKey}`);
            return res.status(200).json({ // Return 200 instead of 201 for idempotency
                success: true,
                data: {
                    orderId: existingOrder._id,
                    mealType: existingOrder.metadata?.mealType || slot,
                    plates: existingOrder.items?.[0]?.quantity || quantity,
                    deliveryTime: slot === 'Lunch' ? '11:30 AM–2:00 PM' : '7:30–10:00 PM',
                    paymentMode: 'COD (Cash on Delivery)',
                    deliveryCharge: existingOrder.deliveryCharge || 0,
                    totalAmount: existingOrder.finalPrice
                }
            });
        }
    }

    // Basic Validation
    if (!customerName || !mobileNumber || !area || !quantity || !slot) {
        return next(new AppError('All fields are required', 400));
    }

    if (promoCode && req.body.useTokens) {
        return next(new AppError('You cannot use both a coupon and tokens at the same time.', 400));
    }

    if (!customAddress) {
        return next(new AppError('Detailed address is required', 400));
    }

    // Slot Validation & Time Check
    const now = getIndianTime();
    const currentHour = now.getHours();

    if (slot === 'Lunch') {
        if (currentHour >= 16) {
            return next(new AppError('Lunch orders are closed after 4:00 PM', 400));
        }
    } else if (slot === 'Dinner') {
        if (menu.dayOfWeek === 'Sunday' && menu.sundayMenu?.isDinnerSlotOpen === false) {
            return next(new AppError('Dinner slot is closed for today', 400));
        }
        if (currentHour >= 23) {
            return next(new AppError('Dinner orders are closed after 11:00 PM', 400));
        }
    } else {
        return next(new AppError('Invalid slot', 400));
    }

    // Determine Thali Type & Server-side Validated Price (Do not trust client itemsTotal)
    const refs = await ensureReferences();
    const thaliTypeRaw = (req.body.thaliType || 'regular').toLowerCase();
    let thaliType = 'regular';
    let thaliName = 'Regular Thali';
    let unitPrice = 99;
    let selectedMenuItem = refs.regularItem || refs.dailyItem;

    if (menu.dayOfWeek === 'Sunday') {
        if (slot === 'Lunch' || thaliTypeRaw.includes('lunch')) {
            thaliType = 'sundayLunch';
            thaliName = menu.sundayMenu?.lunchItemName || 'Sunday Special Paratha Menu';
            unitPrice = menu.sundayMenu?.lunchPrice || 99;
            selectedMenuItem = refs.dailyItem;
            if (menu.sundayMenu?.isLunchSlotOpen === false) {
                return next(new AppError('Sunday Lunch slot is currently closed', 400));
            }
        } else {
            thaliType = 'sundayDinner';
            thaliName = menu.sundayMenu?.specialItemName || 'Sunday Special Feast';
            unitPrice = menu.sundayMenu?.price || 149;
            selectedMenuItem = refs.dailyItem;
            if (menu.sundayMenu?.isDinnerSlotOpen === false) {
                return next(new AppError('Sunday Dinner slot is currently closed', 400));
            }
        }
    } else if (thaliTypeRaw.includes('desi') || thaliTypeRaw === 'desispecial') {
        thaliType = 'desiSpecial';
        thaliName = 'Desi Special Thali';
        unitPrice = menu.thalis?.desiSpecial?.price || 119;
        selectedMenuItem = refs.desiItem || refs.dailyItem;
        if (!menu.thalis?.desiSpecial?.isAvailable) {
            return next(new AppError('Desi Special Thali is currently not available', 400));
        }
    } else if (thaliTypeRaw.includes('paneer') || thaliTypeRaw === 'paneerspecial') {
        thaliType = 'paneerSpecial';
        thaliName = 'Paneer Special Thali';
        unitPrice = menu.thalis?.paneerSpecial?.price || 199;
        selectedMenuItem = refs.paneerItem || refs.dailyItem;
        if (!menu.thalis?.paneerSpecial?.isAvailable) {
            return next(new AppError('Paneer Special Thali is currently not available', 400));
        }
    } else {
        thaliType = 'regular';
        thaliName = 'Regular Thali';
        unitPrice = menu.thalis?.regular?.price || menu.weekdayMenu?.fixedPrice || 99;
        selectedMenuItem = refs.regularItem || refs.dailyItem;
        if (menu.thalis?.regular && menu.thalis.regular.isAvailable === false) {
            return next(new AppError('Regular Thali is currently not available', 400));
        }
    }

    // Extra Roti server calculation (Disabled on Sunday)
    const extraRotiCount = Math.max(0, Number(req.body.extraRotiCount || 0));
    const extraRotiUnitPrice = menu.weekdayMenu?.extraRotiPrice || 10;
    const isSunday = menu.dayOfWeek === 'Sunday';
    const extraRotiTotal = (!isSunday && extraRotiCount > 0) ? (extraRotiCount * extraRotiUnitPrice) : 0;

    // Server-validated itemsPrice:
    const itemsPrice = (unitPrice * Number(quantity)) + extraRotiTotal;

    // Delivery charge logic:
    // Lunch after 1:00 PM (13:00) -> 30 rupees
    // Dinner after 9:00 PM (21:00) -> 30 rupees
    const currentMinute = now.getMinutes();
    const totalMinutes = currentHour * 60 + currentMinute;
    let deliveryCharge = 0;
    if (slot === 'Lunch') {
        if (totalMinutes >= 13 * 60) {
            deliveryCharge = 30;
        }
    } else if (slot === 'Dinner') {
        if (totalMinutes >= 21 * 60) {
            deliveryCharge = 30;
        }
    }

    let subtotal = itemsPrice;
    let discountAmount = 0;
    let appliedPromo = null;

    if (promoCode) {
        if (promoCode.trim().toUpperCase() === 'THALI30' && Number(quantity) < 3) {
            return next(new AppError('THALI30 coupon requires at least 3 thalis in order', 400));
        }

        if (promoCode.trim().toUpperCase() === 'FIRST20') {
            const userId = req.user ? req.user._id : null;
            const userPhone = (mobileNumber || (req.user ? req.user.phone : '')).toString().trim();
            const conditions = [];
            if (userId) conditions.push({ userId });
            if (userPhone) {
                conditions.push({ customerPhone: userPhone });
                conditions.push({ 'deliveryAddress.phone': userPhone });
            }

            if (conditions.length > 0) {
                const priorOrders = await Order.countDocuments({
                    $or: conditions,
                    status: { $in: ['Pending', 'Confirmed', 'Delivered', 'OutForDelivery', 'Preparing', 'ReadyForPickup'] }
                });
                if (priorOrders > 0) {
                    return next(new AppError('FIRST20 coupon is valid only on your first order', 400));
                }
            }
        }

        const Promotion = require('../models/promotion');
        const userId = req.user ? req.user._id : null;
        const userPhone = (mobileNumber || (req.user ? req.user.phone : '')).toString().trim();
        const promoResult = await Promotion.findValidByCode(promoCode, userId, subtotal, refs.store._id, userPhone);

        if (promoResult.promotion && !promoResult.reason) {
            appliedPromo = promoResult.promotion;
            discountAmount = appliedPromo.calculateDiscount(subtotal);
        } else {
            return next(new AppError(promoResult.reason || 'Invalid coupon code', 400));
        }
    }

    let finalPrice = subtotal + deliveryCharge - discountAmount;
    if (finalPrice < 0) finalPrice = 0;

    // ✅ TOKEN SYSTEM LOGIC
    let tokensUsed = 0;
    const { useTokens } = req.body;
    let userDoc = null;

    if (req.user) {
        userDoc = await User.findById(req.user._id);
        if (userDoc) {
            // ✅ If tokens field is not yet initialized, set to 0
            if (userDoc.tokens === null || userDoc.tokens === undefined) {
                userDoc.tokens = 0;
                await userDoc.save({ validateBeforeSave: false });
            }

            let availableTokens = userDoc.tokens; // Always use the real DB value

            if (useTokens && availableTokens > 0) {
                // Calculate max tokens we can use (10 tokens = ₹1)
                // Cannot exceed finalPrice * 10
                const maxTokensForOrder = Math.floor(finalPrice * 10);
                tokensUsed = Math.min(availableTokens, maxTokensForOrder);

                const tokenDiscount = tokensUsed / 10;
                finalPrice -= tokenDiscount;
                discountAmount += tokenDiscount; // Add to total discount

                userDoc.tokens = availableTokens - tokensUsed;
            }
            // No else needed — if not using tokens, we leave userDoc.tokens as-is

            // ✅ AUTO-SAVE ADDRESS LOGIC
            if (customAddress) {
                const safeArea = area || '';
                const fullStreetAddress = `${customAddress}${safeArea ? ', ' + safeArea : ''}`;
                if (!userDoc.addresses) {
                    userDoc.addresses = [];
                }

                const addressExists = userDoc.addresses.some(
                    addr => addr.street && addr.street.toLowerCase() === fullStreetAddress.toLowerCase()
                );

                if (!addressExists) {
                    userDoc.addresses.push({
                        street: fullStreetAddress,
                        city: 'Jaipur',
                        pincode: '303002',
                        label: 'Home'
                    });
                }
            }

            await userDoc.save({ validateBeforeSave: false });
        }
    }

    // ✅ AUTO-ASSIGN DELIVERY BOY
    let assignedTo = null;
    try {
        const DeliveryBoy = require('../models/deliveryBoy');
        const activeBoy = await DeliveryBoy.findOne({ isActive: true });
        if (activeBoy) {
            assignedTo = activeBoy._id;
        }
    } catch (err) {
        console.error("Error auto-assigning delivery boy:", err);
    }

    // Special Instructions / Kitchen Note
    const specialInstructions = (req.body.specialInstructions || req.body.cookingInstructions || req.body.notes || '').toString().trim();

    // Create Order
    const order = await Order.create({
        userId: req.user ? req.user._id : new mongoose.Types.ObjectId(), // Valid ID placeholder
        customerName: customerName,
        customerPhone: mobileNumber,
        storeId: refs.store._id,
        deliveryAddress: {
            street: `${customAddress}, ${area}`,
            city: 'Jaipur',
            pincode: '303002',
            label: 'Home',
            locationLink: locationLink || ''
        },
        items: [
            {
                menuItemId: selectedMenuItem._id,
                itemName: selectedMenuItem.name,
                quantity: quantity,
                itemPrice: unitPrice,
            },
            ...(extraRotiCount > 0 && !isSunday ? [{
                menuItemId: selectedMenuItem._id,
                itemName: `Extra Roti (${extraRotiCount})`,
                quantity: extraRotiCount,
                itemPrice: extraRotiUnitPrice
            }] : [])
        ],
        totalAmount: subtotal + deliveryCharge,
        deliveryCharge: deliveryCharge,
        finalPrice: Math.round(finalPrice), // Schema requires this
        discount: discountAmount,
        tokensUsed: tokensUsed,
        promoCode: appliedPromo ? appliedPromo.code : undefined,
        paymentMethod: req.body.paymentMethod || 'cash_on_delivery',
        status: req.body.paymentMethod === 'online' ? 'Confirmed' : 'Pending',
        assignedTo, // ✅ Auto-assign delivery boy
        notes: specialInstructions,
        metadata: {
            specialInstructions: specialInstructions,
            thaliType: thaliType,
            thaliName: thaliName,
            thaliUnitPrice: unitPrice,
            extraRotiCount: extraRotiCount,
            dailyMenuDate: todayStr,
            isHomemade: true,
            customerName: customerName,
            customerPhone: mobileNumber,
            customerEmail: req.user?.email || req.body.customerEmail || req.body.email || '',
            mealType: slot,
            orderedItems: req.body.items ? (Array.isArray(req.body.items) ? req.body.items.join(', ') : req.body.items) : '', // Store detailed items string
            customAddress: customAddress,
            area: area,
            deliveryCharge: deliveryCharge,
            idempotencyKey: idempotencyKey || null,
            paymentStatus: req.body.paymentMethod === 'online' ? 'Paid' : 'Pending',
            paymentGateway: req.body.paymentMethod === 'online' ? 'razorpay' : null,
            razorpayPaymentId: req.body.razorpayPaymentId || null,
            razorpayOrderId: req.body.razorpayOrderId || null,
            paymentMethod: req.body.paymentMethod || 'cash_on_delivery'
        }
    });

    // If online payment was completed through Razorpay UPI / Card, create payment record
    if (req.body.paymentMethod === 'online' && req.body.razorpayPaymentId) {
        try {
            const paymentDoc = await Payment.create({
                orderId: order._id,
                userId: order.userId,
                storeId: order.storeId,
                amount: Math.round(finalPrice),
                commissionRate: 10,
                commissionAmount: Math.round((finalPrice * 10) / 100),
                storePayoutAmount: Math.round(finalPrice - ((finalPrice * 10) / 100)),
                paymentMethod: 'online',
                paymentGateway: 'razorpay',
                transactionId: req.body.razorpayPaymentId,
                gatewayOrderId: req.body.razorpayOrderId || '',
                gatewayResponse: {
                    razorpay_payment_id: req.body.razorpayPaymentId,
                    razorpay_order_id: req.body.razorpayOrderId
                },
                status: 'completed',
                payoutStatus: 'eligible'
            });
            order.paymentId = paymentDoc._id;
            await order.save();
        } catch (payErr) {
            console.error("Failed to create Payment document for online order:", payErr);
        }
    }

    // Update Stats
    if (!menu.stats) {
        menu.stats = { lunchOrders: 0, dinnerOrders: 0, revenue: 0 };
    }
    if (slot === 'Lunch') menu.stats.lunchOrders = (menu.stats.lunchOrders || 0) + quantity;
    if (slot === 'Dinner') menu.stats.dinnerOrders = (menu.stats.dinnerOrders || 0) + quantity;
    menu.stats.revenue = (menu.stats.revenue || 0) + finalPrice;
    menu.markModified('stats');
    await menu.save();

    if (appliedPromo) {
        const userId = req.user ? req.user._id : null;
        await appliedPromo.apply(userId, order._id, subtotal, discountAmount);
    }

    // Send Notification Email to Admin
    try {
        const adminEmail = process.env.ADMIN_EMAIL || process.env.EMAIL_USER || 'tommaludelivery@gmail.com';
        await emailService.sendHomemadeFoodOrderNotification(adminEmail, {
            orderNumber: order._id.toString().slice(-6).toUpperCase(), // Simulating nice ID
            customerName,
            mobileNumber,
            foodName: selectedMenuItem.name,
            quantity,
            finalAmount: finalPrice,
            deliveryAddress: {
                street: customAddress,
                landmark: area, // Using area as landmark context
                city: 'Jaipur',
                pincode: '303002'
            },
            specialInstructions: specialInstructions
                ? `${specialInstructions} | ${slot === 'Lunch' ? 'Lunch Slot' : 'Dinner Slot'}${deliveryCharge > 0 ? ` (Delivery Fee: ₹${deliveryCharge})` : ' (Free Delivery)'}`
                : `${slot === 'Lunch' ? 'Lunch Slot' : 'Dinner Slot'}${deliveryCharge > 0 ? ` (Delivery Charge: ₹${deliveryCharge})` : ' (Free Delivery)'}`
        });
        console.log('✅ Homemade food order email sent to admin:', adminEmail);
    } catch (emailErr) {
        console.error("Failed to send email notification to admin:", emailErr.message);
    }

    // Send Confirmation Email to Customer
    try {
        const customerEmail = req.user?.email || req.body.customerEmail || req.body.email;
        if (customerEmail) {
            emailService.sendHomemadeFoodOrderStatusUpdate(customerEmail, {
                orderNumber: order._id.toString().slice(-6).toUpperCase(),
                customerName,
                foodName: selectedMenuItem.name,
                status: 'pending',
                finalAmount: finalPrice
            }).then(() => console.log('✅ Homemade food order confirmation email sent to customer:', customerEmail))
                .catch(err => console.error("Failed to send customer order confirmation email:", err.message));
        }
    } catch (custEmailErr) {
        console.error("Error in customer order confirmation email block:", custEmailErr.message);
    }

    // Trigger Customer, Admin & Store Owner RTDB & FCM Notifications asynchronously
    // DO NOT await these so we don't block order creation
    setTimeout(async () => {
        try {
            const firebase = require('../utils/firebase');
            const notificationService = require('../services/notificationService');

            const isOnline = req.body.paymentMethod === 'online';
            const orderNumber = order._id.toString().slice(-6).toUpperCase();
            const orderPayload = {
                orderId: order._id.toString(),
                orderNumber: orderNumber,
                customerName: customerName,
                area: area,
                amount: finalPrice,
                finalPrice: finalPrice,
                mealType: slot,
                status: isOnline ? 'Confirmed' : 'Pending',
                isHomemade: true,
                paymentMethod: req.body.paymentMethod || 'cash_on_delivery',
                isPaid: isOnline,
                timestamp: new Date().toISOString()
            };

            // 1. NOTIFY CUSTOMER (both in-app bell notification and FCM Web Push)
            let customerUserId = order.userId?._id?.toString() || order.userId?.toString() || (req.user ? req.user._id?.toString() : null);
            if (!customerUserId && (mobileNumber || customerEmail)) {
                try {
                    const User = require('../models/user');
                    const existingUser = await User.findOne({
                        $or: [
                            ...(mobileNumber ? [{ phone: mobileNumber }] : []),
                            ...(customerEmail ? [{ email: customerEmail }] : [])
                        ]
                    }).select('_id');
                    if (existingUser) customerUserId = existingUser._id.toString();
                } catch (findErr) {
                    // safe fallback
                }
            }

            if (customerUserId) {
                // In-App Notification in DB
                notificationService.createNotification({
                    userId: customerUserId,
                    title: '🎉 Order Placed Successfully!',
                    message: `Your order #${orderNumber} for ₹${Math.round(finalPrice)} has been placed successfully!`,
                    type: 'order_created',
                    relatedId: order._id,
                    relatedModel: 'Order',
                    metadata: {
                        orderId: order._id,
                        finalPrice: Math.round(finalPrice),
                        mealType: slot,
                        area: area
                    }
                }).catch(err => console.warn('Customer DB notification error:', err.message));

                // Realtime DB event to customer
                firebase.emitToUser(customerUserId, 'order_created', {
                    ...orderPayload,
                    title: '🎉 Order Placed Successfully!',
                    message: `Your order #${orderNumber} for ₹${Math.round(finalPrice)} has been placed successfully!`
                });

                // FCM Web Push to customer device
                firebase.sendUserPushNotification(
                    customerUserId,
                    '🎉 Order Placed Successfully!',
                    `Your order #${orderNumber} (${selectedMenuItem.name}) for ₹${Math.round(finalPrice)} is confirmed!`,
                    {
                        orderId: order._id.toString(),
                        type: 'order_created',
                        url: '/customer/orders'
                    }
                ).catch(err => console.warn('Customer FCM push error:', err.message));
            }

            // 2. NOTIFY ADMIN & STORE OWNER
            const payText = isOnline ? 'Paid (UPI Online)' : 'COD';
            const adminTitle = `🔔 New Tommalu Order (${payText})`;
            const adminBody = `Order #${orderNumber} • ₹${Math.round(finalPrice)} [${payText}] • ${customerName} (${area})`;

            // Create in-app Notification in DB so it shows in Admin Bell Icon list
            try {
                const adminUsers = await User.find({
                    role: { $in: ['admin', 'superAdmin', 'storeOwner'] }
                }).select('_id');

                if (adminUsers.length > 0) {
                    const adminNotifPromises = adminUsers.map(adminUser =>
                        notificationService.createNotification({
                            userId: adminUser._id,
                            title: adminTitle,
                            message: adminBody,
                            type: 'order_created',
                            relatedId: order._id,
                            relatedModel: 'Order',
                            metadata: {
                                orderId: order._id,
                                finalPrice: Math.round(finalPrice),
                                mealType: slot,
                                area: area,
                                customerName: customerName,
                                url: '/admin/orders'
                            },
                            skipPush: true, // Unified admin push is sent once below
                            skipRealtime: true // Unified RTDB alert is emitted once below to role:admin
                        }).catch(err => console.warn('Admin DB notification warning:', err.message))
                    );
                    await Promise.allSettled(adminNotifPromises);
                }
            } catch (adminDbErr) {
                console.warn('Admin DB notification creation warning:', adminDbErr.message);
            }

            // Realtime DB & FCM Push to Admin (Single event to prevent duplicate alerts)
            firebase.emitToAdmin('new_order', orderPayload);

            await firebase.sendAdminPushNotification(adminTitle, adminBody, {
                orderId: order._id.toString(),
                type: 'new_order',
                url: `/admin/orders`
            });
        } catch (err) {
            console.error("Failed to trigger RTDB/FCM notifications:", err);
        }
    }, 0);

    const isOnline = req.body.paymentMethod === 'online';
    res.status(201).json({
        success: true,
        data: {
            orderId: order._id,
            thaliType: thaliType,
            thaliName: thaliName,
            mealType: slot,
            plates: quantity,
            deliveryTime: slot === 'Lunch' ? '11:30 AM–2:00 PM' : '7:30–10:00 PM',
            paymentMode: isOnline ? 'Online (UPI / Razorpay)' : 'COD (Cash on Delivery)',
            paymentStatus: isOnline ? 'Paid' : 'Pending',
            deliveryCharge: deliveryCharge,
            totalAmount: finalPrice
        }
    });
});

// 4. Admin Dashboard Stats
exports.getDashboardStats = catchAsync(async (req, res, next) => {
    const todayStr = getTodayDateString();
    const DailyDelivery = require('../models/dailyDeliverySchema');

    // Fetch actual orders for detailed list:
    // We want orders that were placed today OR are still in an active/pending state from previous days.
    const orders = await Order.find({
        'metadata.isHomemade': true,
        $or: [
            { 'metadata.dailyMenuDate': todayStr },
            { status: { $in: ['Pending', 'Confirmed', 'OutForDelivery', 'preparing', 'ready', 'pending', 'confirmed', 'out_for_delivery'] } }
        ]
    }).sort({ createdAt: -1 });

    const customerList = orders.map(o => ({
        id: o._id,
        name: o.metadata?.customerName || o.userId?.name || "Unknown",
        phone: o.metadata?.customerPhone || o.userId?.phone || "Unknown",
        area: o.deliveryAddress?.street || "Unknown",
        plates: o.items.reduce((acc, i) => acc + i.quantity, 0),
        mealType: o.metadata?.mealType || "Unknown",
        amount: o.finalPrice || 0,
        status: o.status,
        isSubscription: o.metadata?.isSubscription || false,
        createdAt: o.createdAt
    }));

    // Calculate real stats for TODAY's orders only
    const todaysOrders = orders.filter(o => o.metadata?.dailyMenuDate === todayStr);

    let lunchCount = 0;
    let dinnerCount = 0;
    let totalRevenue = 0;

    todaysOrders.forEach(o => {
        // Exclude cancelled/rejected from revenue
        if (o.status !== 'Cancelled' && o.status !== 'Rejected' && o.status !== 'cancelled' && o.status !== 'rejected') {
            totalRevenue += (o.finalPrice || 0);
            const plates = o.items.reduce((acc, i) => acc + i.quantity, 0);
            if (o.metadata?.mealType?.toLowerCase() === 'lunch') {
                lunchCount += plates;
            } else if (o.metadata?.mealType?.toLowerCase() === 'dinner') {
                dinnerCount += plates;
            }
        }
    });

    // Fetch today's tiffin deliveries (without double counting revenue)
    let tiffinsToday = [];
    try {
        tiffinsToday = await DailyDelivery.find({ dateString: todayStr }).lean();
    } catch (e) {
        console.error("Error querying daily deliveries in dashboard stats:", e);
    }

    const tiffinDeliveriesCount = tiffinsToday.length;
    const dailyOrdersCount = todaysOrders.length;
    const totalDeliveries = dailyOrdersCount + tiffinDeliveriesCount;

    const unassignedDeliveries =
        todaysOrders.filter(o => !o.assignedTo).length +
        tiffinsToday.filter(t => !t.assignedTo).length;

    const completedDeliveries =
        todaysOrders.filter(o => (o.status || '').toLowerCase() === 'delivered').length +
        tiffinsToday.filter(t => (t.status || '').toLowerCase() === 'delivered').length;

    const assignedRidersSet = new Set();
    todaysOrders.forEach(o => { if (o.assignedTo) assignedRidersSet.add(o.assignedTo.toString()); });
    tiffinsToday.forEach(t => { if (t.assignedTo) assignedRidersSet.add(t.assignedTo.toString()); });
    const assignedRidersCount = assignedRidersSet.size;

    res.status(200).json({
        success: true,
        data: {
            stats: {
                lunchCount: lunchCount,
                dinnerCount: dinnerCount,
                totalRevenue: totalRevenue
            },
            unifiedDelivery: {
                dailyOrdersCount,
                tiffinDeliveriesCount,
                totalDeliveries,
                unassignedDeliveries,
                assignedRiders: assignedRidersCount,
                completedDeliveries
            },
            customers: customerList
        }
    });
});

// 5. Confirm Order
exports.confirmOrder = catchAsync(async (req, res, next) => {
    const order = await Order.findById(req.params.id);
    if (!order) return next(new AppError('Order not found', 404));

    if (order.status !== 'Pending') {
        return next(new AppError('Order is not pending', 400));
    }

    order.status = 'Confirmed';
    await order.save();

    // Send Confirmation Email & Push Notification to Customer
    try {
        let customerEmail = order.metadata?.customerEmail;
        let customerName = order.metadata?.customerName || 'Customer';

        if (!customerEmail && order.userId) {
            const customerDoc = await User.findById(order.userId).select('email name');
            if (customerDoc) {
                customerEmail = customerDoc.email;
                if (customerDoc.name) customerName = customerDoc.name;
            }
        }

        if (customerEmail) {
            emailService.sendHomemadeFoodOrderStatusUpdate(customerEmail, {
                orderNumber: order.orderNumber || order._id.toString().slice(-6).toUpperCase(),
                customerName,
                foodName: order.items?.[0]?.itemName || 'Tiffin',
                status: 'confirmed',
                finalAmount: order.finalPrice
            }).then(() => console.log('✅ Confirmation email sent to customer:', customerEmail))
                .catch(err => console.error('Failed to send confirmation email:', err.message));
        }

        // Notify customer on phone (FCM) and web (Firebase RTDB)
        notificationService.notifyCustomerOrderUpdate(order, 'Confirmed').catch(err => {
            console.error('Error sending confirmation push notification to customer:', err.message);
        });
    } catch (emailErr) {
        console.error('Failed in customer notification block on order confirmation:', emailErr.message);
    }

    res.status(200).json({
        success: true,
        message: 'Order confirmed successfully'
    });
});

// ==========================================
// Generic CRUD for Food Items & Orders (Merged)
// ==========================================

const { HomemadeFood, HomemadeFoodOrder } = require('../models/homemadeFood');
const APIFeatures = require('../utils/apiFeatures');

exports.getAllHomemadeFoods = catchAsync(async (req, res, next) => {
    const features = new APIFeatures(HomemadeFood.find(), req.query)
        .filter()
        .sort()
        .limitFields()
        .paginate();

    const foods = await features.query;
    const total = await HomemadeFood.countDocuments(features.queryString || {});

    res.status(200).json({
        success: true,
        total,
        data: foods
    });
});

exports.createHomemadeFood = catchAsync(async (req, res, next) => {
    const newFood = await HomemadeFood.create(req.body);
    res.status(201).json({
        success: true,
        data: newFood
    });
});

exports.updateHomemadeFood = catchAsync(async (req, res, next) => {
    const food = await HomemadeFood.findByIdAndUpdate(req.params.id, req.body, {
        new: true,
        runValidators: true
    });

    if (!food) {
        return next(new AppError('No food item found with that ID', 404));
    }

    res.status(200).json({
        success: true,
        data: food
    });
});

exports.deleteHomemadeFood = catchAsync(async (req, res, next) => {
    const food = await HomemadeFood.findByIdAndDelete(req.params.id);

    if (!food) {
        return next(new AppError('No food item found with that ID', 404));
    }

    res.status(204).json({
        success: true,
        data: null
    });
});

// 5. Orders Management (Merged & Enhanced)
exports.getAllOrders = catchAsync(async (req, res, next) => {
    const { status, page = 1, limit = 20, startDate, endDate, search } = req.query;
    // Order model is already imported at top

    // 1. Build Filters
    console.log(`🔍 [Admin] Fetching Orders. Query Params:`, req.query);
    const homemadeFilter = {};
    const orderFilter = { 'metadata.isHomemade': true };

    // Status Filter
    if (status && status !== 'all') {
        const clean = status.toString().trim().toLowerCase().replace(/[\s_-]+/g, '');
        const statusMap = {
            'pending': ['Pending', 'pending', 'payment_pending', 'payment_received'],
            'new': ['Pending', 'pending', 'payment_pending', 'payment_received'],
            'confirmed': ['Confirmed', 'confirmed'],
            'accepted': ['Confirmed', 'confirmed'],
            'preparing': ['preparing', 'Preparing'],
            'ready': ['ready', 'Ready'],
            'outfordelivery': ['OutForDelivery', 'out_for_delivery'],
            'delivered': ['Delivered', 'delivered'],
            'cancelled': ['Cancelled', 'cancelled'],
            'rejected': ['Rejected', 'rejected']
        };
        const targetStatuses = statusMap[clean] || [status];
        orderFilter.status = { $in: targetStatuses };
        homemadeFilter.status = { $in: targetStatuses };
    }

    // Type Filter (Subscription vs Daily Meal)
    const { type, area, mealType } = req.query;
    if (type === 'subscription') {
        orderFilter['metadata.isSubscription'] = true;
    } else if (type === 'meal') {
        orderFilter['metadata.isSubscription'] = { $ne: true };
    }

    // Area Filter
    if (area && area !== 'all') {
        // orderSchema has direct 'area' or in deliveryAddress
        // Legacy has it in deliveryAddress.landmark
        const areaRegex = { $regex: area, $options: 'i' };
        homemadeFilter['deliveryAddress.street'] = areaRegex; // Legacy stored it there roughly
        orderFilter.$or = [
            { area: area },
            { 'deliveryAddress.street': areaRegex }
        ];
    }

    // Meal Type Filter (Lunch/Dinner)
    if (mealType && mealType !== 'all') {
        // Legacy has preferredDeliverySlot
        if (mealType.toLowerCase() === 'lunch') {
            homemadeFilter.preferredDeliverySlot = { $in: ['afternoon', 'any'] };
        } else if (mealType.toLowerCase() === 'dinner') {
            homemadeFilter.preferredDeliverySlot = { $in: ['evening'] };
        }

        // New order uses timeSlot or metadata.mealType
        const mealRegex = new RegExp(`^${mealType}$`, 'i');
        // Because of $or already used in Area filter, we should use $and to combine them if needed
        if (!orderFilter.$and) orderFilter.$and = [];
        orderFilter.$and.push({
            $or: [
                { timeSlot: mealRegex },
                { 'metadata.mealType': mealRegex }
            ]
        });
    }

    // Date Filter
    if (startDate || endDate) {
        homemadeFilter.createdAt = {};
        orderFilter.createdAt = {};
        if (startDate) {
            homemadeFilter.createdAt.$gte = new Date(startDate);
            orderFilter.createdAt.$gte = new Date(startDate);
        }
        if (endDate) {
            homemadeFilter.createdAt.$lte = new Date(endDate);
            orderFilter.createdAt.$lte = new Date(endDate);
        }
    }

    // Search Filter
    if (search) {
        const searchRegex = { $regex: search, $options: 'i' };
        homemadeFilter.$or = [
            { customerName: searchRegex },
            { mobileNumber: searchRegex },
            { orderNumber: searchRegex }
        ];
        orderFilter.$or = [
            { 'metadata.customerName': searchRegex },
            { 'metadata.customerPhone': searchRegex }
        ];
    }

    // 1. Get Today's Menu (needed for checking slots if needed, but simplified here)
    const todayStr = getTodayDateString();

    // 2. Fetch One-Time Orders (Legacy + New)
    const [legacyOrders, newOrders] = await Promise.all([
        (type !== 'subscription') ? HomemadeFoodOrder.find(homemadeFilter).sort({ createdAt: -1 }).lean() : [],
        (type !== 'subscription') ? Order.find(orderFilter).sort({ createdAt: -1 }).lean() : []
    ]);

    console.log(`📊 [Admin] Found ${legacyOrders.length} Legacy, ${newOrders.length} New`);

    // 3. Normalize Orders
    const mappedLegacy = legacyOrders.map(o => normalizeLegacyOrder(o));
    const mappedNew = newOrders.map(o => normalizeNewOrder(o));

    // 4. Merge and Sort
    const allOrders = [...mappedLegacy, ...mappedNew].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // 5. Pagination (In-Memory)
    const total = allOrders.length;
    const p = parseInt(page);
    const l = parseInt(limit);
    const paginatedOrders = allOrders.slice((p - 1) * l, p * l);

    res.status(200).json({
        success: true,
        pagination: {
            page: p,
            limit: l,
            total,
            pages: Math.ceil(total / l)
        },
        data: paginatedOrders
    });
});

exports.getOrderById = catchAsync(async (req, res, next) => {
    const { id } = req.params;

    // Try New Order first
    let order = await Order.findById(id).lean();
    let source = 'new';

    if (!order) {
        // Try Legacy Order
        order = await HomemadeFoodOrder.findById(id).populate('userId', 'name email phone').lean();
        source = 'legacy';
    }

    if (!order) {
        return next(new AppError('No order found with that ID', 404));
    }

    let formattedOrder;
    if (source === 'new') {
        formattedOrder = normalizeNewOrder(order);
    } else {
        formattedOrder = normalizeLegacyOrder(order);
    }

    res.status(200).json({
        success: true,
        data: formattedOrder
    });
});

exports.updateOrderStatus = catchAsync(async (req, res, next) => {
    const { id } = req.params;
    const { status, adminNotes } = req.body;

    // Try finding in New Orders
    let order = await Order.findById(id);
    let source = 'new';

    if (!order) {
        // Try Legacy
        order = await HomemadeFoodOrder.findById(id);
        source = 'legacy';
    }

    if (!order) {
        return next(new AppError('No order found with that ID', 404));
    }

    // Update Logic (map normalized status back to schema-specific enum)
    order.status = mapStatusToOriginal(status, source);

    if (req.body.assignedTo !== undefined) {
        order.assignedTo = req.body.assignedTo ? req.body.assignedTo : null;
    }

    if (source === 'new') {
        if (adminNotes) {
            if (!order.metadata) order.metadata = {};
            order.metadata.adminNotes = adminNotes;
            order.markModified('metadata');
        }
    } else {
        if (adminNotes) order.adminNotes = adminNotes;
    }

    await order.save();

    // Re-normalize for comparison inside the function
    const normalizedStatus = status.toUpperCase();

    // ✅ Special handling: When order is Delivered, grant +50 loyalty tokens (₹5 cashback) to customer
    if (normalizedStatus === 'DELIVERED') {
        try {
            const customerId = source === 'new' ? order.userId : (order.userId || order.customerId); // Depending on legacy/new schema
            if (customerId) {
                await User.findByIdAndUpdate(customerId, {
                    $inc: { tokens: 50, unseenTokenRewards: 50 }
                });
            }
        } catch (err) {
            console.error('Error granting tokens on delivery:', err);
        }
    }
    // ✅ Send Status Update Email & Push Notification to Customer
    try {
        let customerEmail = order.metadata?.customerEmail;
        let customerName = source === 'new' ? (order.metadata?.customerName || 'Customer') : (order.customerName || 'Customer');

        const customerId = source === 'new' ? order.userId : (order.userId || order.customerId);
        if (!customerEmail && customerId) {
            const customer = await User.findById(customerId).select('email name');
            if (customer) {
                customerEmail = customer.email;
                if (customer.name) customerName = customer.name;
            }
        }

        if (customerEmail) {
            let simpleFoodName = 'Homemade Thali';
            if (source === 'new') {
                if (order.metadata?.mealType) simpleFoodName = `${order.metadata.mealType} Thali`;
                else if (order.items?.[0]?.itemName) simpleFoodName = order.items[0].itemName;
            } else {
                simpleFoodName = order.foodName || order.foodItem?.name || 'Homemade Item';
            }

            emailService.sendHomemadeFoodOrderStatusUpdate(customerEmail, {
                orderNumber: order.orderNumber || order._id.toString().slice(-6).toUpperCase(),
                customerName,
                foodName: simpleFoodName,
                status: status.toLowerCase(),
                finalAmount: source === 'new' ? order.finalPrice : order.finalAmount
            }).then(() => console.log(`✅ Order status update email sent to customer (${customerEmail}) for status: ${status}`))
                .catch(err => console.error('Failed to send status update email:', err.message));
        }

        // Send Push Notification (FCM) & RTDB Notification to customer
        notificationService.notifyCustomerOrderUpdate(order, status).catch(err => {
            console.error('Error sending order update push notification to customer:', err.message);
        });
    } catch (emailErr) {
        console.error('Failed to send status update email or notification:', emailErr.message);
    }

    // Return formatted
    let formattedOrder;
    if (source === 'new') {
        formattedOrder = require('../utils/orderNormalizer').normalizeNewOrder(order);
    } else {
        formattedOrder = require('../utils/orderNormalizer').normalizeLegacyOrder(order);
    }

    res.status(200).json({
        success: true,
        data: formattedOrder,
        message: "Order status updated successfully"
    });
});

exports.trackOrder = catchAsync(async (req, res, next) => {
    const { orderNumber, mobileNumber } = req.query;

    if (!orderNumber || !mobileNumber) {
        return next(new AppError('Order number and mobile number are required', 400));
    }

    // Try New Order
    let order;
    let source = '';

    // If orderNumber is valid ObjectId
    if (mongoose.isValidObjectId(orderNumber)) {
        order = await Order.findById(orderNumber);
        if (order) source = 'new';
        else {
            order = await HomemadeFoodOrder.findById(orderNumber);
            if (order) source = 'legacy';
        }
    }

    // If not found by ID, try legacy orderNumber field
    if (!order) {
        order = await HomemadeFoodOrder.findOne({ orderNumber: orderNumber });
        if (order) source = 'legacy';
    }

    if (!order) {
        return next(new AppError('Order not found', 404));
    }

    // Verify Mobile Number
    let phoneMatch = false;
    if (source === 'new') {
        const storedPhone = order.metadata?.customerPhone || '';
        if (storedPhone === mobileNumber) phoneMatch = true;
    } else {
        if (order.mobileNumber === mobileNumber) phoneMatch = true;
    }

    if (!phoneMatch) {
        return next(new AppError('Mobile number does not match order records', 401));
    }

    const response = {
        orderNumber: orderNumber,
        status: order.status,
        amount: source === 'new' ? order.finalPrice : order.finalAmount,
        items: source === 'new'
            ? order.items.map(i => `${i.quantity}x ${i.itemName}`).join(', ')
            : `${order.quantity}x ${order.foodName}`,
        createdAt: order.createdAt
    };

    res.status(200).json({
        success: true,
        data: response
    });
});

// 6. Analytics
exports.getAnalytics = catchAsync(async (req, res, next) => {
    // 1. Calculate Date Ranges
    const today = new Date();
    const last30Days = new Date(today);
    last30Days.setDate(today.getDate() - 30);

    // Aggregation Pipeline for Revenue & Orders per Day (Last 30 Days)
    const dailyStats = await Order.aggregate([
        {
            $match: {
                createdAt: { $gte: last30Days },
                'metadata.isHomemade': true,
                status: { $ne: 'Cancelled' }
            }
        },
        {
            $group: {
                _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
                orders: { $sum: 1 },
                revenue: { $sum: "$finalPrice" }
            }
        },
        { $sort: { _id: 1 } }
    ]);

    // Overall Totals
    const totalStats = await Order.aggregate([
        {
            $match: {
                'metadata.isHomemade': true,
                status: { $ne: 'Cancelled' }
            }
        },
        {
            $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                totalRevenue: { $sum: "$finalPrice" },
                avgOrderValue: { $avg: "$finalPrice" }
            }
        }
    ]);

    // Popular Items
    const popularItems = await Order.aggregate([
        { $match: { 'metadata.isHomemade': true, status: { $ne: 'Cancelled' } } },
        { $unwind: "$items" },
        {
            $group: {
                _id: "$items.itemName",
                count: { $sum: "$items.quantity" }
            }
        },
        { $sort: { count: -1 } },
        { $limit: 5 }
    ]);

    res.status(200).json({
        success: true,
        data: {
            daily: dailyStats,
            total: totalStats[0] || { totalOrders: 0, totalRevenue: 0, avgOrderValue: 0 },
            popularItems
        }
    });
});

// ==========================================
// Admin: Create Manual / WhatsApp Order (Quick POS)
// ==========================================
exports.createManualOrder = catchAsync(async (req, res, next) => {
    const {
        customerName,
        customerPhone,
        mobileNumber,
        deliveryAddress,
        items,
        mealType,
        deliveryCharge = 0,
        discount = 0,
        paymentMethod = 'whatsapp_upi',
        paymentStatus = 'paid',
        status = 'Confirmed',
        notes
    } = req.body;

    const name = (customerName || '').trim();
    const phone = (customerPhone || mobileNumber || '').trim();

    if (!name) {
        return next(new AppError('Customer name is required', 400));
    }
    if (!phone) {
        return next(new AppError('Customer phone number is required', 400));
    }
    if (!deliveryAddress || !deliveryAddress.street) {
        return next(new AppError('Delivery street address is required', 400));
    }
    if (!items || !Array.isArray(items) || items.length === 0) {
        return next(new AppError('At least one meal item is required', 400));
    }

    const { store, regularItem, desiItem, paneerItem } = await ensureReferences();

    // Clean mobile number (last 10 digits)
    const cleanMobile = phone.replace(/\D/g, '').slice(-10);
    let matchedUserId = null;
    if (cleanMobile.length === 10) {
        const existingUser = await User.findOne({
            $or: [
                { mobileNumber: cleanMobile },
                { mobileNumber: `+91${cleanMobile}` },
                { phone: cleanMobile },
                { phone: `+91${cleanMobile}` }
            ]
        });
        if (existingUser) matchedUserId = existingUser._id;
    }

    // Determine current slot (Lunch if before 4 PM, Dinner if 4 PM or later)
    const indianHour = getIndianTime().getHours();
    const resolvedMealType = mealType || (indianHour < 16 ? 'lunch' : 'dinner');

    // Build items array with valid menuItemIds
    const processedItems = items.map(it => {
        let menuItemId = regularItem._id;
        const lowerName = (it.itemName || '').toLowerCase();
        if (lowerName.includes('desi')) menuItemId = desiItem._id;
        else if (lowerName.includes('paneer')) menuItemId = paneerItem._id;

        return {
            menuItemId,
            itemName: it.itemName || 'Regular Thali',
            quantity: Math.max(1, Number(it.quantity) || 1),
            itemPrice: Number(it.itemPrice) || 99
        };
    });

    const subtotal = processedItems.reduce((sum, it) => sum + (it.itemPrice * it.quantity), 0);
    const delCharge = Math.max(0, Number(deliveryCharge) || 0);
    const disc = Math.max(0, Number(discount) || 0);
    const finalPrice = Math.max(0, subtotal + delCharge - disc);

    // Generate unique order number (WA-XXXXXX)
    const randomSuffix = Math.random().toString(36).substring(2, 8).toUpperCase();
    const orderNumber = `WA-${randomSuffix}`;

    const newOrder = await Order.create({
        userId: matchedUserId,
        storeId: store._id,
        customerName: name,
        customerPhone: cleanMobile,
        orderNumber,
        notes: notes ? notes.trim() : 'Manual WhatsApp / Offline Order',
        deliveryAddress: {
            label: 'Home',
            street: deliveryAddress.street.trim(),
            city: deliveryAddress.city ? deliveryAddress.city.trim() : 'Jaipur',
            state: deliveryAddress.state || 'Rajasthan',
            pincode: deliveryAddress.pincode ? String(deliveryAddress.pincode).trim() : '302001',
            country: 'India',
            locationLink: deliveryAddress.landmark ? `Landmark: ${deliveryAddress.landmark.trim()}` : ''
        },
        area: deliveryAddress.area || 'Jaipur Central',
        items: processedItems,
        deliveryCharge: delCharge,
        discount: disc,
        finalPrice,
        status: status || 'Confirmed',
        source: 'whatsapp_manual',
        timeSlot: resolvedMealType,
        paymentMethod: paymentMethod === 'cash_on_delivery' ? 'cash_on_delivery' : (paymentMethod || 'whatsapp_upi'),
        paymentStatus: paymentStatus || 'paid',
        metadata: {
            customerName: name,
            customerPhone: cleanMobile,
            orderSource: 'whatsapp_manual',
            mealType: resolvedMealType,
            paymentMode: paymentMethod,
            paymentStatus: paymentStatus,
            adminNotes: notes ? notes.trim() : 'Quick WhatsApp Order',
            orderedItems: processedItems.map(it => `${it.quantity}x ${it.itemName}`).join(', ')
        }
    });

    try {
        if (notificationService && typeof notificationService.notifyNewOrder === 'function') {
            notificationService.notifyNewOrder(newOrder).catch(() => { });
        }
    } catch (e) {
        // Safe fail
    }

    const formattedOrder = normalizeNewOrder(newOrder);

    res.status(201).json({
        success: true,
        message: 'WhatsApp / Offline order created successfully',
        data: formattedOrder
    });
});

