const mongoose = require('mongoose');
const Subscription = require('../models/subscriptionSchema');
const DailyDelivery = require('../models/dailyDeliverySchema');
const Area = require('../models/area');

// Helper to get Indian Date string 'YYYY-MM-DD'
const getIndianDateString = (d = new Date()) => {
  const dateInIst = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const year = dateInIst.getFullYear();
  const month = String(dateInIst.getMonth() + 1).padStart(2, '0');
  const day = String(dateInIst.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// Helper to get start of day in UTC for a YYYY-MM-DD string
const getStartOfDayFromDateString = (dateString) => {
  return new Date(`${dateString}T00:00:00.000Z`);
};

/**
 * Automatically generate tiffin delivery entries for all active subscriptions on targetDate.
 * Completely idempotent: running multiple times never creates duplicate deliveries.
 * Never modifies subscription payments or balances.
 *
 * @param {Date|string} dateInput - Optional date (defaults to today in IST)
 * @returns {Promise<{ dateString: string, generatedCount: number, existingCount: number, skippedCount: number }>}
 */
const generateDailyTiffinDeliveries = async (dateInput) => {
  try {
    const dateString = typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)
      ? dateInput
      : getIndianDateString(dateInput ? new Date(dateInput) : new Date());

    const targetDateStart = getStartOfDayFromDateString(dateString);
    const targetDateEnd = new Date(`${dateString}T23:59:59.999Z`);

    // Ensure default areas are seeded in the database if not present
    await Area.seedDefaultAreas().catch(() => {});

    // Find all active subscriptions where target date falls within startDate and endDate
    const activeSubscriptions = await Subscription.find({
      status: 'active',
      startDate: { $lte: targetDateEnd },
      endDate: { $gte: targetDateStart }
    });

    let generatedCount = 0;
    let existingCount = 0;
    let skippedCount = 0;

    for (const sub of activeSubscriptions) {
      // 1. Check if today is paused for this subscription
      const isPaused = sub.pauseRequests?.some(req => {
        if (req.status !== 'approved') return false;
        const reqDateStr = getIndianDateString(req.date);
        return reqDateStr === dateString;
      });

      if (isPaused) {
        skippedCount++;
        continue;
      }

      // 2. Check if whole day was marked skipped or cancelled in deliveryLogs
      const isLoggedSkipped = sub.deliveryLogs?.some(log => {
        const logDateStr = getIndianDateString(log.date);
        return logDateStr === dateString && (log.status === 'skipped' || log.status === 'cancelled');
      });

      if (isLoggedSkipped) {
        skippedCount++;
        continue;
      }

      // 3. Determine meal slots based on planType ('lunch', 'dinner', 'both')
      const slots = [];
      const planType = (sub.planType || '').toLowerCase();
      if (planType === 'lunch' || planType === 'both') {
        slots.push('lunch');
      }
      if (planType === 'dinner' || planType === 'both') {
        slots.push('dinner');
      }

      if (slots.length === 0) {
        slots.push('lunch'); // Fallback default
      }

      // 4. Generate idempotent delivery entries for each slot
      for (const slot of slots) {
        // Check if delivery already exists for this subscription + dateString + slot
        const existing = await DailyDelivery.findOne({
          subscriptionId: sub._id,
          dateString: dateString,
          slot: slot
        });

        if (existing) {
          existingCount++;
          continue;
        }

        // Detect area dynamically from delivery address
        const areaName = await Area.detectArea(sub.deliveryAddress);

        try {
          await DailyDelivery.create({
            subscriptionId: sub._id,
            userId: sub.userId || null,
            customerName: sub.customerName,
            mobileNumber: sub.mobileNumber,
            date: targetDateStart,
            dateString: dateString,
            slot: slot,
            status: 'scheduled',
            planName: sub.planName || 'Daily Tiffin Plan',
            quantity: sub.quantity || 1,
            rotiPreference: sub.rotiPreference || 'Standard',
            menuItems: [
              {
                name: `${sub.planName || 'Tiffin Thali'} (${slot.toUpperCase()})`,
                quantity: sub.quantity || 1
              }
            ],
            deliveryAddress: {
              street: sub.deliveryAddress?.street || '',
              landmark: sub.deliveryAddress?.landmark || '',
              city: sub.deliveryAddress?.city || '',
              pincode: sub.deliveryAddress?.pincode || '',
              coordinates: sub.deliveryAddress?.coordinates || undefined
            },
            area: areaName,
            deliverySequence: sub.deliverySequence || 0,
            notes: sub.adminNotes || ''
          });

          generatedCount++;
        } catch (createErr) {
          // If duplicate key error (code 11000) occurred concurrently, count as existing
          if (createErr.code === 11000) {
            existingCount++;
          } else {
            console.error(`Failed to create daily delivery for sub ${sub._id}:`, createErr);
          }
        }
      }
    }

    return {
      dateString,
      totalActiveSubscriptions: activeSubscriptions.length,
      generatedCount,
      existingCount,
      skippedCount
    };
  } catch (error) {
    console.error('Error generating daily tiffin deliveries:', error);
    throw error;
  }
};

module.exports = {
  generateDailyTiffinDeliveries,
  getIndianDateString,
  getStartOfDayFromDateString
};
