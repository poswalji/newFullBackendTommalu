const express = require('express');
const router = express.Router();
const inventoryController = require('../controllers/inventoryController');
const { protect, restrictTo } = require('../middleware/authMiddleware');

// All inventory routes are protected and restricted to Admin
router.use(protect);
router.use(restrictTo('admin'));

// 1. Inventory Supplies & Overview
router.get('/', inventoryController.getInventoryOverview);
router.post('/', inventoryController.createInventoryItem);
router.put('/:id', inventoryController.updateInventoryItem);
router.post('/:id/adjust', inventoryController.adjustStock);
router.delete('/:id', inventoryController.deleteInventoryItem);

// 2. Live Dishes & Menu In-Stock / Sold-Out Toggles
router.get('/dishes', inventoryController.getMenuAvailability);
router.post('/dishes/toggle', inventoryController.toggleDishAvailability);

module.exports = router;
